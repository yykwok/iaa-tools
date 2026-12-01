import { providers, requestPlacements, workerEndpoint } from './providers.js?v=moloco2';
import { resultView } from './results.js?v=moloco5';
import { trackAdRequest } from './request-timing.js?v=2';
import { bindStorePlatform } from './store-platform.js?v=1';
import { enhanceForm } from './glass-controls.js?v=glass2';

const platforms = [
    { id: 'unity', name: 'Unity Ads', icon: 'U', detail: 'Game ID · Placement ID' },
    { id: 'pangle', name: 'Pangle', icon: 'P', detail: 'App ID · 代码位 ID', fields: ['category-field'] },
    { id: 'moloco', name: 'Moloco', icon: 'Mo', detail: 'App Key · Ad Unit ID',
        fields: ['moloco-availability-field', 'moloco-category-field', 'ccpa-field'] },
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

function showValidation(control, message) {
    control.setCustomValidity(message);
    control.reportValidity();
    control.setCustomValidity('');
    return false;
}

function validateSharedInput(platformId, lookup) {
    if (!sharedForm.reportValidity()) return false;
    if (!appName.value.trim()) return showValidation(appName, '请输入应用名称。');
    if (['pangle', 'moloco'].includes(platformId) && !storeUrl.value.trim()) {
        return showValidation(storeUrl, '请填写 App Store 或 Google Play 链接。');
    }
    if (!lookup && platformId !== 'admob' && !coppa.value) {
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
    const availability = list.querySelector('[name="moloco_available_in_store"]');
    availability.checked = false;
    availability.dispatchEvent(new Event('change', { bubbles: true }));
    syncStoreFields();
});

for (const platform of platforms) {
    const { id, name, icon, detail, fields } = platform;
    const isMoloco = id === 'moloco';
    const provider = { ...providers[id], endpoint: workerEndpoint(id), manual: false };
    const card = cardTemplate.content.firstElementChild.cloneNode(true);
    const toggle = card.querySelector('input[role="switch"]');
    const body = card.querySelector('.build-platform-body');
    const form = body.querySelector('form');
    const options = form.querySelector('.build-platform-fields');
    const button = form.querySelector('button');
    const link = form.querySelector('a');
    const resultBox = body.querySelector('.result-box');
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
    button.textContent = '创建或复用广告位';
    const checkLabel = isMoloco ? '检查 Moloco API' : '检查接口';
    link.href = provider.endpoint;
    link.textContent = checkLabel;
    let lookupButton;
    if (isMoloco) {
        lookupButton = document.createElement('button');
        lookupButton.type = 'submit';
        lookupButton.formNoValidate = true;
        lookupButton.className = 'build-platform-link';
        lookupButton.textContent = '查询已有广告位';
        button.after(lookupButton);
        const manual = link.cloneNode();
        manual.href = './moloco/';
        manual.textContent = '手动整理 ID';
        link.after(manual);
    }

    for (const field of fields || []) options.append(document.getElementById(field).content.cloneNode(true));
    for (const input of form.querySelectorAll('[name="link_store"], [name="taxonomy"], [name="store_id"]')) {
        const taxonomyGroup = input.closest('[data-ironsource-taxonomy]');
        conditionalFields.push({
            control: taxonomyGroup || input,
            field: taxonomyGroup || input.closest('label'),
            showWithUrl: input.name !== 'store_id',
        });
    }
    const taxonomyCode = form.querySelector('[data-taxonomy-code]');
    const taxonomy = taxonomyCode && form.elements.namedItem(taxonomyCode.dataset.taxonomyCode || 'taxonomy');
    if (taxonomyCode) {
        taxonomy.addEventListener('change', () => {
            const manual = taxonomy.value === 'manual';
            taxonomyCode.disabled = !manual;
            taxonomyCode.closest('label').hidden = !manual;
        });
    }

    toggle.addEventListener('change', () => {
        body.hidden = !toggle.checked;
        count.textContent = `${list.querySelectorAll('input[role="switch"]:checked').length} 个已开启`;
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        const lookup = Boolean(lookupButton && event.submitter === lookupButton);
        if (!toggle.checked || button.disabled || !validateSharedInput(id, lookup)) return;

        const input = Object.fromEntries([...new FormData(sharedForm), ...new FormData(form)]);
        input.app_name = input.app_name.trim();
        if (taxonomy?.value === 'lookup') input[taxonomy.name] = '';
        if (taxonomy?.value === 'manual') input[taxonomy.name] = taxonomyCode.value.trim();
        if (isMoloco) input.moloco_action = lookup ? 'lookup' : 'create';
        if (input.app_category_code) input.app_category_code = Number(input.app_category_code);
        const category = form.elements.namedItem('app_category_code')?.selectedOptions[0]?.text;
        const action = lookup ? lookupButton : button;
        const buttonText = action.textContent;
        const result = resultView(resultBox, lookup ? { ...provider, lookup: true } : provider);
        toggle.disabled = true;
        button.disabled = true;
        if (lookupButton) lookupButton.disabled = true;
        action.textContent = lookup ? '正在查询…' : '正在提交…';
        result.showStatus(lookup ? '正在查询 Moloco 广告位…' : '正在提交建位请求…', 'pending');
        const request = trackAdRequest(() => requestPlacements(provider, input));
        try {
            result.showResult(await request.response, input, category);
            link.href = provider.endpoint;
            link.textContent = checkLabel;
        } catch (error) {
            if (error.loginPath) {
                link.href = error.loginPath;
                link.textContent = '重新登录工作台';
            }
            result.showStatus(error.message, 'error');
        } finally {
            request.appendTiming(resultBox);
            button.disabled = false;
            if (lookupButton) lookupButton.disabled = false;
            toggle.disabled = false;
            action.textContent = buttonText;
        }
    });
    list.append(card);
    enhanceForm(form);
}
syncStoreFields();
