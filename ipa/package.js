import { extractEntry, openEntry, zipEntries } from "../preflight/zip.js?v=1";
import { readPlist } from "./plist.js?v=1";
import { checkAppIcon } from "./app-icon.js?v=1";

const KiB = 1024;
const MiB = KiB * KiB;
const deviceARM64 = 0x0100000c;

function parseMachO(bytes, fileSize) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (bytes.length < 4) return { invalid: true };
  let at = 0, sliceSize = fileSize;
  const magic = view.getUint32(0);
  const fat64 = magic === 0xcafebabf || magic === 0xbfbafeca;
  if (fat64 || magic === 0xcafebabe || magic === 0xbebafeca) {
    const little = magic === 0xbfbafeca || magic === 0xbebafeca;
    if (bytes.length < 8) return { invalid: true };
    const count = view.getUint32(4, little), stride = fat64 ? 32 : 20;
    if (count > 64 || 8 + count * stride > bytes.length) return { invalid: true };
    const slices = [];
    for (let i = 0; i < count; i++) {
      const pos = 8 + i * stride;
      if (view.getUint32(pos, little) !== deviceARM64) continue;
      slices.push({ offset: fat64 ? Number(view.getBigUint64(pos + 8, little)) : view.getUint32(pos + 8, little),
        size: fat64 ? Number(view.getBigUint64(pos + 16, little)) : view.getUint32(pos + 12, little) });
    }
    if (!slices.length) return { device: false };
    slices.sort((a, b) => a.offset - b.offset);
    ({ offset: at, size: sliceSize } = slices[0]);
    if (!Number.isSafeInteger(at) || !Number.isSafeInteger(sliceSize) || at < 8 + count * stride || at + sliceSize > fileSize) return { invalid: true };
    if (slices.length > 1 || at + 32 > bytes.length) return { unverified: true };
  }
  if (at + 28 > bytes.length) return { invalid: true };
  const header = view.getUint32(at);
  if (header === 0xfeedface || header === 0xcefaedfe) return { device: false };
  const little = header === 0xcffaedfe;
  if ((!little && header !== 0xfeedfacf) || sliceSize < 32) return { invalid: true };
  if (at + 32 > bytes.length) return { unverified: true };
  const u32 = index => view.getUint32(index, little);
  if (u32(at + 4) !== deviceARM64) return { device: false };
  if (u32(at + 12) !== 2) return { invalid: true }; // MH_EXECUTE
  const commands = u32(at + 16), commandBytes = u32(at + 20);
  const end = at + 32 + commandBytes;
  if (end > at + sliceSize || commands > commandBytes / 8) return { invalid: true };
  if (end > bytes.length) return { unverified: true };
  const result = { device: null, sdk: 0, signed: false };
  let pos = at + 32;
  for (let i = 0; i < commands; i++) {
    if (pos + 8 > end) return { invalid: true };
    const type = u32(pos), size = u32(pos + 4);
    if (size < 8 || pos + size > end) return { invalid: true };
    if (type === 0x32 && size >= 24) { // LC_BUILD_VERSION
      result.device = u32(pos + 8) === 2; // PLATFORM_IOS
      result.sdk = u32(pos + 16);
    } else if (type === 0x25 && size >= 16 && result.device === null) { // LC_VERSION_MIN_IPHONEOS
      result.device = true;
      result.sdk = u32(pos + 12);
    } else if (type === 0x1d && size >= 16) { // LC_CODE_SIGNATURE
      const offset = u32(pos + 8), length = u32(pos + 12);
      result.signed = offset >= 32 + commandBytes && length >= 8 && offset + length <= sliceSize;
    }
    pos += size;
  }
  return pos === end ? result : { invalid: true };
}

async function readExecutable(file, entry) {
  const size = Math.min(entry.size, MiB);
  const bytes = new Uint8Array(size);
  const reader = (await openEntry(file, entry)).getReader();
  let at = 0;
  try {
    while (at < size) {
      const { done, value } = await reader.read();
      if (done) return { invalid: true };
      const chunk = value.subarray(0, size - at);
      bytes.set(chunk, at);
      at += chunk.length;
    }
  } finally {
    await reader.cancel();
  }
  return parseMachO(bytes, entry.size);
}

function provisionPlist(bytes) {
  // Apple's provisioning profiles wrap their XML payload in CMS. Read the payload as metadata only.
  const contents = new TextDecoder().decode(bytes);
  const start = contents.indexOf("<?xml"), end = contents.indexOf("</plist>", start);
  if (start < 0 || end < 0) throw Error("未识别描述文件中的属性列表。");
  return readPlist(new TextEncoder().encode(contents.slice(start, end + 8)));
}

async function releaseConfig(info, root, files, read, signal) {
  const firebasePath = root + "GoogleService-Info.plist";
  const result = { firebase: "", max: null };
  if (files.includes(firebasePath)) {
    try { result.firebase = readPlist(await read(firebasePath)).GOOGLE_APP_ID; }
    catch { /* The comparison will report the value as unverified. */ }
  }
  const paths = files.filter(path => path.endsWith("/definit.sm"));
  if (paths.length > 5 || typeof info.CFBundleIdentifier !== "string" || !info.CFBundleIdentifier) return result;
  const found = [];
  for (const path of paths) {
    signal.throwIfAborted();
    try {
      const data = JSON.parse(new TextDecoder().decode(await read(path, 2 * MiB)));
      if (data?.pack_name !== info.CFBundleIdentifier || !Array.isArray(data.ad_params)) continue;
      const units = data.ad_params.filter(entry => typeof entry?.id === "string" && typeof entry.type === "string"
        && typeof entry.code === "string" && /^[a-f0-9]{16}$/i.test(entry.code));
      if (units.length) found.push({ path: path.slice(root.length), units });
    } catch { /* Formats outside the known configuration are reviewed manually. */ }
  }
  if (found.length === 1) result.max = found[0];
  return result;
}

export async function inspectIPA(file, signal) {
  const zip = await zipEntries(file, name => name.startsWith("Payload/") && !name.endsWith("/"),
    { kind: "IPA", duplicate: "IPA 中有重复的包内文件。" });
  signal.throwIfAborted();
  const apps = [...zip.keys()].filter(name => /^Payload\/[^/]+\.app\/Info\.plist$/.test(name));
  if (apps.length !== 1) throw Error(apps.length ? "发现多个主应用，无法确定应检查哪个。" : "未找到 Payload 中的主应用 Info.plist。");
  const main = apps[0], root = main.slice(0, -"Info.plist".length);
  const read = (path, limit = 512 * KiB) => extractEntry(file, zip.get(path), limit, "包内元数据超过读取上限。");
  const info = readPlist(await read(main));
  signal.throwIfAborted();
  const name = info.CFBundleExecutable;
  const executablePath = typeof name === "string" && /^[^/\\\x00-\x1f]+$/.test(name) ? root + name : "";
  let executable = { missing: true };
  if (zip.has(executablePath)) {
    try { executable = await readExecutable(file, zip.get(executablePath)); }
    catch { executable = { invalid: true }; }
  }
  signal.throwIfAborted();
  const profilePath = root + "embedded.mobileprovision";
  const result = { info, executable, profile: null, profileUnreadable: false, privacy: [],
    primaryPrivacy: false, privacyOmitted: 0, frameworks: [] };
  if (zip.has(profilePath)) {
    try { result.profile = provisionPlist(await read(profilePath, 2 * MiB)); }
    catch { result.profileUnreadable = true; }
  }
  const files = [...zip.keys()].filter(name => name.startsWith(root));
  result.appIcon = await checkAppIcon(info, files.map(path => path.slice(root.length)), (name, limit) => read(root + name, limit), signal);
  result.release = await releaseConfig(info, root, files, read, signal);
  const frameworks = new Set();
  for (const path of files) {
    const match = /(?:^|\/)([^/]+\.framework)\//.exec(path.slice(root.length));
    if (match) {
      const folder = path.slice(0, root.length + match.index + match[0].length);
      frameworks.add(folder);
    }
  }
  const privacy = files.filter(path => path.endsWith("/PrivacyInfo.xcprivacy"));
  result.primaryPrivacy = zip.has(root + "PrivacyInfo.xcprivacy");
  result.frameworks = [...frameworks].map(path => ({ name: path.slice(0, -1).split("/").at(-1),
    // SDKs may copy the manifest in a resource bundle rather than beside the binary.
    hasManifest: false, path }));
  const frameworkByPath = new Map(result.frameworks.map(sdk => [sdk.path, sdk]));
  let bytesRead = 0;
  for (const path of privacy) {
    signal.throwIfAborted();
    const relative = path.slice(root.length);
    const framework = /(?:^|\/)([^/]+\.framework)\//.exec(relative);
    const sdk = framework && frameworkByPath.get(path.slice(0, root.length + framework.index + framework[0].length));
    if (sdk) sdk.hasManifest = true;
    const size = zip.get(path).size;
    if (result.privacy.length >= 120 || bytesRead + size > 8 * MiB) {
      result.privacyOmitted++;
      continue;
    }
    bytesRead += size;
    let values;
    try { values = readPlist(await read(path)); }
    catch { /* Report unreadable manifests individually. */ }
    result.privacy.push({ path: relative, values });
  }
  return result;
}
