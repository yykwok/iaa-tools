const columnLabels = {
    toolId: 'Unique CSV Tool ID - Please do not update',
    application: 'Application',
    platform: 'Platform',
    name: 'MAX Ad Unit Name',
    unitId: 'MAX Ad Unit ID',
    network: 'Network Name',
    appId: 'App ID (',
    appKey: 'App Key (',
    placement: 'Ad Unit ID (',
};

export const maxFormats = [
    { id: 'REWARD', pattern: /(?:^|[\s_-])(?:reward(?:ed)?(?:[\s_-]video)?|rv)$/i },
    { id: 'INTER', pattern: /(?:^|[\s_-])(?:inter(?:stitial)?|is)$/i },
    { id: 'BANNER', pattern: /(?:^|[\s_-])banner$/i },
];

const csvNetworks = {
    ironsource: { label: 'ironSource', names: ['ironsource', 'ironsource bidding'], applicationColumn: 'appId' },
    moloco: { label: 'Moloco', names: ['moloco bidding'], applicationColumn: 'appKey' },
};

function parseRecords(text) {
    const records = [];
    const field = /("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n|\n|\r|$)/y;
    field.lastIndex = text.startsWith('\uFEFF') ? 1 : 0;
    let record = [];
    while (field.lastIndex < text.length || record.length) {
        const cell = field.exec(text);
        if (!cell) throw new Error('CSV 有无法读取的引号或字段，请使用 MAX 原始导出文件。');
        const [ , raw, separator] = cell;
        const quoted = raw.startsWith('"');
        const value = quoted ? raw.slice(1, -1).replaceAll('""', '"') : raw;
        record.push({ value, quoted, start: cell.index, end: cell.index + raw.length });
        if (separator === ',') continue;
        if (record.length !== 1 || value !== '') records.push(record);
        record = [];
    }
    return records;
}

export function readMaxCsv(text) {
    const [header, ...records] = parseRecords(text);
    if (!header || !records.length) throw new Error('CSV 中没有可读取的 MAX 广告单元。');
    const columns = Object.fromEntries(Object.entries(columnLabels).map(([key, label]) => {
        const indexes = header.map(({ value }, index) => {
            const matches = label.endsWith('(') ? value.startsWith(label) : value === label;
            return matches ? index : -1;
        }).filter(index => index !== -1);
        if (indexes.length !== 1) throw new Error('CSV 缺少唯一的 MAX 列。请使用 Ad Unit Manager 的原始导出。');
        return [key, indexes[0]];
    }));

    const groups = new Map();
    const toolIds = new Set();
    for (const record of records) {
        if (record.length !== header.length) throw new Error('CSV 数据列数有误，请重新从 MAX 导出。');
        const value = col => record[columns[col]].value.trim();
        const toolId = value('toolId');
        const unitId = value('unitId');
        const name = value('name');
        const application = value('application');
        const platform = value('platform').toLowerCase();
        if (!toolId || toolIds.has(toolId) || !unitId || !name || !application) {
            throw new Error('CSV 有重复的行 ID 或缺少应用及广告单元信息，请重新从 MAX 导出。');
        }
        toolIds.add(toolId);
        const key = JSON.stringify([platform, application]);
        if (!groups.has(key)) groups.set(key, { application, platform, units: new Map() });
        const units = groups.get(key).units;
        if (!units.has(unitId)) units.set(unitId, { name, rows: [] });
        const unit = units.get(unitId);
        if (unit.name !== name) throw new Error('同一 MAX 广告单元 ID 对应多个名称，请重新从 MAX 导出。');
        unit.rows.push({ network: value('network').toLowerCase(), record });
    }
    return { text, groups, columns };
}

function isReadyId(value) {
    return typeof value === 'string' && value !== '0' && value !== '1'
        && /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/.test(value);
}

export function prepareMaxCsv(csv, groupKey, selectedUnits, results) {
    const units = csv.groups.get(groupKey)?.units;
    const selection = maxFormats.map(format => [format, selectedUnits[format.id]]).filter(([, unitId]) => unitId);
    if (!units || !selection.length || selection.some(([, id]) => !units.has(id))) {
        throw new Error('请先选择目标应用和至少一个 MAX 广告单元。');
    }
    if (new Set(selection.map(([, id]) => id)).size !== selection.length) {
        throw new Error('同一个 MAX 广告单元只能对应一种广告格式。');
    }
    const edits = [];
    const report = [];
    for (const [format, unitId] of selection) {
        const unit = units.get(unitId);
        for (const { provider, appId, slots } of results) {
            const network = csvNetworks[provider];
            if (!network) continue;
            const label = `${unit.name} · ${network.label}`;
            const slot = slots.find(item => item.format === format.id);
            if (!isReadyId(appId) || !isReadyId(slot?.id) || slot.needsActivation) {
                report.push(`${label} · 跳过，缺少可用的应用或广告位 ID`);
                continue;
            }
            const rows = unit.rows.filter(row => network.names.includes(row.network));
            if (rows.length !== 1) {
                report.push(`${label} · 跳过，${rows.length ? '存在多条网络记录' : '导出表里没有该网络'}`);
                continue;
            }
            const [{ record }] = rows;
            const fields = [[record[csv.columns[network.applicationColumn]], appId],
                [record[csv.columns.placement], slot.id]];
            if (fields.some(([cell, value]) => cell.value.trim() !== '1' && cell.value !== value)) {
                report.push(`${label} · 跳过，原表含有其他 ID 或非占位值`);
                continue;
            }
            const changes = fields.filter(([cell, value]) => cell.value !== value);
            for (const [{ start, end, quoted }, value] of changes) {
                edits.push({ start, end, value: quoted ? `"${value}"` : value });
            }
            report.push(`${label} · ${changes.length ? `替换 ${changes.length} 个占位值` : 'ID 已一致'}`);
        }
    }
    const parts = [];
    let index = 0;
    for (const edit of edits.sort((first, second) => first.start - second.start)) {
        parts.push(csv.text.slice(index, edit.start), edit.value);
        index = edit.end;
    }
    parts.push(csv.text.slice(index));
    return { text: parts.join(''), count: edits.length, report };
}
