import { AdError, collectSlots, fetchResponse, findOne, requiredId } from './shared.mjs';

const unityFormats = [
    {
        adFormat: 'rewarded',
        adFormatConfigurations: {
            name: 'coins',
            value: 1,
            adminSettings: {
                allowSkip: false,
                allowSkipInSeconds: 5,
                videoPlayableSkipInSeconds: 5,
                closeTimerDuration: 5,
                tapsToClose: 2,
                muteVideo: true,
                disableVideoControlsFade: true,
                useCloseIconInsteadOfSkipIcon: true,
            },
        },
    },
    { adFormat: 'interstitial' },
    { adFormat: 'banner', adFormatConfigurations: { bannerRefreshRate: 10 } },
];

function unityRetryDelay(retryAfter) {
    if (retryAfter === null) return 1000;
    if (/^\d+$/.test(retryAfter)) return Number(retryAfter) * 1000;
    const retryAt = Date.parse(retryAfter);
    return Number.isFinite(retryAt) ? Math.max(0, retryAt - Date.now()) : 1000;
}

function unityErrorDetails(value, depth = 0) {
    if (typeof value === 'string') return [value];
    if (!value || typeof value !== 'object' || depth >= 3) return [];
    const fields = Array.isArray(value) ? value : [
        value.message, value.detail, value.error_description, value.errors, value.error, value.title, value.code,
    ];
    return fields.flatMap(field => unityErrorDetails(field, depth + 1));
}

async function unityBadRequest(response, phase, secrets) {
    const raw = (await response.text().catch(() => '')).trim();
    let details = [];
    if (/^[\[{"]/.test(raw)) {
        try {
            details = unityErrorDetails(JSON.parse(raw));
        } catch {
            // Some upstream errors are not valid JSON.
        }
    } else if (raw && !raw.startsWith('<') && !response.headers.get('Content-Type')?.includes('text/html')) {
        details = [raw];
    }
    const label = `Unity Ads ${phase}失败（HTTP 400）`;
    let detail = [...new Set(details.map(value => value.replace(/\s+/g, ' ').trim()))].filter(Boolean).join(' · ');
    for (const secret of secrets) detail = detail.replaceAll(secret, '[已隐藏]');
    const requestId = ['x-request-id', 'x-correlation-id', 'request-id', 'x-unity-request-id', 'x-amzn-requestid']
        .map(header => response.headers.get(header))
        .find(value => /^[\w-]{6,80}$/.test(value || '') && !secrets.some(secret => value.includes(secret)));
    return label + (detail ? `：${detail.slice(0, 240)}` : '。平台未返回可显示的错误详情。') +
        (requestId ? `（Unity 请求编号 ${requestId}）` : '');
}

class UnityValidationUnconfirmed extends AdError {
    constructor() {
        super('Unity Ads 未确认参数校验模式。请先核对现有激励视频，再提交建位。', 409);
    }
}

function unityPublisher(env) {
    if (!/^\d+$/.test(env.UNITY_ORG_ID || '') || !env.UNITY_KEY_ID || !env.UNITY_SECRET_KEY) {
        throw new AdError('Cloudflare 尚未配置 Unity Ads 发布商凭据。', 503);
    }
    const base = `https://services.api.unity.com/ads/publisher/public/v1/organizations/${env.UNITY_ORG_ID}`;
    const credentials = btoa(`${env.UNITY_KEY_ID}:${env.UNITY_SECRET_KEY}`);
    const headers = {
        Authorization: 'Basic ' + credentials,
        'Content-Type': 'application/json',
    };
    // Unity Ads can throttle parallel requests from the same publisher.
    let queue = Promise.resolve();
    function call(path, body) {
        const options = body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) };
        async function send() {
            try {
                const response = await fetchResponse('Unity Ads', base + path, options);
                if (path.endsWith('?dryrun=true') && response.headers.get('x-dry-run') !== 'true') {
                    throw new UnityValidationUnconfirmed();
                }
                return response.json().catch(() => null);
            } catch (error) {
                if (error.response?.status === 400) {
                    const phase = path.endsWith('?dryrun=true') ? '参数校验' : body === undefined ? '查询' : '创建';
                    error.message = await unityBadRequest(error.response, phase, [env.UNITY_SECRET_KEY, env.UNITY_KEY_ID, credentials]);
                }
                throw error;
            }
        }
        const response = queue.then(async () => {
            try {
                return await send();
            } catch (error) {
                if (error.retryAfter === undefined) throw error;
                const delay = unityRetryDelay(error.retryAfter);
                if (delay > 5000) throw error;
                await new Promise(resolve => setTimeout(resolve, delay));
                return send();
            }
        });
        queue = response.catch(() => {});
        return response;
    }
    return call;
}

export async function checkUnityRewarded(applicationId, env) {
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(applicationId)) {
        throw new AdError('请输入有效的 Unity Application ID。', 400);
    }
    const call = unityPublisher(env);
    const rows = await call(`/applications/${applicationId}/placements?isArchived=false`);
    if (!Array.isArray(rows)) throw new AdError('Unity Ads 未返回应用广告位列表。');
    const rewarded = rows.filter(row => row.adFormat === 'rewarded');
    const bidders = rewarded.length ? await call('/placements') : [];
    if (!Array.isArray(bidders)) throw new AdError('Unity Ads 未返回可核对的竞价广告位列表。');
    return {
        application_id: applicationId,
        rewarded: rewarded.map(({ key, name, gameId, status }) => ({
            placement_id: key,
            name,
            status,
            bidding: bidders.some(row => row.placementType === 'bidding' && row.placementId === key &&
                row.adFormat === 'rewarded' && String(row.gameId) === String(gameId)),
        })),
    };
}

async function validateRewarded(call, path, fields) {
    const validationPath = path + '?dryrun=true';
    try {
        await call(validationPath, fields);
        return fields;
    } catch (error) {
        if (error.response?.status !== 400) throw error;
    }
    // The placement request can omit adFormatConfigurations and use Unity defaults.
    const defaults = { name: fields.name, adFormat: fields.adFormat };
    try {
        await call(validationPath, defaults);
        return defaults;
    } catch (error) {
        if (error.response?.status !== 400) throw error;
        throw new AdError(`Unity Ads 拒绝了自定义和默认激励视频配置。${error.message}`);
    }
}

export async function createUnity(input, env) {
    const call = unityPublisher(env);
    const platform = input.platform === 'ios' ? 'iOS' : 'Android';
    const apps = await call('/applications');
    if (!Array.isArray(apps)) throw new AdError('Unity Ads 未返回应用列表，已暂停创建。');
    const named = app => app.name?.toLowerCase() === input.app_name.toLowerCase();
    const samePlatform = apps.filter(app => app.platform?.toLowerCase() === input.platform);
    const app = findOne(samePlatform, candidate => input.storeId ? candidate.storeId === input.storeId : named(candidate), ' Unity Ads 应用');
    if (!app && input.storeId && samePlatform.some(named)) {
        throw new AdError('Unity Ads 已有同系统同名应用，请核对商店链接。', 409);
    }
    const otherPlatform = input.platform === 'ios' ? 'android' : 'ios';
    const otherApp = app ? null : findOne(apps, candidate => candidate.platform?.toLowerCase() === otherPlatform &&
        named(candidate) && candidate.projectId, ' Unity 跨系统项目');
    const created = app || await call('/applications', {
        name: input.app_name, platform, privacy: { coppa: input.coppa === 1, mixedAudience: false },
        ...(otherApp ? { projectId: otherApp.projectId } : { projectName: input.app_name }),
        ...(input.download_url ? { storeId: input.storeId, store: input.platform === 'ios' ? 'AppleAppStore' : 'GooglePlay' } : {}),
    });
    const id = requiredId(created?.id, 'Unity Application ID');
    const gameId = requiredId(created?.gameId, 'Unity Game ID');
    const path = `/applications/${encodeURIComponent(id)}/placements`;

    async function listBidders() {
        const rows = await call('/placements');
        if (!Array.isArray(rows)) throw new AdError('Unity Ads 未返回可核对的组织广告位列表。');
        return rows.filter(row => row.placementType === 'bidding' &&
            String(row.gameId) === gameId && row.platform?.toLowerCase() === input.platform);
    }

    const [bidders, current] = await Promise.all([listBidders(), call(path + '?isArchived=false')]);
    if (!Array.isArray(current)) throw new AdError('Unity Ads 未返回可查重的应用广告位列表。');
    const placements = await collectSlots(async (name, index) => {
        const format = unityFormats[index];
        const { adFormat } = format;
        const names = [name, `${created.name || input.app_name}_${adFormat}`];
        const candidates = bidders.filter(row => row.adFormat === adFormat);
        const exact = findOne(candidates, row => names.includes(row.name), ' Unity 竞价广告位');
        const slot = exact || findOne(candidates, () => true, ' Unity 竞价广告位');
        if (slot) return { id: requiredId(slot.placementId, 'Unity Placement ID'), name: slot.name, status: 'existing' };
        if (current.some(row => row.adFormat === adFormat && names.includes(row.name))) {
            throw new AdError('已有同名广告位，未确认其竞价状态。请在 Unity 控制台核对。');
        }

        let fields = { name, ...format };
        if (adFormat === 'rewarded') {
            try {
                fields = await validateRewarded(call, path, fields);
            } catch (error) {
                if (!(error instanceof UnityValidationUnconfirmed)) throw error;
                const confirmed = findOne(await listBidders(), row => row.adFormat === adFormat &&
                    names.includes(row.name), ' Unity 激励视频竞价广告位');
                if (!confirmed) throw error;
                return { id: requiredId(confirmed.placementId, 'Unity Placement ID'), name: confirmed.name, status: 'existing' };
            }
        }
        const placement = await call(path, fields);
        return { id: requiredId(placement?.key, 'Unity Placement ID'), name, status: 'pending' };
    });

    if (Object.values(placements).some(slot => slot.status === 'pending')) {
        const verified = await listBidders().catch(() => []);
        for (const slot of Object.values(placements)) {
            if (slot.status !== 'pending') continue;
            if (verified.some(row => row.placementId === slot.id)) {
                slot.status = 'created';
            } else {
                delete slot.id;
                slot.status = 'failed';
                slot.message = '已提交创建，竞价状态尚未确认。请在 Unity 控制台核对。';
            }
        }
    }

    return { unity_app_id: id, unity_game_id: gameId, app_name: created.name || input.app_name, is_app_exists: Boolean(app), placements };
}
