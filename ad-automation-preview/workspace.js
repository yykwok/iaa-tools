import { providers, readPlacements, requestPlacements, workerEndpoint } from './providers.js?v=max2';
import { resultView } from './results.js?v=max2';
import { trackAdRequest } from '../ad-automation/request-timing.js?v=2';
import { bindStorePlatform } from '../ad-automation/store-platform.js?v=1';
import { enhanceForm } from './glass-controls.js?v=maxcsv1';
import { initMaxCsvPanel } from './max-csv-panel.js?v=maxcsv1';

const platforms = [
    { id: 'unity', name: 'Unity Ads', icon: 'U', detail: 'Game ID · Placement ID' },
    { id: 'pangle', name: 'Pangle', icon: 'P', detail: 'App ID · 代码位 ID', fields: ['category-field'] },
    { id: 'moloco', name: 'Moloco', icon: 'Mo', detail: 'In-app bidding · App Key 与 Ad Unit ID', fields: ['manual-id-fields'] },
    { id: 'mintegral', name: 'Mintegral', icon: 'M', detail: 'Placement ID · Unit ID',
        fields: ['mode-field', 'store-id-field'] },
    { id: 'liftoff', name: 'Liftoff Monetize', icon: 'L', detail: 'App ID · Reference ID',
        fields: ['mode-field', 'taxonomy-field'] },
    { id: 'ironsource', name: 'ironSource Ads', icon: 'iS', detail: 'App Key · Instance ID',
        fields: ['mode-field', 'ironsource-taxonomy-field', 'ccpa-field'] },
    { id: 'admob', name: 'AdMob', icon: 'A', detail: 'App ID · Ad Unit ID', fields: ['link-store-field'] },
];

const sharedForm = document.getElementById('shared-app');
bindStorePlatform(sharedForm);
const appName = sharedForm.elements.namedItem('app_name');
const storeUrl = sharedForm.elements.namedItem('download_url');
const coppa = sharedForm.elements.namedItem('coppa');
const list = document.getElementById('platform-list');
const count = document.getElementById('enabled-count');
const cardTemplate = document.getElementById('platform-template');
const conditionalFields = [];
const maxResults = new Map();
const appIdentity = ({ app_name, platform, download_url }) => JSON.stringify([app_name.trim(), platform, download_url.trim()]);
const invalidateMaxCsv = initMaxCsvPanel(document.getElementById('max-csv'), sharedForm, () => {
    const currentApp = appIdentity(Object.fromEntries(new FormData(sharedForm)));
    return [...maxResults.values()].filter(entry => entry.identity === currentApp && entry.toggle.checked);
});

function showValidation(control, message) {
    control.setCustomValidity(message);
    control.reportValidity();
    control.setCustomValidity('');
    return false;
}

function validateSharedInput(platformId, provider) {
    if (!sharedForm.reportValidity()) return false;
    if (!appName.value.trim()) return showValidation(appName, '请输入应用名称。');
    if (platformId === 'pangle' && !storeUrl.value.trim()) {
        return showValidation(storeUrl, 'Pangle 需要 App Store 或 Google Play 链接。');
    }
    if (!provider.manual && platformId !== 'admob' && !coppa.value) {
        return showValidation(coppa, '请选择应用是否面向儿童。');
    }
    return true;
}

function syncStoreFields() {
    const hasUrl = Boolean(storeUrl.value.trim());
    for (const { control, field, showWithUrl } of conditionalFields) {
        const show = hasUrl === showWithUrl;
        field.hidden = !show;
        control.disabled = !show;
    }
}

enhanceForm(sharedForm);
sharedForm.addEventListener('submit', event => event.preventDefault());
sharedForm.addEventListener('input', event => {
    if (event.target !== storeUrl && event.target.name !== 'platform') return;
    const consent = list.querySelector('[name="link_store"]');
    consent.checked = false;
    consent.dispatchEvent(new Event('change', { bubbles: true }));
    syncStoreFields();
});

for (const platform of platforms) {
    const { id, name, icon, detail, fields } = platform;
    const provider = { ...providers[id], endpoint: workerEndpoint(id) };
    const card = cardTemplate.content.firstElementChild.cloneNode(true);
    const toggle = card.querySelector('input[role="switch"]');
    const body = card.querySelector('.build-platform-body');
    const form = body.querySelector('form');
    const options = form.querySelector('.build-platform-fields');
    const button = form.querySelector('button');
    const link = form.querySelector('a');
    const resultBox = body.querySelector('.result-box');
    const result = resultView(resultBox, provider);
    card.dataset.platform = id;
    card.querySelector('.build-icon').textContent = icon;
    const heading = card.querySelector('h3');
    heading.id = `platform-${id}`;
    heading.textContent = name;
    card.setAttribute('aria-labelledby', heading.id);
    card.querySelector('.build-platform-name p').textContent = detail;
    body.id = `platform-fields-${id}`;
    toggle.setAttribute('aria-label', `启用 ${name}`);
    toggle.setAttribute('aria-controls', body.id);
    button.textContent = provider.manual ? '整理 MAX 配置' : '创建或复用广告位';
    link.href = provider.manual ? provider.dashboard : provider.endpoint;
    link.textContent = provider.manual ? `打开 ${name} 后台` : '检查接口';

    for (const field of fields || []) options.append(document.getElementById(field).content.cloneNode(true));
    if (provider.manual) {
        options.querySelector('[data-app-id-label]').textContent = provider.appIdLabel;
        for (const label of options.querySelectorAll('[data-slot-id-label]')) {
            label.textContent = `${label.dataset.slotIdLabel} ${provider.maxSlotLabel}`;
        }
    }
    for (const input of form.querySelectorAll('[name="link_store"], [name="taxonomy"], [name="store_id"]')) {
        const taxonomyGroup = input.closest('[data-ironsource-taxonomy]');
        conditionalFields.push({
            control: taxonomyGroup || input,
            field: taxonomyGroup || input.closest('label'),
            showWithUrl: input.name !== 'store_id',
        });
    }
    const taxonomyCode = form.querySelector('[data-taxonomy-code]');
    if (taxonomyCode) {
        const taxonomy = form.elements.namedItem('taxonomy');
        taxonomy.addEventListener('change', () => {
            const manual = taxonomy.value === 'manual';
            taxonomyCode.disabled = !manual;
            taxonomyCode.closest('label').hidden = !manual;
        });
    }

    toggle.addEventListener('change', () => {
        body.hidden = !toggle.checked;
        count.textContent = `${list.querySelectorAll('input[role="switch"]:checked').length} 个已开启`;
        if (maxResults.has(id)) invalidateMaxCsv();
    });

    form.addEventListener('input', () => {
        if (maxResults.delete(id)) invalidateMaxCsv();
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!toggle.checked || button.disabled || !validateSharedInput(id, provider)) return;

        const input = Object.fromEntries([...new FormData(sharedForm), ...new FormData(form)]);
        input.app_name = input.app_name.trim();
        if (taxonomyCode && input.taxonomy === 'lookup') input.taxonomy = '';
        if (taxonomyCode && input.taxonomy === 'manual') input.taxonomy = taxonomyCode.value.trim();
        if (input.app_category_code) input.app_category_code = Number(input.app_category_code);
        if (maxResults.delete(id)) invalidateMaxCsv();
        function showPlacements(data, category) {
            result.showResult(data, input, category);
            if (id !== 'moloco' && (id !== 'ironsource' || input.mode !== 'bidding')) return;
            const { appId, slots } = readPlacements(data, provider);
            maxResults.set(id, { provider: id, identity: appIdentity(input), toggle, appId, slots });
            invalidateMaxCsv();
        }
        if (provider.manual) {
            showPlacements({
                app_id: input.app_id,
                placements: {
                    reward: { id: input.reward_id },
                    inter: { id: input.inter_id },
                    banner: { id: input.banner_id },
                },
            });
            return;
        }

        const category = form.elements.namedItem('app_category_code')?.selectedOptions[0]?.text;
        const buttonText = button.textContent;
        toggle.disabled = true;
        button.disabled = true;
        button.textContent = '正在提交…';
        result.showStatus('正在提交建位请求…', 'pending');
        const request = trackAdRequest(() => requestPlacements(provider, input));
        try {
            showPlacements(await request.response, category);
            link.href = provider.endpoint;
            link.textContent = '检查接口';
        } catch (error) {
            if (error.loginPath) {
                link.href = error.loginPath;
                link.textContent = '重新登录工作台';
            }
            result.showStatus(error.message, 'error');
        } finally {
            request.appendTiming(resultBox);
            button.disabled = false;
            toggle.disabled = false;
            button.textContent = buttonText;
        }
    });
    list.append(card);
    enhanceForm(form);
}
syncStoreFields();
