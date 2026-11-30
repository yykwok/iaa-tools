function platformFromStoreUrl(value) {
    let url;
    try {
        url = new URL(value.trim());
    } catch {
        return '';
    }
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return '';
    if (url.hostname === 'play.google.com' && url.pathname === '/store/apps/details' && url.searchParams.get('id')) {
        return 'android';
    }
    if (url.hostname === 'apps.apple.com' && /\/id\d{1,20}\/?$/.test(url.pathname)) return 'ios';
    return '';
}

export function bindStorePlatform(form) {
    const storeUrl = form.elements.namedItem('download_url');
    const platform = form.elements.namedItem('platform');
    storeUrl.addEventListener('input', () => {
        const detected = platformFromStoreUrl(storeUrl.value);
        if (detected) platform.value = detected;
    });
}
