import { maxFormats, prepareMaxCsv, readMaxCsv } from './max-csv.js?v=maxcsv1';
import { enhanceForm } from './glass-controls.js?v=maxcsv1';

export function initMaxCsvPanel(panel, sharedForm, getResults) {
    const fileInput = panel.querySelector('#max-csv-file');
    const target = panel.querySelector('#max-csv-target');
    const app = panel.querySelector('#max-csv-app');
    const units = panel.querySelector('#max-csv-units');
    const selectors = [...units.querySelectorAll('select')];
    const status = panel.querySelector('#max-csv-status');
    const result = panel.querySelector('#max-csv-result');
    const summary = panel.querySelector('#max-csv-summary');
    const report = panel.querySelector('#max-csv-report');
    const preview = panel.querySelector('#max-csv-preview');
    const download = panel.querySelector('#max-csv-download');
    const platform = () => sharedForm.elements.namedItem('platform').value;
    let groupPlatform = platform();
    let csv;
    let output;
    let readVersion = 0;

    function invalidate() {
        output = undefined;
        result.hidden = true;
        download.disabled = true;
        preview.disabled = !app.value || !selectors.some(select => select.value);
    }

    function setOptions(select, placeholder, options, selected = '') {
        select.replaceChildren(new Option(placeholder, ''), ...options);
        select.value = selected;
        select.disabled = !options.length;
        select.dispatchEvent(new Event('change'));
    }

    function refreshUnits() {
        const group = csv?.groups.get(app.value);
        units.hidden = !group;
        const entries = group ? [...group.units] : [];
        for (const [index, format] of maxFormats.entries()) {
            const inferred = entries.filter(([, unit]) => format.pattern.test(unit.name));
            setOptions(selectors[index], '跳过此格式',
                entries.map(([id, unit]) => new Option(`${unit.name} · ${id}`, id)),
                inferred.length === 1 ? inferred[0][0] : '');
        }
        invalidate();
    }

    function refreshApps() {
        groupPlatform = platform();
        const apps = csv ? [...csv.groups].filter(([, group]) => group.platform === groupPlatform) : [];
        apps.sort(([, a], [, b]) => a.application.localeCompare(b.application));
        setOptions(app, '请选择应用', apps.map(([key, group]) => new Option(group.application, key)));
        target.hidden = !apps.length;
        refreshUnits();
        if (!csv) return;
        const system = groupPlatform === 'android' ? 'Android' : 'iOS';
        status.textContent = apps.length ? `已读取 ${apps.length} 个 ${system} 应用，请选择回填目标。`
            : `CSV 中没有 ${system} 应用。请核对上方目标系统和导出文件。`;
    }

    enhanceForm(panel);
    fileInput.addEventListener('change', async () => {
        const version = ++readVersion;
        const file = fileInput.files[0];
        csv = undefined;
        refreshApps();
        status.textContent = '';
        if (!file) return;
        if (file.size > 8 * 1024 * 1024) {
            status.textContent = '文件超过 8 MB，请缩小 MAX 导出范围后再试。';
            return;
        }
        status.textContent = '正在读取 MAX CSV…';
        try {
            const buffer = await file.arrayBuffer();
            if (version !== readVersion) return;
            const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
            csv = readMaxCsv(text);
            refreshApps();
        } catch (error) {
            if (version !== readVersion) return;
            status.textContent = error instanceof TypeError ? '无法读取文件，请使用 MAX 原始 UTF-8 CSV。' : error.message;
        }
    });
    panel.addEventListener('change', event => {
        if (event.target === app) refreshUnits();
        if (selectors.includes(event.target)) invalidate();
    });
    sharedForm.addEventListener('input', () => {
        if (platform() !== groupPlatform) refreshApps();
        else invalidate();
    });
    preview.addEventListener('click', () => {
        invalidate();
        result.hidden = false;
        report.replaceChildren();
        const results = getResults();
        if (!results.length) {
            summary.textContent = '请先在上方取得当前应用的 ironSource 竞价或 Moloco 结果，再预览替换。';
            return;
        }
        const selected = Object.fromEntries(selectors.map(select => [select.dataset.format, select.value]));
        try {
            const changes = prepareMaxCsv(csv, app.value, selected, results);
            const source = sharedForm.elements.namedItem('app_name').value.trim();
            summary.textContent = `${source} → ${csv.groups.get(app.value).application} · ${changes.count} 个单元格将更新。`;
            for (const message of changes.report) {
                const item = document.createElement('li');
                item.textContent = message;
                report.append(item);
            }
            if (!changes.count) return;
            output = changes.text;
            download.disabled = false;
        } catch (error) {
            summary.textContent = error.message;
        }
    });
    download.addEventListener('click', () => {
        if (!output) return;
        const url = URL.createObjectURL(new Blob([output], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = fileInput.files[0].name.replace(/(?:\.csv)?$/i, '-filled.csv');
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    return invalidate;
}
