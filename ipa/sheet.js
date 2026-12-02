import { adFields } from "../aab/ad-fields.js?v=adheaders1";
import { inspectAdLayout, normalize } from "../aab/ad-layout.js?v=ios1";
import { bindFilePicker } from "../aab/file-picker.js";

const byId = id => document.getElementById(id);
const scalar = {
  bundle: { label: "Bundle ID", header: /^(?:ios)?(?:包名|应用包名|bundleid|bundleidentifier|cfbundleidentifier|packagename|package)$/, value: /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/ },
  version: { label: "目标版本", header: /^(?:ios)?(?:目标版本|版本号|版本|version|appversion|marketingversion|cfbundleshortversionstring)$/, value: /^\d{1,12}(?:\.\d{1,12}){2}$/ },
  targetBuild: { label: "预期构建号", header: /^(?:ios)?(?:预期构建号|目标构建号|构建号|build|buildnumber|cfbundleversion)$/, value: /^\d{1,12}(?:\.\d{1,12}){0,2}$/ },
  build: { label: "同版本上次上传的构建号", header: /^(?:ios)?(?:(?:同版本)?上次(?:已)?上传(?:的)?构建号|上次构建号|previousbuild|lastuploadedbuild|lastbuild)$/, value: /^\d{1,12}(?:\.\d{1,12}){0,2}$/ },
  firebase: { label: "Firebase App ID", header: /^(?:ios)?(?:appid|googleappid|(?:默认)?firebase(?:appid|应用id))$/, value: /^1:\d+:ios:[0-9a-z]+$/i },
  admob: { ...adFields[0], header: new RegExp(adFields[0].header.source + "|^(?:ios)?(?:应用id|appid|gadapplicationidentifier)$") },
};
const adTypes = new Map(adFields.filter(field => field.type).map(field => [field.key, field]));
const allFields = [...Object.entries(scalar), ...adTypes];
const fieldName = text => normalize(text).replace(/^ios(?=admob|max)|ios$/g, "");
const platformName = text => /^(?:android|and|安卓|aab)(?:参数|配置)?$/.test(normalize(text)) ? "android"
  : /^(?:ios|iphone|ipad|ipa|苹果)(?:参数|配置)?$/.test(normalize(text)) ? "ios" : "";
const formatName = { banner: "横幅", video: "激励视频", inter: "插屏" };
let excelLibrary;

function loadExcel() {
  if (!excelLibrary) excelLibrary = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/@e965/xlsx@0.20.3/dist/xlsx.full.min.js";
    script.integrity = "sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT";
    script.crossOrigin = "anonymous";
    script.onload = () => resolve(window.XLSX);
    script.onerror = () => { excelLibrary = undefined; script.remove(); reject(Error("表格读取组件加载失败，请重新选择文件。")); };
    document.head.append(script);
  });
  return excelLibrary;
}

export function readCandidates(book, utils) {
  const candidates = [];
  for (const [index, name] of book.SheetNames.entries()) {
    if (book.Workbook?.Sheets?.[index]?.Hidden) continue;
    const sheet = book.Sheets[name];
    const cells = Object.keys(sheet).filter(address => /^[A-Z]+\d+$/.test(address)).flatMap(address => {
      const item = sheet[address];
      const text = String(item.w ?? item.v ?? "").trim();
      return text ? [{ address, text, ...utils.decode_cell(address) }] : [];
    });
    if (cells.length > 12000) throw Error("单个工作表内容过多，请仅保留本次校对所需的行。");
    const at = new Map(cells.map(cell => [cell.r + ":" + cell.c, cell]));
    const layout = inspectAdLayout(cells, "ios");
    const sheetPlatform = platformName(name);
    const rowPlatforms = new Map();
    const platformColumns = new Set(cells.filter(cell => /^(?:平台|系统|操作系统|platform|os)$/.test(normalize(cell.text))).map(cell => cell.c));
    for (const cell of cells) {
      const platform = platformName(cell.text);
      if (platform && platformColumns.has(cell.c)) rowPlatforms.set(cell.r, platform);
    }
    const platformAt = cell => layout.platformAt(cell.r, cell.c) || rowPlatforms.get(cell.r) || sheetPlatform;
    const values = new Map(), placements = new Map();
    function add(key, cell, scene = "") {
      if (platformAt(cell) === "android") return;
      const field = scalar[key] || adTypes.get(key);
      if (!field.value.test(cell.text)) return;
      if (field.type) {
        const code = cell.text.toLowerCase();
        placements.set([field.type, scene, code].join("|"), { type: field.type, scene, code, address: cell.address });
      } else {
        if (!values.has(key)) values.set(key, new Map());
        values.get(key).set(cell.text, { text: cell.text, address: cell.address });
      }
    }
    const matching = text => allFields.filter(([, field]) => field.header.test(fieldName(text)));
    for (const cell of cells) {
      if (platformAt(cell) === "android") continue;
      const inline = cell.text.match(/^([^:：=]{1,55})\s*[:：=]\s*(.+)$/);
      if (inline) {
        for (const [key] of matching(inline[1])) add(key, { ...cell, text: inline[2].trim() });
      }
      const fields = matching(cell.text);
      if (!fields.length) continue;
      const right = at.get(cell.r + ":" + (cell.c + 1));
      if (right && platformAt(right) !== "android" && fields.some(([, field]) => field.value.test(right.text))) {
        for (const [key] of fields) add(key, right);
        continue;
      }
      for (let step = 1; step <= 100; step++) {
        const down = at.get((cell.r + step) + ":" + cell.c);
        if (!down || !fields.some(([, field]) => field.value.test(down.text))) break;
        for (const [key] of fields) add(key, down);
      }
    }
    for (const pair of layout.pairs) {
      const unit = pair.at(-1);
      if (unit.field) add(unit.field, unit, pair.length > 2 ? pair[1].text : "");
    }
    if (values.size || placements.size) candidates.push({ name, values, placements: [...placements.values()] });
  }
  return candidates;
}

export function setupIPASheet(onApply) {
  const file = byId("ipa-sheet"), fileName = byId("ipa-sheet-file"), status = byId("ipa-sheet-status");
  const review = byId("ipa-sheet-review"), choice = byId("ipa-sheet-choice"), tab = byId("ipa-sheet-tab");
  const form = byId("ipa-sheet-form"), fields = byId("ipa-sheet-fields"), list = byId("ipa-sheet-placements");
  const applied = byId("ipa-sheet-applied"), source = byId("ipa-sheet-source");
  let sheets = [], revision = 0;

  function draw() {
    fields.replaceChildren();
    list.replaceChildren();
    const sheet = sheets[Number(tab.value)] || null;
    form.hidden = !sheet || !tab.value;
    if (form.hidden) return;
    for (const [key, options] of sheet.values) {
      const label = document.createElement("label");
      label.className = "sheet-field";
      label.append(scalar[key].label);
      const input = document.createElement(options.size === 1 ? "input" : "select");
      input.name = key;
      if (options.size === 1) {
        const [value] = options.values();
        const location = document.createElement("small");
        input.type = "text";
        input.maxLength = 255;
        input.autocomplete = "off";
        input.value = value.text;
        location.textContent = "表格来源 · " + value.address;
        label.append(input, location);
      } else {
        input.add(new Option("识别到多个值，请选择", ""));
        for (const value of options.values()) input.add(new Option(value.text + " · " + value.address, value.text));
        label.append(input);
      }
      fields.append(label);
    }
    if (!sheet.placements.length) return;
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "核对 " + sheet.placements.length + " 个 MAX 广告位";
    details.append(summary);
    for (const [index, unit] of sheet.placements.entries()) {
      const label = document.createElement("label"), checkbox = document.createElement("input"), description = document.createElement("span"), location = document.createElement("small");
      label.className = "sheet-placement";
      checkbox.type = "checkbox";
      checkbox.name = "placement";
      checkbox.value = String(index);
      checkbox.checked = true;
      description.append([formatName[unit.type], unit.scene, unit.code].filter(Boolean).join(" ｜ "));
      location.textContent = "表格来源 · " + unit.address;
      description.append(location);
      label.append(checkbox, description);
      details.append(label);
    }
    list.append(details);
  }

  tab.addEventListener("change", draw);
  bindFilePicker(file, async workbook => {
    const attempt = ++revision;
    fileName.textContent = workbook.name;
    status.textContent = "正在读取表格…";
    review.hidden = true;
    sheets = [];
    try {
      if (!/\.(xlsx|xls|csv)$/i.test(workbook.name)) throw Error("请选择 .xlsx、.xls 或 .csv 文件。");
      if (workbook.size > 25 * 1024 * 1024) throw Error("表格超过 25 MB，请精简后重新选择。");
      const [excel, bytes] = await Promise.all([loadExcel(), workbook.arrayBuffer()]);
      if (attempt !== revision) return;
      let book;
      if (/\.csv$/i.test(workbook.name)) {
        let contents;
        try { contents = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
        catch { contents = new TextDecoder("gb18030", { fatal: true }).decode(bytes); }
        book = excel.read(contents, { type: "string", raw: true });
      } else book = excel.read(bytes, { type: "array", dense: false, cellFormula: false });
      sheets = readCandidates(book, excel.utils);
      if (!sheets.length) {
        status.textContent = "未识别到可校对的 iOS 参数。请检查列名，或手动填写版本参数。";
        return;
      }
      choice.hidden = sheets.length === 1;
      tab.replaceChildren(...(choice.hidden ? [] : [new Option("请选择工作表", "")]), ...sheets.map((entry, index) => new Option(entry.name, String(index))));
      review.hidden = false;
      status.textContent = choice.hidden ? "已识别 iOS 参数，请核对后应用。" : "有多个工作表，选择本次要校对的一张。";
      draw();
    } catch (failure) {
      if (attempt === revision) status.textContent = "表格读取失败。" + failure.message;
    }
  });

  form.addEventListener("submit", event => {
    event.preventDefault();
    const sheet = sheets[Number(tab.value)];
    if (!sheet || !tab.value) return;
    const formData = new FormData(form), values = {};
    for (const [key, field] of Object.entries(scalar)) {
      const value = (formData.get(key) || "").trim();
      if (!value) continue;
      if (!field.value.test(value)) {
        status.textContent = field.label + "格式不正确，请核对后再应用。";
        return;
      }
      values[key] = value;
    }
    const placements = formData.getAll("placement").map(index => sheet.placements[Number(index)]);
    const count = Object.keys(values).length + placements.length;
    if (!count) { status.textContent = "请至少选择一项要校对的参数。"; return; }
    const name = fileName.textContent + " · " + sheet.name;
    onApply({ name, values, placements });
    applied.hidden = false;
    source.textContent = "已应用 " + count + " 项 · " + name;
    status.textContent = "";
    review.hidden = true;
  });

  byId("ipa-sheet-clear").addEventListener("click", () => {
    onApply(null);
    applied.hidden = true;
    if (sheets.length) review.hidden = false;
  });
}
