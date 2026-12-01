const apiBase = 'https://sdkpubapi-us.dsp-api.moloco.com/api/adcloud/publisher/v2';
const legacyApiBase = 'https://sdkpubapi-us.dsp-api.moloco.com/api/adcloud/publisher/v1';
const tokenUrl = 'https://sdkpubapi.moloco.com/api/adcloud/publisher/v2/auth/tokens';
const bidding = 'IN_APP_BIDDING';

const formats = [
    ['reward', 'REWARD_VIDEO', 'MAX_Rewarded'],
    ['inter', 'INTERSTITIAL', 'MAX_Interstitial'],
    ['banner', 'BANNER', 'MAX_Banner'],
];

class MolocoError extends Error {
    constructor(message, status = 502, upstreamStatus) {
        super(message);
        this.status = status;
        this.upstreamStatus = upstreamStatus;
    }
}

function errorResult(error) {
    if (error instanceof MolocoError) return { code: error.status, message: error.message };
    return { code: 502, message: 'Moloco 请求结果未确认，请到后台核对。' };
}

async function requestJson(url, options, label) {
    let response;
    try {
        response = await fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(10000) });
    } catch {
        throw new MolocoError(`${label}请求失败或超时。`);
    }
    if (!response.ok) {
        const message = ['POST', 'PUT'].includes(options.method) && options.headers.Authorization && [401, 403].includes(response.status)
            ? ' 请核对 Moloco API Key 是否有写入权限。'
            : '';
        throw new MolocoError(`${label}失败（HTTP ${response.status}）。${message}`, 502, response.status);
    }
    const data = await response.json().catch(() => null);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new MolocoError(`${label}返回了无法读取的数据。`);
    }
    return data;
}

async function molocoClient(env) {
    const apiKey = env.MOLOCO_API_KEY?.trim();
    if (!apiKey) throw new MolocoError('请在 Cloudflare 配置 MOLOCO_API_KEY。', 503);
    const { token } = await requestJson(tokenUrl, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: apiKey }),
    }, 'Moloco API Key 换取令牌');
    if (typeof token !== 'string' || !token.trim()) throw new MolocoError('Moloco 未返回可用令牌。');

    function request(path, label, body, method = 'POST') {
        const headers = { Accept: 'application/json', Authorization: `Bearer ${token}` };
        if (body === undefined) return requestJson(apiBase + path, { headers }, label);
        headers['Content-Type'] = 'application/json';
        return requestJson(apiBase + path, { method, headers, body: JSON.stringify(body) }, label);
    }

    return {
        request,
        readLegacy(path, label) {
            return requestJson(legacyApiBase + path, {
                headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
            }, label);
        },
        async list(path, key, label) {
            const payload = await request(path, label);
            const rows = payload[key] ?? [];
            if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
                throw new MolocoError(`${label}返回了无法读取的数据。`);
            }
            return rows;
        },
    };
}

function validId(id) {
    return typeof id === 'string' && id !== '0' && /^[A-Za-z0-9_-][A-Za-z0-9_.:-]*$/.test(id);
}

function requireId(id, label) {
    if (!validId(id)) throw new MolocoError(`Moloco 未返回有效的 ${label}。`);
    return id;
}

function readAppKey(app) {
    const key = app?.sdk_properties?.app_key;
    if (typeof key !== 'string') return '';
    const trimmed = key.trim();
    return validId(trimmed) && /[A-Za-z0-9]/.test(trimmed) && !/^0+$/.test(trimmed) ? trimmed : '';
}

async function checkPlatformId(client, publishers) {
    if (publishers.length !== 1 || !validId(publishers[0]?.id)) {
        return { platform_id_status: 'publisher_ambiguous' };
    }
    const [publisher] = publishers;
    const publisherPath = `/publishers/${encodeURIComponent(publisher.id)}`;
    const [details, legacy, apps] = await Promise.allSettled([
        client.request(publisherPath, 'Moloco Publisher 详情查询'),
        client.readLegacy('/auth/publishers', 'Moloco 旧版 Publisher 查询'),
        client.list(publisherPath + '/publisher-apps', 'publisher_apps', 'Moloco 应用查询'),
    ]);
    const detail = details.value?.publisher;
    const legacyRows = legacy.value?.user_publishers;
    const candidates = [
        publisher.platform_id,
        detail?.id === publisher.id ? detail.platform_id : '',
        ...(Array.isArray(legacyRows)
            ? legacyRows.filter(row => row?.publisher_id === publisher.id).map(row => row.platform_id)
            : []),
    ].filter(id => typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id) && !/^0+$/.test(id));
    const platformIds = new Set(candidates);
    const prefixes = new Set((apps.value ?? []).flatMap(app => {
        if (app.publisher_id && app.publisher_id !== publisher.id) return [];
        return readAppKey(app).match(/^([A-Za-z0-9_-]+):[A-Za-z0-9_-]+$/)?.slice(1) ?? [];
    }));
    const [platformId] = platformIds;
    const matches = platformIds.size === 1 && prefixes.size === 1 && prefixes.has(platformId);
    const platform_id_status = matches ? 'verified'
        : platformIds.size > 1 || (platformId && prefixes.size && !matches) ? 'conflicting'
            : platformId ? 'prefix_unavailable' : 'unavailable';
    return {
        publisher_id: publisher.id,
        platform_id_status,
        platform_id: platformIds.size === 1 ? platformId : undefined,
        legacy_lookup_http: legacy.status === 'rejected' ? legacy.reason?.upstreamStatus : undefined,
    };
}

export async function checkMolocoApi(env, verifyPlatformId = false) {
    let payload;
    try {
        const client = await molocoClient(env);
        const publishers = await client.list('/auth/publishers', 'publishers', 'Moloco Publisher 查询');
        payload = { code: 200, message: 'Moloco API Key 鉴权与 Publisher 查询通过。' };
        if (verifyPlatformId) payload.data = await checkPlatformId(client, publishers);
    } catch (error) {
        payload = errorResult(error);
    }
    return Response.json(payload, { status: payload.code, headers: { 'Cache-Control': 'no-store' } });
}

function matchesStore(app, input, storeIdFromURL) {
    if (app.device_os !== input.platform.toUpperCase()) return false;
    const urlId = storeIdFromURL(app.store_url, input.platform);
    if (urlId) return urlId === input.storeId;
    if (input.platform === 'ios') return app.app_bundle === input.storeId;
    const packageNames = [app.app_bundle, app.sdk_properties?.package_name].filter(Boolean);
    return packageNames.length > 0 && packageNames.every(name => name === input.storeId);
}

async function appleBundleId(input) {
    const source = new URL(input.download_url);
    const url = new URL('https://itunes.apple.com/lookup');
    url.searchParams.set('id', input.storeId);
    const country = source.pathname.match(/^\/([a-z]{2})\//i)?.[1];
    if (country) url.searchParams.set('country', country);
    const { results } = await requestJson(url, { headers: { Accept: 'application/json' } }, 'Apple App Store 查询');
    const bundleId = Array.isArray(results)
        ? results.find(app => String(app?.trackId) === input.storeId)?.bundleId
        : '';
    if (typeof bundleId !== 'string' || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(bundleId)) {
        throw new MolocoError('Apple App Store 未返回此应用的 Bundle ID，请核对应用所在地区和商店链接。', 422);
    }
    return bundleId;
}

async function readScopedLegacyAppKey(client, appPath, app, input, publishers, storeIdFromURL) {
    const missingPrefix = app.sdk_properties?.app_key;
    const suffix = typeof missingPrefix === 'string' ? missingPrefix.match(/^:([A-Za-z0-9_-]+)$/)?.[1] : '';
    if (!suffix) return '';

    const verified = await checkPlatformId(client, publishers);
    if (verified.platform_id_status !== 'verified' || verified.publisher_id !== app.publisher_id) {
        console.info(JSON.stringify({ event: 'moloco_legacy_app_key_check', result: 'platform_unverified' }));
        return '';
    }
    const path = `/platforms/${encodeURIComponent(verified.platform_id)}${appPath}`;
    try {
        const { publisher_app: legacy } = await client.readLegacy(path, 'Moloco 旧版应用详情查询');
        if (legacy?.id !== app.id || (legacy.publisher_id && legacy.publisher_id !== app.publisher_id)
            || !matchesStore(legacy, input, storeIdFromURL)) {
            console.info(JSON.stringify({ event: 'moloco_legacy_app_key_check', result: 'identity_mismatch' }));
            return '';
        }
        const key = readAppKey(legacy);
        const confirmed = key === `${verified.platform_id}:${suffix}`;
        console.info(JSON.stringify({ event: 'moloco_legacy_app_key_check', result: confirmed ? 'complete' : 'unconfirmed' }));
        return confirmed ? key : '';
    } catch (error) {
        console.info(JSON.stringify({
            event: 'moloco_legacy_app_key_check',
            result: 'request_failed',
            upstreamStatus: error instanceof MolocoError ? error.upstreamStatus : undefined,
        }));
        return '';
    }
}

async function resolveAppKey(client, appPath, app, input, publisherId, publishers, storeIdFromURL) {
    const listedKey = readAppKey(app);
    if (listedKey) return listedKey;

    const readDetails = () => readAppDetails(client, appPath, app.id);
    let details = await readDetails();
    const detailKey = readAppKey(details);
    if (detailKey) return detailKey;

    // Older workbench requests omitted integration_type when registering SDK apps.
    const sdk = details.sdk_properties;
    const sdkPackage = sdk?.package_name;
    const packageMatches = input.platform === 'android'
        ? sdkPackage === input.storeId || (!sdkPackage && storeIdFromURL(details.store_url, 'android') === input.storeId)
        : validId(sdkPackage);
    const checks = {
        disabled: details.disabled === true,
        publisherMatches: details.publisher_id === publisherId,
        titleMatches: details.title === input.app_name,
        storeMatches: details.app_bundle === input.storeId && matchesStore(details, input, storeIdFromURL),
        integrationUnspecified: [undefined, '', 'UNKNOWN_INTEGRATION_TYPE'].includes(details.integration_type),
        packageMatches,
        keyMissing: !sdk?.app_key,
        noLiveInventory: !details.live_inventory_types?.length,
    };
    const canRepair = input.create && Object.values(checks).every(Boolean);
    if (canRepair) {
        const { publisher_app: updated } = await client.request(appPath, 'Moloco 补登记 SDK 集成类型', {
            ...details,
            integration_type: 'SDK',
            sdk_properties: { ...sdk, package_name: input.platform === 'android' ? input.storeId : sdkPackage },
        }, 'PUT');
        const updatedKey = readAppKey(updated);
        if (updated?.id === app.id && updatedKey) return updatedKey;
        details = await readDetails();
    }

    const appKey = readAppKey(details);
    if (appKey) return appKey;

    const rawKey = details.sdk_properties?.app_key;
    const packageName = details.sdk_properties?.package_name;
    const sdkRegistered = details.integration_type === 'SDK' && details.publisher_id === publisherId
        && details.app_bundle === input.storeId && matchesStore(details, input, storeIdFromURL)
        && (input.platform === 'android' ? packageName === input.storeId : validId(packageName));
    if (sdkRegistered) {
        const legacyKey = await readScopedLegacyAppKey(client, appPath, details, input, publishers, storeIdFromURL);
        if (legacyKey) return legacyKey;
    }
    console.warn(JSON.stringify({
        event: 'moloco_app_key_unconfirmed',
        creationRequested: Boolean(input.create),
        repairSubmitted: Boolean(canRepair),
        integration: ['SDK', 'PAS'].includes(details.integration_type) ? details.integration_type : 'unspecified_or_unknown',
        keyPresentAfterCheck: Boolean(rawKey),
        keyType: typeof rawKey,
        keyLength: typeof rawKey === 'string' ? rawKey.trim().length : undefined,
        keyIsZero: rawKey === 0 || (typeof rawKey === 'string' && /^0+$/.test(rawKey.trim())),
        sdkRegistered,
        sdkPackagePresent: Boolean(sdkPackage),
        checks,
    }));
    if (sdkRegistered) return '';
    throw new MolocoError('Moloco 已找到应用，但 SDK 注册状态和 App Key 尚未确认。请在 Publisher Portal 核对。');
}

async function createApp(client, input, publisherId, listApps, storeIdFromURL) {
    if (!/^IAB(?:[1-9]|1\d|2[0-6])(?:-[1-9]\d?)?$/.test(input.category)) {
        throw new MolocoError('新建 Moloco 应用需要选择有效的 IAB 分类。', 400);
    }
    if (input.app_name.length > 50) throw new MolocoError('Moloco 应用名称最多 50 个字符。', 400);

    const packageName = input.platform === 'android' ? input.storeId : await appleBundleId(input);
    const body = {
        publisher_id: publisherId,
        device_os: input.platform.toUpperCase(),
        title: input.app_name,
        category: input.category,
        store_url: input.download_url,
        app_bundle: input.storeId,
        integration_type: 'SDK',
        sdk_properties: { package_name: packageName },
        is_subject_to_coppa: input.coppa,
        is_subject_to_ccpa: input.ccpa,
        disabled: !input.appAvailableInStore,
    };

    try {
        const { publisher_app: app } = await client.request('/publisher-apps', 'Moloco 创建应用', body);
        requireId(app?.id, 'Publisher App ID');
        return { app, created: true };
    } catch (error) {
        const status = error.upstreamStatus;
        if (status && status < 500 && status !== 409) throw error;
        const matches = (await listApps(publisherId).catch(() => [])).filter(app => matchesStore(app, input, storeIdFromURL));
        if (matches.length === 1) return { app: matches[0], created: false };
        throw new MolocoError(`${errorResult(error).message} 请先在 Moloco 后台核对应用是否已创建。`);
    }
}

async function readAppDetails(client, appPath, appId) {
    const { publisher_app: details } = await client.request(appPath, 'Moloco 应用详情查询');
    if (details?.id !== appId) throw new MolocoError('Moloco 返回的应用详情与已匹配的应用不一致。');
    return details;
}

async function markAppAvailable(client, appPath, appId, publisherId, input, storeIdFromURL) {
    const details = await readAppDetails(client, appPath, appId);
    if (details.publisher_id !== publisherId || !matchesStore(details, input, storeIdFromURL)) {
        throw new MolocoError('Moloco 上架状态未更新，应用详情与所选商店记录不一致。', 409);
    }
    if (!details.disabled) return details;

    let updateError;
    try {
        await client.request(appPath, 'Moloco 同步商店上架状态', { ...details, disabled: false }, 'PUT');
    } catch (error) {
        updateError = error;
    }
    const confirmed = await readAppDetails(client, appPath, appId);
    if (confirmed.disabled) throw updateError ?? new MolocoError('Moloco 尚未确认应用已上架。请在应用详情核对。');
    console.info(JSON.stringify({ event: 'moloco_app_store_availability_confirmed' }));
    return confirmed;
}

function failedPlacement(message) {
    return { status: 'failed', message };
}

function placement(unit, status) {
    return { id: requireId(unit?.id, 'Ad Unit ID'), name: unit.title, status: unit.disabled ? 'inactive' : status };
}

function findPlacement(units, format, name) {
    const sameFormat = units.filter(unit => unit.inventory_type === format);
    const eligible = sameFormat.filter(unit => unit.sdk_properties?.auction_method === bidding);
    const named = eligible.filter(unit => unit.title === name);
    const matches = named.length ? named : eligible;
    if (matches.length > 1) return failedPlacement('找到多个竞价广告位，请到 Moloco 后台核对。');
    if (matches.length) return placement(matches[0], 'existing');
    if (sameFormat.some(unit => unit.sdk_properties?.auction_method !== 'WATERFALL')) {
        return failedPlacement('该格式有广告位，但无法确认是否为竞价。');
    }
    if (units.some(unit => unit.title === name)) return failedPlacement('此广告位名称已被其他类型使用，请到 Moloco 后台核对。');
    return null;
}

async function createPlacement(client, publisherId, appId, format, name) {
    const params = new URLSearchParams({ publisher_id: publisherId });
    const { ad_unit: unit } = await client.request(`/ad-units?${params}`, 'Moloco 创建广告位', {
        publisher_app_id: appId,
        title: name,
        inventory_type: format,
        sdk_properties: {
            auction_method: bidding,
            rendering_config: { template_type: 'DEFAULT', is_all_area_clickable: true },
        },
    });
    return placement(unit, 'created');
}

async function readPlacements(client, listUnits, publisherId, appId, create) {
    const units = await listUnits();
    const placements = {};
    let stopMessage;
    for (const [key, format, name] of formats) {
        try {
            const found = findPlacement(units, format, name);
            if (found || !create || stopMessage) {
                placements[key] = found || failedPlacement(stopMessage || '未找到该格式的竞价广告位。');
                continue;
            }
            placements[key] = await createPlacement(client, publisherId, appId, format, name);
        } catch (error) {
            const message = errorResult(error).message;
            placements[key] = failedPlacement(message);
            if (!create) continue;
            const status = error.upstreamStatus;
            if ([401, 403, 429].includes(status)) {
                stopMessage = message;
            } else if (!status || status >= 500 || status === 409) {
                // A write may have succeeded before the response failed. Recheck before reporting failure.
                const confirmed = await listUnits().then(rows => findPlacement(rows, format, name)).catch(() => null);
                if (confirmed?.id) placements[key] = confirmed;
                else {
                    placements[key] = failedPlacement(`${message} 请到 Moloco 后台核对是否已创建。`);
                    stopMessage = '前一个广告位的创建结果未确认，此广告位暂未提交。';
                }
            }
        }
    }
    return placements;
}

export async function processMolocoApp(env, input, storeIdFromURL) {
    if (!input.storeId) return { code: 400, message: '请填写 App Store 或 Google Play 链接。' };
    try {
        const client = await molocoClient(env);
        const publishers = await client.list('/auth/publishers', 'publishers', 'Moloco Publisher 查询');
        if (!publishers.length) return { code: 404, message: '此 API Key 未返回可访问的 Moloco Publisher。' };

        const publisherIds = [...new Set(publishers.map(row => requireId(row.id, 'Publisher ID')))];
        function listApps(id) {
            return client.list(`/publishers/${encodeURIComponent(id)}/publisher-apps`, 'publisher_apps', 'Moloco 应用查询');
        }
        const appLists = await Promise.all(publisherIds.map(async publisherId => (await listApps(publisherId))
            .filter(app => matchesStore(app, input, storeIdFromURL)).map(app => ({ publisherId, app }))));
        const matches = appLists.flat();
        if (matches.length > 1) return { code: 409, message: 'Moloco 找到多个匹配的应用，请到后台核对。' };

        const publisherId = matches[0]?.publisherId ?? publisherIds[0];
        let app = matches[0]?.app;
        let created = false;
        if (!app) {
            if (!input.create) return { code: 404, message: 'Moloco 未找到与该商店链接匹配的应用。' };
            if (publisherIds.length !== 1) {
                return { code: 409, message: '此 API Key 可访问多个 Moloco Publisher，请先确认应用应建在哪个 Publisher。' };
            }
            ({ app, created } = await createApp(client, input, publisherId, listApps, storeIdFromURL));
        }

        const id = requireId(app.id, 'Publisher App ID');
        const appPath = `/publisher-apps/${encodeURIComponent(id)}`;
        let availabilityError;
        if (input.appAvailableInStore && (created || app.disabled)) {
            try {
                app = await markAppAvailable(client, appPath, id, publisherId, input, storeIdFromURL);
            } catch (error) {
                availabilityError = errorResult(error).message;
            }
        }
        const key = await resolveAppKey(client, appPath, app, input, publisherId, publishers, storeIdFromURL);
        const listUnits = () => client.list(`${appPath}/ad-units`, 'ad_units', 'Moloco 广告位查询');
        let placements;
        try {
            placements = await readPlacements(client, listUnits, publisherId, id, input.create);
        } catch (error) {
            if (!input.create) throw error;
            const failed = failedPlacement(errorResult(error).message);
            placements = Object.fromEntries(formats.map(([formatKey]) => [formatKey, failed]));
        }
        return {
            code: 200,
            data: {
                app_id: key,
                app_key_pending: !key,
                app_name: app.title || input.app_name,
                is_app_exists: !created,
                app_available_in_store: !app.disabled,
                app_availability_error: availabilityError,
                placements,
            },
        };
    } catch (error) {
        return errorResult(error);
    }
}
