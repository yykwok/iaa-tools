const apple = "https://developer.apple.com";
const resources = apple + "/documentation/bundleresources";
const guidelines = apple + "/app-store/review/guidelines/";
const provisioning = apple + "/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles";
const privacyGuide = apple + "/documentation/technotes/tn3181-debugging-an-invalid-privacy-manifest";
const reasonsGuide = resources + "/describing-use-of-required-reason-api";
const sdkGuide = apple + "/support/third-party-SDK-requirements/";
const submissions = apple + "/app-store/submitting/";
const platformMinimum = 26;

const string = value => typeof value === "string" ? value.trim() : "";
const list = value => Array.isArray(value) ? value : [];
const dict = value => value && Object.getPrototypeOf(value) === null;
const review = (message, source) => [message, "review", source];
const error = (message, source) => [message, "error", source];
const detail = (message, source) => [message, null, source];

function section(title, summary, rows, note) {
  const errors = rows.filter(row => row[1] === "error").length;
  const reviews = rows.filter(row => row[1] === "review").length;
  const counts = [errors && errors + " 项异常", reviews && reviews + " 项需核对"].filter(Boolean).join("，");
  return { title, result: errors ? "error" : reviews ? "review" : "ok",
    summary: counts ? counts + "。" + summary : summary, rows, note, errors, reviews };
}

function buildParts(value) {
  return /^\d{1,12}(?:\.\d{1,12}){0,2}$/.test(value) ? value.split(".").map(Number) : null;
}

function compareBuild(current, previous) {
  for (let index = 0; index < 3; index++) {
    const difference = (current[index] ?? 0) - (previous[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

function identityChecks(info, expected) {
  const rows = [];
  const bundle = string(info.CFBundleIdentifier), version = string(info.CFBundleShortVersionString), build = string(info.CFBundleVersion);
  const identifierGuide = resources + "/information-property-list/cfbundleidentifier";
  const versionGuide = resources + "/information-property-list/cfbundleshortversionstring";
  const buildGuide = resources + "/information-property-list/cfbundleversion";
  const bundlePattern = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*$/;
  if (!bundlePattern.test(bundle)) rows.push(error("Bundle ID 缺失或格式无效。", identifierGuide));
  else if (expected.bundle && bundle !== expected.bundle) rows.push(error("Bundle ID 不一致 · 包内 " + bundle + " ｜ 预期 " + expected.bundle, identifierGuide));
  else rows.push(detail("Bundle ID · " + bundle + (expected.bundle ? " ｜ 与预期一致" : ""), identifierGuide));

  if (!/^\d+\.\d+\.\d+$/.test(version)) rows.push(error("版本号缺失或格式无效。应使用类似 1.2.0 的三段数字。", versionGuide));
  else if (expected.version && version !== expected.version) rows.push(error("版本号不一致 · 包内 " + version + " ｜ 目标 " + expected.version, versionGuide));
  else rows.push(detail("版本号 · " + version + (expected.version ? " ｜ 与目标一致" : ""), versionGuide));

  const current = buildParts(build);
  if (!current) rows.push(error("构建号缺失或格式无效。应使用 1 至 3 段数字。", buildGuide));
  else rows.push(detail("构建号 · " + build, buildGuide));
  if (expected.targetBuild && current) {
    const target = buildParts(expected.targetBuild);
    if (target && compareBuild(current, target) === 0) rows.push(detail("构建号与表格一致 · " + build, buildGuide));
    else rows.push(error("构建号与表格不一致 · 包内 " + build + " ｜ 预期 " + expected.targetBuild, buildGuide));
  }
  if (expected.build) {
    const previous = buildParts(expected.build);
    if (!previous) rows.push(review("上次上传的构建号格式无效，请输入同版本的数字构建号。", buildGuide));
    else if (expected.version && version !== expected.version) rows.push(review("当前版本和目标版本不同，需核实同版本的构建号基准。", buildGuide));
    else if (current && compareBuild(current, previous) <= 0) rows.push(error("构建号未递增 · 包内 " + build + " ｜ 上次 " + expected.build, buildGuide));
    else if (current) rows.push(detail("同版本构建号已递增 · " + expected.build + " → " + build, buildGuide));
  }

  const name = string(info.CFBundleDisplayName) || string(info.CFBundleName);
  if (name) rows.push(detail("显示名称 · " + name));
  const missing = [["bundle", "Bundle ID"], ["version", "目标版本"], ["build", "上次构建号"]]
    .filter(([key]) => !expected[key] && (key !== "build" || !expected.targetBuild)).map(([, label]) => label);
  const summary = missing.length ? "待提供" + missing.join("、") + "后可继续比对。" : "已按填写的发行参数进行比对。";
  const group = section("包名与版本", summary, rows);
  if (missing.length && group.result === "ok") group.result = "review";
  return group;
}

function releaseConfigChecks(data, expected) {
  const rows = [];
  const placements = expected.placements ?? [];
  const settings = [
    ["Firebase App ID", string(data.release?.firebase), expected.firebase, "GoogleService-Info.plist", "https://firebase.google.com/support/guides/init-options"],
    ["AdMob App ID", string(data.info.GADApplicationIdentifier), expected.admob, "Info.plist", "https://developers.google.com/admob/ios/quick-start"],
  ];
  for (const [label, actual, target, file, source] of settings) {
    if (actual && target && actual !== target) rows.push(error(label + " 不一致 · 包内 " + actual + " ｜ 表格 " + target, source));
    else if (!actual && target) rows.push(review(label + " · 未从 " + file + " 读取，请核对实际初始化配置。表格值 " + target, source));
    else if (actual) rows.push(detail(label + " · " + actual + (target ? " ｜ 与表格一致" : " ｜ 待提供表格参数"), source));
  }
  const max = data.release?.max;
  const formats = { banner: "横幅", inter: "插屏", video: "激励视频" };
  if (placements.length && !max) rows.push(review("未读取到可比对的 MAX 包内配置。表格中的 " + placements.length + " 个场景需人工核对。"));
  for (const { type, scene, code } of placements) {
    const label = ["MAX", formats[type], scene].filter(Boolean).join(" · ");
    if (!max) { rows.push(detail(label + " · 表格 " + code)); continue; }
    const units = max.units.filter(unit => unit.type === type);
    const matchingScene = scene ? units.filter(unit => unit.id === scene) : units;
    if (matchingScene.some(unit => unit.code.toLowerCase() === code)) rows.push(detail(label + " · " + code + " ｜ 与表格一致"));
    else if (!units.length) rows.push(review(label + " · 包内未读取到该广告类型，请核对表格值 " + code));
    else if (matchingScene.length) rows.push(error(label + " · 包内 " + [...new Set(matchingScene.map(unit => unit.code))].join("、") + " ｜ 表格 " + code));
    else if (units.some(unit => unit.code.toLowerCase() === code)) rows.push(review(label + " · ID 已找到，请核对场景绑定 " + code));
    else rows.push(review(label + " · 未找到同名场景或对应 ID，请核对表格值 " + code));
  }
  if (!rows.length) return null;
  const compared = settings.some(([, , target]) => target) || placements.length;
  const group = section("发行配置", compared ? "已按确认的表格参数校对。" : "已读取包内配置，导入参数表后可校对。", rows,
    max && placements.length ? "MAX 包内配置来源 · " + max.path + "。实际触发场景请用送审版本验证。" : undefined);
  if (!compared) group.result = "review";
  return group;
}

const deviceFamilies = [[1, "iPhone"], [2, "iPad"]];
const deviceGuide = apple + "/documentation/xcode/build-settings-reference#Targeted-Device-Families";
const duoGuide = apple + "/iphone-duo/prepare/";
const iconGuide = apple + "/documentation/xcode/configuring-your-app-icon";

function deviceRows(info, sdk) {
  const raw = info.UIDeviceFamily;
  const families = Array.isArray(raw) ? raw : [raw];
  const knownFamilies = families.length > 0 && families.every(value => Number.isInteger(value) && value > 0);
  const rows = deviceFamilies.map(([id, label]) => {
    const support = !knownFamilies ? "无法确认原生支持" : families.includes(id) ? "声明原生支持" : "未声明原生支持";
    return [label + " · " + support, "info"];
  });

  const sdkMajorMinor = sdk >>> 8; // Mach-O encodes major, minor, and patch as 16:8:8 bits.
  let duo;
  if (!knownFamilies) duo = "设备声明缺失或无效，无法判断布局";
  else if (!families.includes(1)) duo = "包内未声明 iPhone 支持";
  else if (!sdk) duo = "未能确认 iOS SDK 版本，无法判断布局";
  else if (sdkMajorMinor >= (27 << 8) + 1) duo = "达到双屏原生布局 SDK 条件，实际适配待验证";
  else if (sdkMajorMinor >= (27 << 8)) duo = "部分内屏布局（iOS 27.0 SDK）";
  else duo = "旧 SDK 兼容布局";
  rows.push(["iPhone Duo · " + duo, "info", duoGuide]);
  rows.push(detail("设备声明（UIDeviceFamily） · " + (knownFamilies ? families.join("、") : "缺失或无效"), deviceGuide));
  return rows;
}

function sdkChecks(info, executable, appIcon) {
  const sdk = executable.device && executable.sdk ? executable.sdk : 0;
  const rows = [];
  if (executable.missing) rows.push(error("找不到主应用的可执行文件。"));
  else if (executable.invalid) rows.push(error("主可执行文件的 Mach-O 头无法解析。"));
  else if (executable.device === false) rows.push(error("主可执行文件缺少 iOS 真机 arm64 构建。请用真机目标重新归档。", submissions));
  else if (!executable.device) rows.push(review("无法从可执行文件确认 iOS 真机构建，请用 Xcode 验证归档。", submissions));

  const major = sdk >>> 16;
  if (sdk) {
    const version = [major, (sdk >>> 8) & 255, sdk & 255].join(".").replace(/\.0$/, "");
    if (major < platformMinimum) rows.push(error("iOS SDK " + version + " 低于当前上传要求（iOS 26 SDK）。", submissions));
    else rows.push(detail("主可执行文件使用 iOS SDK " + version + "。", submissions));
  } else rows.push(review("未能从主可执行文件确认 iOS SDK 版本。", submissions));
  const declared = string(info.DTSDKName);
  if (declared) rows.push(detail("包内 SDK 记录 · " + declared));
  const xcode = string(info.DTXcode);
  if (/^\d{4}$/.test(xcode) && Number(xcode) < platformMinimum * 100) {
    rows.push(error("包内 Xcode 记录低于当前上传要求（Xcode 26）。", submissions));
  } else if (xcode) rows.push(detail("包内 Xcode 记录 · " + xcode));
  const minimumOS = string(info.MinimumOSVersion);
  if (minimumOS) rows.push(detail("最低支持 iOS · " + minimumOS));

  const hasLaunch = ["UILaunchStoryboardName", "UILaunchStoryboards", "UILaunchScreen", "UILaunchScreens"]
    .some(key => string(info[key]) || dict(info[key]) || Array.isArray(info[key]) && info[key].length);
  if (major >= 27 && !hasLaunch) rows.push(error("iOS 27 SDK 构建缺少启动画面配置。", apple + "/documentation/technotes/tn3208-preparing-your-apps-launch-screen-to-meet-app-store-requirements"));
  if (appIcon) rows.push(["App 图标 · " + appIcon.message, appIcon.status, iconGuide]);
  rows.push(...deviceRows(info, sdk));
  return section("上架构建要求", "设备支持按包内声明和构建 SDK 判断。", rows,
    "Apple 已公布 2027 年 4 月起的 iOS 27 SDK 及最低 iOS 15 要求。跨期提交请核对最新要求。");
}

function signingChecks({ info, executable, profile, profileUnreadable }) {
  const rows = [];
  if (executable.signed === false) rows.push(error("主可执行文件中未找到有效范围的代码签名记录。", provisioning));
  else if (executable.signed) rows.push(detail("主可执行文件含代码签名记录。", provisioning));
  else rows.push(review("主可执行文件的签名记录未能读取。", provisioning));

  if (!profile) rows.push(review(profileUnreadable ? "无法读取内嵌描述文件。" : "包内未找到描述文件，请确认是否为提交用导出包。", provisioning));
  else {
    const entitlements = dict(profile.Entitlements) ? profile.Entitlements : {};
    const teams = list(profile.TeamIdentifier).filter(value => typeof value === "string");
    if (teams.length) rows.push(detail("描述文件 Team ID · " + teams.join("、"), provisioning));
    const expiry = profile.ExpirationDate instanceof Date ? profile.ExpirationDate.valueOf() : NaN;
    if (Number.isFinite(expiry)) {
      const date = new Date(expiry).toISOString().slice(0, 10);
      rows.push(expiry <= Date.now() ? error("描述文件已过期 · " + date, provisioning) : detail("描述文件到期日 · " + date, provisioning));
    } else rows.push(review("描述文件有效期未能读取。", provisioning));

    const development = entitlements["get-task-allow"] === true;
    const enterprise = profile.ProvisionsAllDevices === true;
    const devices = Array.isArray(profile.ProvisionedDevices);
    if (development || enterprise || devices) {
      const kind = development ? "开发签名" : enterprise ? "企业分发" : "设备限定分发";
      rows.push(error("描述文件显示为" + kind + "，请使用 App Store 分发方式导出。", provisioning));
    } else rows.push(detail("描述文件未显示开发、企业或设备限定分发标记。", provisioning));

    const applicationId = string(entitlements["application-identifier"]);
    const suffix = applicationId.slice(applicationId.indexOf(".") + 1);
    const bundle = string(info.CFBundleIdentifier);
    if (!applicationId || !applicationId.includes(".")) rows.push(review("描述文件的 App ID 未能读取。", provisioning));
    else if (bundle && suffix !== bundle && suffix !== "*" && !(suffix.endsWith(".*") && bundle.startsWith(suffix.slice(0, -1)))) {
      rows.push(error("描述文件 App ID 与 Bundle ID 不匹配 · " + applicationId, provisioning));
    } else rows.push(detail("描述文件 App ID · " + applicationId, provisioning));
  }
  const group = section("签名配置", "证书信任链、签名完整性和扩展签名需用 Xcode 验证。", rows);
  if (group.result === "ok") group.result = "review";
  return group;
}

const knownSDKs = new Set([
  "Abseil", "AFNetworking", "Alamofire", "AppAuth", "Capacitor", "Charts", "Cordova", "FBAEMKit", "FBLPromises",
  "FBSDKCoreKit", "FBSDKCoreKit_Basics", "FBSDKLoginKit", "FBSDKShareKit", "FirebaseABTesting", "FirebaseAuth",
  "FirebaseCore", "FirebaseCoreDiagnostics", "FirebaseCoreExtension", "FirebaseCoreInternal", "FirebaseCrashlytics",
  "FirebaseDynamicLinks", "FirebaseFirestore", "FirebaseInstallations", "FirebaseMessaging", "FirebaseRemoteConfig",
  "Flutter", "FMDB", "GoogleDataTransport", "GoogleSignIn", "GoogleToolboxForMac", "GoogleUtilities", "grpcpp",
  "GTMAppAuth", "GTMSessionFetcher", "hermes", "Kingfisher", "Lottie", "nanopb", "OneSignal", "OneSignalCore",
  "OneSignalExtension", "OneSignalOutcomes", "OpenSSL", "Promises", "Protobuf", "RealmSwift", "RxCocoa", "RxRelay",
  "RxSwift", "SDWebImage", "SnapKit", "Starscream", "SwiftyJSON", "UnityFramework",
].map(name => name.toLowerCase()));

function privacyProblems(values) {
  const reasons = values.NSPrivacyAccessedAPITypes;
  const collected = values.NSPrivacyCollectedDataTypes;
  const domains = values.NSPrivacyTrackingDomains;
  const tracking = values.NSPrivacyTracking;
  const problems = [];
  const nonEmptyText = entries => Array.isArray(entries) && entries.length > 0 && entries.every(string);
  const keys = ["NSPrivacyTracking", "NSPrivacyTrackingDomains", "NSPrivacyCollectedDataTypes", "NSPrivacyAccessedAPITypes"];
  if (Object.keys(values).some(key => !keys.includes(key))) problems.push("包含不识别的顶层键");
  if (tracking !== undefined && typeof tracking !== "boolean") problems.push("跟踪声明不是布尔值");
  if (tracking === true && !nonEmptyText(domains)) problems.push("声明跟踪但未填写有效的跟踪域名");
  else if (domains !== undefined && (!Array.isArray(domains) || domains.some(domain => !string(domain) || /[/:*\s]/.test(domain)))) problems.push("跟踪域名列表格式无效");
  else if (tracking !== true && list(domains).length) problems.push("填写了跟踪域名但未声明跟踪");
  if (reasons !== undefined && (!Array.isArray(reasons) || reasons.some(item => !dict(item) || !string(item.NSPrivacyAccessedAPIType)
      || !nonEmptyText(item.NSPrivacyAccessedAPITypeReasons) || item.NSPrivacyAccessedAPITypeReasons.some(code => !/^[A-Z0-9]{4}\.\d+$/.test(code))))) {
    problems.push("必需理由 API 类别或理由代码格式无效");
  }
  if (collected !== undefined && (!Array.isArray(collected) || collected.some(item => !dict(item) || !string(item.NSPrivacyCollectedDataType)
      || typeof item.NSPrivacyCollectedDataTypeLinked !== "boolean" || typeof item.NSPrivacyCollectedDataTypeTracking !== "boolean"
      || !nonEmptyText(item.NSPrivacyCollectedDataTypePurposes)))) problems.push("数据收集声明结构不完整");
  return problems;
}

function privacyChecks(data) {
  const rows = [];
  if (!data.primaryPrivacy) rows.push(review("主应用根目录未发现隐私清单。请确认自有代码是否使用必需理由 API 或收集数据。", reasonsGuide));
  for (const manifest of data.privacy) {
    if (!manifest.values) {
      rows.push(review("隐私清单无法读取 · " + manifest.path, privacyGuide));
      continue;
    }
    const problems = privacyProblems(manifest.values);
    if (problems.length) rows.push(error(manifest.path + " · " + problems.join("、"), privacyGuide));
    else rows.push(detail(manifest.path + " · 已读取，声明 " + list(manifest.values.NSPrivacyAccessedAPITypes).length + " 类必需理由 API。", reasonsGuide));
  }
  if (data.privacyOmitted) rows.push(review("另有 " + data.privacyOmitted + " 份清单超出本次读取上限，请用 Xcode 核对。", privacyGuide));
  for (const sdk of data.frameworks) {
    const name = sdk.name.slice(0, -".framework".length);
    if (!sdk.hasManifest && knownSDKs.has(name.toLowerCase())) rows.push(review(name + " · 未在框架目录内找到隐私清单，请核对 SDK 资源包及 Xcode 隐私报告。", sdkGuide));
  }
  const total = data.privacy.length + data.privacyOmitted;
  return section("隐私清单", "包内发现 " + total + " 份隐私清单。", rows,
    "包内只检查声明结构。理由代码是否获准并符合实际用途、静态链接的 SDK 及其签名，请对照 Xcode 隐私报告和 Apple 文档核实。");
}

function permissionChecks({ info, privacy, frameworks }) {
  const rows = [];
  const usage = Object.entries(info).filter(([key]) => /^NS.+UsageDescription(?:~\w+)?$/.test(key));
  const trackKey = "NSUserTrackingUsageDescription";
  const tracking = privacy.some(manifest => manifest.values?.NSPrivacyTracking === true);
  const trackingSignals = frameworks.some(sdk => /^(appsflyer|adjust|fbsdkcorekit|googlemobileads|applovinsdk)\.framework$/i.test(sdk.name));
  if (tracking && !string(info[trackKey])) rows.push(review("隐私清单声明跟踪，主 Info.plist 未见 ATT 用途说明。请核对本地化文案和授权流程。", guidelines + "#data-use-and-sharing"));
  else if (trackingSignals && !string(info[trackKey])) rows.push(review("发现广告或归因框架。若实际跨应用跟踪，请核对 ATT 提示和授权时机。", guidelines + "#data-use-and-sharing"));
  for (const [key, value] of usage) {
    const text = string(value);
    if (!text) rows.push(review(key + " · 主 Info.plist 中为空或格式无效，请核对本地化用途说明。", guidelines + "#privacy"));
    else rows.push(detail(key + " · " + text, guidelines + "#privacy"));
  }
  if (info.NSAppTransportSecurity?.NSAllowsArbitraryLoads === true) {
    rows.push(review("包内设置了 ATS 全局豁免。请核对必要性和审核说明。", resources + "/information-property-list/nsapptransportsecurity"));
  }
  const background = list(info.UIBackgroundModes).filter(string);
  if (background.length) rows.push(review("声明了后台模式 · " + background.join("、") + "。请确认实际功能需要。", guidelines + "#software-requirements"));
  const group = section("权限用途", "主应用声明 " + usage.length + " 项权限用途。实际弹窗和触发时机请实机核对。", rows);
  if (group.result === "ok") group.result = "review";
  return group;
}

function manualChecks() {
  return { title: "送审前人工核对", result: "review", errors: 0, reviews: 0,
    summary: "优先验证审核账号、正式后端和 App 隐私申报。",
    note: "按本次送审版本、实际功能和目标地区逐项确认。",
    rows: [
      detail("审核访问 · 用审核账号实测登录和正式后端。在审核备注写清受限功能和内购的操作路径。", apple + "/app-store/review/"),
      detail("真机验收 · 验证首启、最旧支持系统、iPad（如支持）、权限授权和拒绝后的流程。", guidelines),
      detail("隐私申报 · 确认隐私政策可访问，App Store Connect 的隐私标签覆盖本版本和 SDK 的真实数据行为。", apple + "/app-store/app-privacy-details/"),
      detail("账号功能 · 支持创建账号时实测 App 内删除账号。如提供第三方社交登录，核对 Apple 的同等登录选项要求。", guidelines),
      detail("内购 · 验证支付、可恢复项目、订阅条款及随机付费奖励概率披露（如适用）。", guidelines + "#payments"),
      detail("商店资料 · 截图需与提审版本及支持的设备匹配，并完成年龄分级和审核联系信息。", apple + "/help/app-store-connect/reference/screenshot-specifications/"),
      detail("上架账号 · 核对协议、加密出口合规和目标市场申报（如欧盟交易者信息）。", apple + "/help/app-store-connect/manage-app-information/overview-of-export-compliance/"),
    ] };
}

export function checkIPA(data, expected) {
  return [identityChecks(data.info, expected), sdkChecks(data.info, data.executable, data.appIcon), releaseConfigChecks(data, expected),
    signingChecks(data), privacyChecks(data), permissionChecks(data), manualChecks()].filter(Boolean);
}
