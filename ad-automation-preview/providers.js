const liftoff = {
    appIdKey: 'vungle_app_id',
    appIdLabel: 'Liftoff App ID',
    slotsKey: 'placements',
};

export const providers = {
    pangle: {
        endpoint: 'https://api.hiyyk.com',
        appIdKey: 'pangle_app_id',
        appIdLabel: 'Pangle App ID',
        slotsKey: 'slots',
        legacyStatus: 'reuse',
    },
    vungle: {
        ...liftoff,
        endpoint: 'https://vungle-auto-api.joeykwok012.workers.dev',
        legacyStatus: 'created-only',
    },
    liftoff,
    unity: {
        endpoint: 'https://unity-api.hiyyk.com',
        appIdKey: 'unity_app_id',
        appIdLabel: 'Unity Application ID',
        gameIdLabel: 'Unity Game ID',
        slotsKey: 'placements',
        legacyStatus: 'name-fallback',
    },
    mintegral: {
        appIdKey: 'app_id',
        appIdLabel: 'Mintegral App ID',
        slotsKey: 'placements',
        placementIdLabel: 'Placement ID',
        slotIdLabel: 'Unit ID',
    },
    ironsource: {
        appIdKey: 'app_id',
        appIdLabel: 'ironSource App Key',
        slotsKey: 'placements',
    },
    admob: {
        appIdKey: 'app_id',
        appIdLabel: 'AdMob App ID',
        slotsKey: 'placements',
    },
    bigo: {
        appIdKey: 'app_id',
        appIdLabel: 'BIGO App ID',
        slotsKey: 'placements',
        manual: true,
        dashboard: 'https://www.bigossp.com/login',
        manualSlotLabel: 'Slot ID',
        maxNetwork: 'BIGO_BIDDING',
        maxAppField: 'App ID',
    },
    moloco: {
        appIdKey: 'app_id',
        appIdLabel: 'Moloco App Key',
        slotsKey: 'placements',
        manual: true,
        dashboard: 'https://publisher.moloco.cloud/',
        manualSlotLabel: 'Ad Unit ID',
        maxNetwork: 'MOLOCO_BIDDING',
        maxAppField: 'App Key',
    },
};

const slotTypes = [
    ['reward', '激励视频', 'REWARD'],
    ['inter', '插屏广告', 'INTER'],
    ['banner', 'Banner 广告', 'BANNER'],
];

function identifier(value) {
    if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : '';
    if (typeof value !== 'string') return '';
    const id = value.trim();
    const isAdMobId = /^ca-app-pub-\d{16}[~/]\d{10}$/.test(id);
    return (isAdMobId || /^[A-Za-z0-9_-][A-Za-z0-9_.:-]*$/.test(id)) && id !== '0' ? id : '';
}

function readSlot(slot, provider) {
    const id = identifier(slot?.id);
    const name = typeof slot?.name === 'string' ? slot.name : '';
    const legacyFailure = typeof slot?.id === 'string' && /^创建失败[:：]/.test(slot.id);
    if (slot?.status === 'failed' || legacyFailure) {
        const reason = slot.message || (legacyFailure ? slot.id : '创建失败');
        return { name, status: typeof reason === 'string' ? reason : '创建失败' };
    }
    if (provider.manual && (!id || id === '1')) return { name, status: '请填写有效广告位 ID' };
    if (!id) return { name, status: '接口未返回有效 ID' };
    // Liftoff's internal placement ID uses 24 hexadecimal characters.
    if (provider.appIdKey === 'vungle_app_id' && /^[a-f0-9]{24}$/i.test(id)) {
        return { name, status: '接口未返回广告位 Reference ID' };
    }
    const placementId = provider.placementIdLabel ? identifier(slot.placement_id) : '';
    if (provider.placementIdLabel && !placementId) return { name, status: '未确认 Placement ID' };
    if (slot.status === 'existing') return { id, name, placementId, status: '已复用' };
    if (slot.status === 'created' || slot.is_new === true) return { id, name, placementId, status: '新建' };
    if (slot.status === 'inactive') return { id, name, needsActivation: true, status: '已返回 ID · 请到后台启用' };
    if (provider.manual) return { id, name, status: '手动录入' };
    if (provider.legacyStatus === 'reuse' && slot.is_new === false) return { id, name, status: '已复用' };
    if (provider.legacyStatus === 'created-only' || (provider.legacyStatus === 'name-fallback' && id === name)) {
        return { name, status: '接口未确认广告位状态' };
    }
    return { id, name, status: '已返回 ID' };
}

export function readPlacements(data, provider) {
    // Older Unity responses use the application ID for both unity_app_id and unity_project_id.
    const legacyUnityId = provider.gameIdLabel ? identifier(data.unity_project_id) : '';
    const parsedAppId = identifier(data[provider.appIdKey]) || legacyUnityId;
    const appId = provider.manual && parsedAppId === '1' ? '' : parsedAppId;
    let appStatus = appId && typeof data.is_app_exists === 'boolean'
        ? (data.is_app_exists ? '已复用' : '新建')
        : '';
    if (appStatus === '已复用' && provider.appIdKey === 'pangle_app_id' && data.platform_verified !== true) {
        appStatus = '已复用 · 请在 Pangle 核对应用平台';
    }
    return {
        appId,
        gameId: provider.gameIdLabel ? identifier(data.unity_game_id) : '',
        appName: typeof data.app_name === 'string' ? data.app_name : '',
        appStatus,
        slots: slotTypes.map(([key, label, format]) => ({ label, format, ...readSlot(data[provider.slotsKey]?.[key], provider) })),
    };
}

export function workerEndpoint(providerName) {
    return `/api/ad-placements/${providerName}`;
}

export async function requestPlacements(provider, input) {
    const sameOrigin = provider.endpoint.startsWith('/');
    const signal = AbortSignal.timeout(sameOrigin ? 90000 : 45000);
    let response;
    try {
        response = await fetch(provider.endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
            signal,
        });
    } catch {
        if (signal.aborted) throw new Error('请求超时，平台可能仍在处理。请先核对平台记录。');
        if (sameOrigin) throw new Error('无法连接建位接口。请先检查接口或登录 Cloudflare Access。');
        throw new Error('无法连接建位接口。请检查网络，并在重试前核对平台记录。');
    }

    let payload;
    try {
        payload = await response.json();
    } catch {
        if (signal.aborted) throw new Error('请求超时，平台可能仍在处理。请先核对平台记录。');
        if (sameOrigin && [404, 405].includes(response.status)) {
            throw new Error('此平台的 Cloudflare 建位接口尚未部署。');
        }
        throw new Error(`接口返回了无法读取的结果（HTTP ${response.status}）。请先核对平台记录。`);
    }

    if (!response.ok || payload?.code !== 200) {
        if (sameOrigin && response.status === 401 && payload?.error === '请先登录。') {
            const error = new Error('请在新标签页重新登录工作台，再返回本页重试。');
            error.loginPath = '/__auth/login';
            throw error;
        }
        const detail = payload?.message ?? payload?.error;
        const message = typeof detail === 'string' ? detail.trim() : '';
        if (message) throw new Error(message);
        if (Number.isInteger(payload?.code) && payload.code !== 200) {
            throw new Error(`建位接口返回错误（${payload.code}）。`);
        }
        if (!response.ok) throw new Error(`建位接口返回错误（HTTP ${response.status}）。`);
        throw new Error('接口未返回有效的建位状态。请先核对平台记录。');
    }
    if (!payload.data || typeof payload.data !== 'object' || Array.isArray(payload.data)) {
        throw new Error('接口未返回应用及广告位数据。请先核对平台记录。');
    }
    return payload.data;
}
