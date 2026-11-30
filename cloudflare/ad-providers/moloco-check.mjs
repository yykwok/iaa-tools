const tokenUrl = 'https://sdkpubapi.moloco.com/api/adcloud/publisher/v2/auth/tokens';
const publisherUrl = 'https://sdkpubapi-us.dsp-api.moloco.com/api/adcloud/publisher/v2/auth/publishers';

function result(code, message) {
    return Response.json({ code, message }, { status: code, headers: { 'Cache-Control': 'no-store' } });
}

function callMoloco(url, options) {
    return fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(10000) });
}

export async function checkMolocoApi(env) {
    const apiKey = env.MOLOCO_API_KEY?.trim();
    if (!apiKey) return result(503, '请在 Cloudflare 配置 MOLOCO_API_KEY。');

    let token;
    try {
        const response = await callMoloco(tokenUrl, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ api_key: apiKey }),
        });
        if (!response.ok) return result(502, `Moloco API Key 换取令牌失败（HTTP ${response.status}）。`);
        token = (await response.json())?.token;
    } catch {
        return result(502, 'Moloco 鉴权请求失败，或返回了无法读取的数据。');
    }
    if (typeof token !== 'string' || !token.trim()) return result(502, 'Moloco 未返回可用令牌。');

    try {
        const response = await callMoloco(publisherUrl, {
            headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        });
        if (!response.ok) {
            return result(502, `API Key 已换取令牌，但 Publisher 查询失败（HTTP ${response.status}）。`);
        }
        await response.json();
        return result(200, 'Moloco API Key 鉴权与 Publisher 查询通过。');
    } catch {
        return result(502, 'API Key 已换取令牌，但 Publisher 查询失败或返回了无法读取的数据。');
    }
}
