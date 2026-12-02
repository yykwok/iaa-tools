const utf8 = new TextDecoder("utf-8", { fatal: true });
const utf16 = new TextDecoder("utf-16be", { fatal: true, ignoreBOM: true });
const maxObjects = 50000;

function invalid() {
  throw Error("属性列表格式无效或过于复杂。");
}

function xmlPlist(bytes) {
  const isLE = bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0x3c && bytes[1] === 0;
  const isBE = bytes[0] === 0xfe && bytes[1] === 0xff || bytes[0] === 0 && bytes[1] === 0x3c;
  const decoder = isLE ? new TextDecoder("utf-16le", { fatal: true }) : isBE ? new TextDecoder("utf-16be", { fatal: true }) : utf8;
  const source = decoder.decode(bytes);
  // Standard plist documents may declare Apple's DTD. Strip it before parsing, and reject custom entities.
  const xml = source.replace(/<!DOCTYPE\s+plist\s+PUBLIC\s+"-\/\/Apple(?:(?: Computer)?,? Inc\.)?\/\/DTD PLIST 1\.0\/\/EN"\s+"https?:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd"\s*>/i, "");
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) invalid();
  const root = new DOMParser().parseFromString(xml, "application/xml").documentElement;
  if (root?.tagName !== "plist" || root.children.length !== 1) invalid();
  let objects = 0;
  function read(node, depth) {
    if (depth > 40 || ++objects > maxObjects) invalid();
    if (node.tagName === "dict") {
      const result = Object.create(null);
      if (node.children.length % 2) invalid();
      for (let i = 0; i < node.children.length; i += 2) {
        const key = node.children[i];
        if (key.tagName !== "key" || key.children.length || Object.hasOwn(result, key.textContent)) invalid();
        result[key.textContent] = read(node.children[i + 1], depth + 1);
      }
      return result;
    }
    if (node.tagName === "array") return Array.from(node.children, item => read(item, depth + 1));
    if (node.children.length) invalid();
    const value = node.textContent;
    switch (node.tagName) {
      case "true": return true;
      case "false": return false;
      case "integer":
      case "real": return Number(value);
      case "date": return new Date(value);
      case "data": return null;
      case "string": return value;
      default: invalid();
    }
  }
  return read(root.firstElementChild, 0);
}

function binaryPlist(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const trailer = bytes.length - 32;
  if (trailer < 8) invalid();
  function uint(at, width, limit) {
    if (at < 0 || width < 1 || width > 8 || at + width > limit) invalid();
    let result = 0;
    for (let i = 0; i < width; i++) result = result * 256 + bytes[at + i];
    if (!Number.isSafeInteger(result)) invalid();
    return result;
  }
  const offsetWidth = bytes[trailer + 6], refWidth = bytes[trailer + 7];
  const count = uint(trailer + 8, 8, bytes.length);
  const top = uint(trailer + 16, 8, bytes.length);
  const table = uint(trailer + 24, 8, bytes.length);
  if (!count || count > maxObjects || top >= count || table < 8 || offsetWidth < 1 || offsetWidth > 8
      || refWidth < 1 || refWidth > 8 || table + count * offsetWidth > trailer) invalid();
  const cache = new Map();
  const active = new Set();
  let remainingReferences = maxObjects * 2;
  function read(index, depth) {
    if (index >= count || depth > 40 || active.has(index)) invalid();
    if (cache.has(index)) return cache.get(index);
    active.add(index);
    let at = uint(table + index * offsetWidth, offsetWidth, trailer);
    if (at < 8 || at >= table) invalid();
    const marker = bytes[at++];
    const type = marker >> 4, size = marker & 15;
    let result;
    if (type === 0 && [0, 8, 9].includes(size)) result = size === 0 ? null : size === 9;
    else if (type === 1 && size <= 4) {
      const width = 2 ** size;
      if (at + width > table) invalid();
      if (width >= 8) result = view.getBigInt64(at + width - 8);
      else result = uint(at, width, table);
      if (typeof result === "bigint" && result <= BigInt(Number.MAX_SAFE_INTEGER) && result >= BigInt(Number.MIN_SAFE_INTEGER)) result = Number(result);
    } else if (type === 2 && (size === 2 || size === 3) || type === 3 && size === 3) {
      const width = 2 ** size;
      if (at + width > table) invalid();
      result = width === 4 ? view.getFloat32(at) : view.getFloat64(at);
      if (type === 3) result = new Date(Date.UTC(2001, 0, 1) + result * 1000);
    } else if (type === 8 && size < 8) {
      result = uint(at, size + 1, table);
    } else if ([4, 5, 6, 7, 10, 12, 13].includes(type)) {
      let length = size;
      if (size === 15) {
        const integer = bytes[at++];
        if ((integer >> 4) !== 1) invalid();
        const width = 2 ** (integer & 15);
        length = uint(at, width, table);
        at += width;
      }
      const width = type === 13 ? refWidth * 2 : type >= 10 ? refWidth : type === 6 ? 2 : 1;
      if (length > (table - at) / width) invalid();
      if (type === 4) result = null;
      else if (type <= 7) result = (type === 6 ? utf16 : utf8).decode(bytes.subarray(at, at + length * width));
      else {
        remainingReferences -= type === 13 ? length * 2 : length;
        if (remainingReferences < 0) invalid();
        const ref = position => read(uint(at + position * refWidth, refWidth, table), depth + 1);
        if (type === 13) {
          result = Object.create(null);
          for (let i = 0; i < length; i++) {
            const key = ref(i);
            if (typeof key !== "string" || Object.hasOwn(result, key)) invalid();
            result[key] = ref(i + length);
          }
        } else result = Array.from({ length }, (_, i) => ref(i));
      }
    } else invalid();
    active.delete(index);
    cache.set(index, result);
    return result;
  }
  return read(top, 0);
}

export function readPlist(bytes) {
  const binary = bytes.length >= 8 && bytes.subarray(0, 8).every((value, i) => value === "bplist00".charCodeAt(i));
  const result = binary ? binaryPlist(bytes) : xmlPlist(bytes);
  if (!result || Object.getPrototypeOf(result) !== null) invalid();
  return result;
}
