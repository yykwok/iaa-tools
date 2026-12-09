const decoder = new TextDecoder("utf-8", { fatal: true });
const catalogLimit = 64 * 1024 * 1024;
const appearanceKey = 7, partKey = 2, idiomKey = 15, identifierKey = 17;
const appIconPart = 220;
const iosIdioms = [0, 1, 2, 6]; // Universal, phone, pad, and App Store marketing.
const otherAppearances = /Dark|Tint|Clear|HighContrast/i;

function take(view, at, length) {
  if (at > view.byteLength || length > view.byteLength - at) throw Error("Invalid asset catalog range");
  return new DataView(view.buffer, view.byteOffset + at, length);
}

function text(view) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const end = bytes.indexOf(0);
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end));
}

// Read the BOM index and CoreUI rendition metadata without decoding bitmap payloads.
// Format reference: https://blog.timac.org/2018/1018-reverse-engineering-the-car-file-format/
function openCatalog(bytes) {
  const whole = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (text(take(whole, 0, 8)) !== "BOMStore" || whole.getUint32(8) !== 1) throw Error("Unsupported asset catalog");
  const index = take(whole, whole.getUint32(16), whole.getUint32(20));
  const count = index.getUint32(0);
  if (count > 250000 || 4 + count * 8 > index.byteLength) throw Error("Invalid asset catalog index");
  function block(number) {
    if (number >= count) throw Error("Invalid asset catalog block");
    const at = 4 + number * 8;
    return take(whole, index.getUint32(at), index.getUint32(at + 4));
  }

  const table = take(whole, whole.getUint32(24), whole.getUint32(28));
  const varCount = table.getUint32(0);
  if (varCount > 1024) throw Error("Invalid asset catalog table");
  const variables = new Map();
  for (let i = 0, at = 4; i < varCount; i++) {
    const number = table.getUint32(at);
    const size = table.getUint8(at + 4);
    const name = text(take(table, at + 5, size));
    if (variables.has(name) || number >= count) throw Error("Invalid asset catalog variable");
    variables.set(name, number);
    at += 5 + size;
  }
  function* entries(name) {
    const head = block(variables.get(name) ?? count);
    if (text(take(head, 0, 4)) !== "tree") throw Error("Invalid asset catalog tree");
    const expected = head.getUint32(16);
    if (expected > 100000) throw Error("Asset catalog tree too large");
    const seen = new Set();
    let node = head.getUint32(8), leaves = false, read = 0, depth = 0;
    while (true) {
      if (seen.has(node)) throw Error("Cyclic asset catalog tree");
      seen.add(node);
      const page = block(node);
      const kind = page.getUint16(0), size = page.getUint16(2);
      if (kind > 1 || 12 + size * 8 > page.byteLength) throw Error("Invalid asset catalog tree page");
      if (kind === 0) {
        if (leaves || !size || ++depth > 32) throw Error("Invalid asset catalog branch");
        node = page.getUint32(12); // Start with the leftmost leaf, then follow its sibling chain.
        continue;
      }
      leaves = true;
      read += size;
      if (read > expected) throw Error("Invalid asset catalog entry count");
      for (let i = 0; i < size; i++) yield [block(page.getUint32(12 + i * 8)), block(page.getUint32(16 + i * 8))];
      node = page.getUint32(4);
      if (!node) break;
    }
    if (read !== expected) throw Error("Incomplete asset catalog tree");
  }
  const header = block(variables.get("CARHEADER") ?? count);
  if (text(take(header, 0, 4)) !== "RATC") throw Error("Invalid asset catalog header");
  return { variables, block, entries };
}

function inspectCatalog(bytes, primary) {
  const { variables, block, entries } = openCatalog(bytes);
  const format = block(variables.get("KEYFORMAT") ?? 0);
  if (text(take(format, 0, 4)) !== "tmfk") throw Error("Unsupported rendition key format");
  const width = format.getUint32(8, true);
  if (!width || width > 64 || 12 + width * 4 > format.byteLength) throw Error("Invalid rendition key format");
  const keyTypes = Array.from({ length: width }, (_, i) => format.getUint32(12 + i * 4, true));
  const idIndex = keyTypes.indexOf(identifierKey), partIndex = keyTypes.indexOf(partKey);
  const appearanceIndex = keyTypes.indexOf(appearanceKey), idiomIndex = keyTypes.indexOf(idiomKey);
  if (idIndex < 0 || partIndex < 0 || new Set(keyTypes).size !== width) throw Error("Missing rendition attributes");
  const appearances = new Map();
  if (variables.has("APPEARANCEKEYS")) {
    for (const [value, key] of entries("APPEARANCEKEYS")) appearances.set(value.getUint16(0, true), text(key));
  }
  const facets = new Map();
  for (const [value, key] of entries("FACETKEYS")) {
    const name = text(key);
    if (primary.size ? !primary.has(name) : !/^AppIcon$/i.test(name)) continue;
    const count = value.getUint16(4, true);
    if (count > 64 || 6 + count * 4 > value.byteLength) throw Error("Invalid facet attributes");
    const attributes = new Map();
    for (let i = 0; i < count; i++) attributes.set(value.getUint16(6 + i * 4, true), value.getUint16(8 + i * 4, true));
    const id = attributes.get(identifierKey);
    if (id === undefined) continue;
    if (!facets.has(id)) facets.set(id, []);
    if (facets.get(id).length >= 16) throw Error("Too many icon facets with one identifier");
    facets.get(id).push({ name, attributes });
  }
  const verified = new Set();
  let hasIcon = false, uncertain = false, onlyOtherAppearance = false;
  for (const [value, key] of entries("RENDITIONS")) {
    if (key.byteLength < width * 2) throw Error("Invalid rendition key");
    const field = index => index < 0 ? 0 : key.getUint16(index * 2, true);
    const candidates = facets.get(field(idIndex)) || [];
    const part = field(partIndex);
    hasIcon ||= part === appIconPart;
    if (!primary.size) {
      if (part === appIconPart || candidates.length) uncertain = true;
      continue;
    }
    const matches = candidates.filter(facet => primary.has(facet.name) && [...facet.attributes].every(([type, token]) => {
      const index = keyTypes.indexOf(type);
      return index < 0 || field(index) === token;
    }));
    if (!matches.length) continue;
    if (matches.length > 1 || value.byteLength < 184 || text(take(value, 0, 4)) !== "ISTC") { uncertain = true; continue; }
    const layout = value.getUint16(36, true);
    if (layout === 1010) continue; // A size index is not itself an icon bitmap.
    if (part !== appIconPart || layout < 10 || layout > 50) { uncertain = true; continue; }
    if (value.getUint32(12, true) !== 1024 || value.getUint32(16, true) !== 1024 || !iosIdioms.includes(field(idiomIndex))) continue;
    const payload = value.getUint32(180, true);
    if (!payload || 184 + value.getUint32(168, true) + payload > value.byteLength) { uncertain = true; continue; }
    const token = field(appearanceIndex), appearance = appearances.get(token);
    if (appearance === "UIAppearanceAny" || !appearance && token === 0 && ![...appearances.values()].includes("UIAppearanceAny")) {
      verified.add(matches[0].name);
    } else if (appearance && otherAppearances.test(appearance)) onlyOtherAppearance = true;
    else uncertain = true;
  }
  return { verified, hasIcon, uncertain, onlyOtherAppearance };
}

export async function checkAppIcon(info, files, read, signal) {
  const configurations = [info.CFBundleIcons?.CFBundlePrimaryIcon, info["CFBundleIcons~ipad"]?.CFBundlePrimaryIcon];
  const primary = new Set(configurations.map(icon => icon?.CFBundleIconName).filter(name => typeof name === "string" && name));
  if (!primary.size && typeof info.CFBundleIconName === "string" && info.CFBundleIconName) primary.add(info.CFBundleIconName);
  const catalogs = files.filter(name => /^[^/]+\.car$/i.test(name)).sort((a, b) => (a !== "Assets.car") - (b !== "Assets.car"));
  const verified = new Set();
  let uncertain = catalogs.length > 3 || files.some(name => /^[^/]+\.icon(?:\/|$)/i.test(name));
  let onlyOtherAppearance = false;
  for (const name of catalogs.slice(0, 3)) {
    signal.throwIfAborted();
    try {
      const result = inspectCatalog(await read(name, catalogLimit), primary);
      result.verified.forEach(icon => verified.add(icon));
      uncertain ||= result.uncertain || !primary.size && result.hasIcon;
      onlyOtherAppearance ||= result.onlyOtherAppearance;
    } catch {
      uncertain = true;
    }
  }
  signal.throwIfAborted();
  if (primary.size && verified.size === primary.size) {
    return { status: "info", message: "已在编译资源目录核实主图标的 1024 × 1024 默认外观（Any Appearance）· " + [...verified].join("、") + "。" };
  }
  const guidance = "在 Xcode 核对主 AppIcon 的 Any Appearance 槽位是否使用 1024 × 1024 PNG，再验证归档。";
  if (uncertain) return { status: "review", message: "包内未能确认 1024 × 1024 默认外观主图标。" + guidance };
  const reason = !catalogs.length ? "主应用包内未找到编译资源目录。"
    : onlyOtherAppearance ? "找到其他外观的 1024 × 1024 图标，缺少默认外观主图标。"
      : "编译资源目录中缺少 1024 × 1024 默认外观主图标。";
  return { status: "error", message: reason + guidance };
}
