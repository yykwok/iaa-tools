const apiBase = 'https://sdkpubapi-us.dsp-api.moloco.com/api/adcloud/publisher/v2';
const tokenUrl = 'https://sdkpubapi.moloco.com/api/adcloud/publisher/v2/auth/tokens';

const formats = [
    ['reward', 'REWARD_VIDEO', 'MAX_Rewarded'],
    ['inter', 'INTERSTITIAL', 'MAX_Interstitial'],
    ['banner', 'BANNER', 'MAX_Banner'],
];

class MolocoError extends Error {
    constructor(message, status = 502) {
        super(message);
        this.status = status;
    }
}

function result(code, payload) {
    return Response.json({ code, ...payload }, { status: code, headers: { 'Cache-Control': 'no-store' } });
}

function errorResult(error) {
    if (error instanceof MolocoError) return result(error.status, { message: error.message });
    return result(502, { message: 'Moloco 查询结果未确认。' });
}

async function requestJson(url, options, label) {
    let response;
    try {
        response = await fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(10000) });
    } catch {
        throw new MolocoError(`${label}请求失败或超时。`);
    }
    if (!response.ok) throw new MolocoError(`${label}失败（HTTP ${response.status}）。`);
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

    return async (path, key, label) => {
        const payload = await requestJson(apiBase + path, {
            headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        }, label);
        const rows = payload[key] ?? [];
        if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
            throw new MolocoError(`${label}返回了无法读取的数据。`);
        }
        return rows;
    };
}

function requireId(id, label) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9_.:-]*$/.test(id) || id === '0') {
        throw new MolocoError(`Moloco 未返回有效的 ${label}。`);
    }
    return id;
}

export async function checkMolocoApi(env) {
    try {
        const list = await molocoClient(env);
        await list('/auth/publishers', 'publishers', 'Moloco Publisher 查询');
        return result(200, { message: 'Moloco API Key 鉴权与 Publisher 查询通过。' });
    } catch (error) {
        return errorResult(error);
    }
}

function matchesStore(app, input, storeIdFromURL) {
    if (app.device_os !== input.platform.toUpperCase()) return false;
    const urlId = storeIdFromURL(app.store_url, input.platform);
    if (urlId) return urlId === input.storeId;
    if (input.platform !== 'android') return false;
    const packageNames = [app.app_bundle, app.sdk_properties?.package_name].filter(Boolean);
    return packageNames.length > 0 && packageNames.every(name => name === input.storeId);
}

function readPlacement(units, format, name) {
    const sameFormat = units.filter(unit => unit.inventory_type === format);
    const bidding = sameFormat.filter(unit => unit.sdk_properties?.auction_method === 'IN_APP_BIDDING');
    const named = bidding.filter(unit => unit.title === name);
    const matches = named.length ? named : bidding;
    if (matches.length > 1) {
        return { status: 'failed', message: '找到多个竞价广告位，请到 Moloco 后台核对。' };
    }
    if (!matches.length) {
        const unknownAuction = sameFormat.some(unit => unit.sdk_properties?.auction_method !== 'WATERFALL');
        return {
            status: 'failed',
            message: unknownAuction ? '该格式有广告位，但无法确认是否为竞价。' : '未找到该格式的竞价广告位。',
        };
    }
    const [unit] = matches;
    return {
        id: requireId(unit.id, 'Ad Unit ID'),
        name: unit.title,
        status: unit.disabled ? 'inactive' : 'existing',
    };
}

export async function lookupMolocoApp(env, input, storeIdFromURL) {
    if (!input.storeId) return result(400, { message: '请填写 App Store 或 Google Play 链接。' });
    try {
        const list = await molocoClient(env);
        const publishers = await list('/auth/publishers', 'publishers', 'Moloco Publisher 查询');
        if (!publishers.length) return result(404, { message: '此 API Key 未返回可访问的 Moloco Publisher。' });

        const publisherIds = new Set(publishers.map(row => requireId(row.id, 'Publisher ID')));
        const appLists = await Promise.all([...publisherIds].map(id =>
            list(`/publishers/${encodeURIComponent(id)}/publisher-apps`, 'publisher_apps', 'Moloco 应用查询')
        ));
        const matches = appLists.flat().filter(app => matchesStore(app, input, storeIdFromURL));
        if (!matches.length) return result(404, { message: 'Moloco 未找到与该商店链接匹配的应用。' });
        if (matches.length > 1) return result(409, { message: 'Moloco 找到多个匹配的应用，请到后台核对。' });

        const [app] = matches;
        const appId = requireId(app.id, 'Publisher App ID');
        const appKey = requireId(app.sdk_properties?.app_key, 'App Key');
        const units = await list(`/publisher-apps/${encodeURIComponent(appId)}/ad-units`, 'ad_units', 'Moloco 广告位查询');
        const placements = Object.fromEntries(formats.map(([key, format, name]) =>
            [key, readPlacement(units, format, name)]
        ));
        return result(200, { data: { app_id: appKey, app_name: app.title, is_app_exists: true, placements } });
    } catch (error) {
        return errorResult(error);
    }
}
