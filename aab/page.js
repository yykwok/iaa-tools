import {adFields} from "./ad-fields.js?v=adheaders1";
import {bindFilePicker} from "./file-picker.js";
import {setupSheetImport} from "./sheet-import.js?v=cfds2-split";
const byId=id=>document.getElementById(id);
const games=byId("games"),form=byId("profile"),report=byId("report");
const conclusion=byId("conclusion");
const storageKey="yyk.aab.profiles.v1";
let profiles=[];
try { profiles=JSON.parse(localStorage.getItem(storageKey)||"[]"); if (!Array.isArray(profiles)) profiles=[]; } catch {}
function options(selected="") {
  games.length=1;
  for (const profile of profiles) games.add(new Option(profile.game,profile.game));
  games.value=selected;
  byId("profiles-help").textContent=profiles.length ? "选择配置可复用包名、构建号基准与 Firebase App ID。" : "暂无已保存配置。展开下方表单可添加常用游戏。";
}
options();
let imported=null;
function selected() { return imported || profiles.find(p=>p.game===games.value); }
const sheetImport=setupSheetImport(profile=>{
  imported=profile;
  if (profile) { games.value=""; form.reset(); }
  render();
});
games.onchange=()=>{
  imported=null; sheetImport.clearApplied();
  const profile=selected();
  for (const input of form.querySelectorAll("input")) input.value=profile?.[input.name]||"";
  byId("saved").textContent=""; render();
};
form.onsubmit=event=>{
  event.preventDefault();
  const data=Object.fromEntries([...new FormData(form)].map(([k,v])=>[k,v.trim()]));
  if (!data.game || !data.pkg) { byId("saved").textContent="请填写游戏名称和包名。"; return; }
  const next=[...profiles.filter(p=>p.game!==data.game),data];
  try { localStorage.setItem(storageKey,JSON.stringify(next)); }
  catch { byId("saved").textContent="浏览器未能保存配置。"; return; }
  imported=null; sheetImport.clearApplied(); profiles=next; options(data.game); byId("saved").textContent="已保存到本机"; render();
};
let bundle=null,activeWorker=null,readError="";
const status=byId("current-state");
function load(file) {
  if (!file) return;
  activeWorker?.terminate();
  bundle=null;
  readError="";
  render();
  status.textContent="正在读取 "+file.name;
  const worker=new Worker("./worker.js?v=gp256",{type:"module"});
  activeWorker=worker;
  function finish(result,error) {
    if (activeWorker!==worker) return;
    worker.terminate(); activeWorker=null;
    bundle=result;
    readError=error;
    status.textContent=file.name+" · "+(error||"已读取");
    render();
  }
  worker.onmessage=({data})=>finish(data.result,data.error);
  worker.onerror=()=>finish(null,"读取失败，请使用支持本地解压的新版浏览器。");
  worker.postMessage(file);
}
bindFilePicker(byId("current"),load);
const attention=/^android\.permission\.(READ_PHONE_STATE|READ_PRIVILEGED_PHONE_STATE|READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE|MANAGE_EXTERNAL_STORAGE|ACCESS_(FINE|COARSE|BACKGROUND)_LOCATION|CAMERA|RECORD_AUDIO|READ_CONTACTS|WRITE_CONTACTS|READ_SMS|POST_NOTIFICATIONS|READ_MEDIA_.*)$/;
const playPolicy = {
  checkedOn: "2026-12-02",
  referenceVersion: "2.5.6",
  phoneTargetApi: 36,
  targetUrl: "https://support.google.com/googleplay/android-developer/answer/11926878",
  pageSizeUrl: "https://developer.android.com/guide/practices/page-sizes",
  dataSafetyUrl: "https://support.google.com/googleplay/android-developer/answer/10787469",
  appContentUrl: "https://support.google.com/googleplay/android-developer/answer/9859455",
  gameQualityUrl: "https://developer.android.com/games/large-screen/tier-3",
  foldableDatesUrl: "https://developer.android.com/blog/posts/elevating-game-quality-foldables-large-screens-google-play",
  developerVerificationUrl: "https://developer.android.com/blog/posts/android-developer-verification-2027",
};
function playChecks(bundle) {
  const {minSdk,targetSdk,native,largeScreenRestrictions=[]}=bundle.play;
  const issues=[];
  const rows=[];
  const validApi=/^\d+$/.test(targetSdk || "");
  const apiBelowMinimum=validApi && Number(targetSdk)<playPolicy.phoneTargetApi;
  const target=validApi ? "API "+targetSdk : "未读取有效值";
  const apiSummary = !validApi ? "目标 API 未读到，需复核"
    : apiBelowMinimum ? "目标 API 低于上架要求" : "目标 API 达标";
  if (apiBelowMinimum) issues.push("Google Play 目标 API");
  rows.push(["目标 API · "+target+" ｜ 手机游戏新上架及更新要求 API "+playPolicy.phoneTargetApi
    +" 起"+(minSdk ? " ｜ 最低支持 API "+minSdk : ""), apiBelowMinimum ? "error" : !validApi ? "review" : null, playPolicy.targetUrl]);

  let needsAlignmentReview = false;
  let alignmentSummary = "包内未发现原生库";
  if (!native.nativeCount) rows.push(["16 KB · 包内未发现原生 .so 库。",null,playPolicy.pageSizeUrl]);
  else {
    const elfFailure=native.unaligned.length>0;
    if (elfFailure) issues.push("原生库 16 KB ELF 对齐");
    const passed=native.checked-native.unaligned.length;
    rows.push(["16 KB ELF · "+(native.checked ? passed+"/"+native.checked+" 个可读 64 位库达到对齐要求"
      : "未读取到可检查的 64 位 ELF 库"),elfFailure ? "error" : !native.checked ? "review" : null,playPolicy.pageSizeUrl]);
    for (const path of native.unaligned) rows.push(["对齐不足 · "+path,"error"]);
    for (const path of native.unreadable) rows.push(["无法核验 ELF · "+path,"review"]);

    const packagingFailure = native.zipAlignment === "4K" && (native.checked || native.unreadable.length);
    if (packagingFailure) issues.push("16 KB 打包对齐");
    const packaging={
      "4K":"配置为 4 KB，请研发核对打包参数",
      "16K":"配置为 16 KB",
      "64K":"配置为 64 KB",
      compressed:"配置为压缩原生库，请核对生成 APK",
    };
    const packagingNeedsReview = !native.zipAlignment || native.zipAlignment === "compressed" || native.zipAlignment === "4K";
    rows.push(["APK 打包对齐 · "+(packaging[native.zipAlignment] || "未读取到显式设置，请核对生成 APK"),
      packagingFailure ? "error" : packagingNeedsReview ? "review" : null,playPolicy.pageSizeUrl]);
    needsAlignmentReview = !native.checked || native.unreadable.length > 0
      || !native.zipAlignment || native.zipAlignment === "compressed";
    alignmentSummary = elfFailure || packagingFailure ? "16 KB 对齐有问题"
      : needsAlignmentReview ? "16 KB 对齐需复核" : "16 KB 包内对齐检查通过";
  }
  const adId=bundle.permissions.some(p=>p.name==="com.google.android.gms.permission.AD_ID");
  const adSignals=bundle.ads.appId || bundle.ads.units.length;
  rows.push([adSignals ? "包含广告 · 包内发现广告配置，请核对 Play Console 申报。"
    : "包含广告 · 按游戏实际投放情况核对 Play Console 申报。",null,playPolicy.appContentUrl]);
  rows.push([adId ? "广告 ID · 清单声明了 AD_ID，请核对实际使用及申报。"
    : "广告 ID · 清单未见 AD_ID 声明，请结合实际功能复核。",null,playPolicy.appContentUrl]);
  rows.push(["数据安全 · 结合实际采集和第三方 SDK 行为核对申报。",null,playPolicy.dataSafetyUrl]);
  rows.push(["包名注册 · 在 Play Console 核对开发者验证和包名注册状态。Android 安装保护自 2027 年 1 月起分批扩展至全球。",
    null,playPolicy.developerVerificationUrl]);
  rows.push(["折叠屏截图 · 2027 年 4 月起，新游戏或更新商店页时需提交至少 3 张折叠屏截图，另需 1 张手机截图。",
    null,playPolicy.foldableDatesUrl]);
  rows.push(["折叠屏适配 · 2027 年 8 月起，新游戏和游戏更新须满足 Tier 3。请在折叠屏上验证展开、旋转、分屏和关卡进度保留。",
    null,playPolicy.foldableDatesUrl]);
  for (const {module, component, orientation, resizable} of largeScreenRestrictions) {
    const flags = [];
    if (orientation) flags.push("screenOrientation=" + orientation);
    if (!resizable) flags.push("resizeableActivity=false");
    rows.push(["清单适配提示 · " + module + " / " + component + " ｜ " + flags.join("、") + " ｜ 请实机复核",
      "review",playPolicy.gameQualityUrl]);
  }
  const needsLargeScreenReview = largeScreenRestrictions.length > 0;
  return {
    rows, issues, needsReview: !validApi || needsAlignmentReview || needsLargeScreenReview,
    summary: apiSummary + "，" + alignmentSummary + "。"
      + (needsLargeScreenReview ? "发现 " + largeScreenRestrictions.length + " 处大屏适配配置需复核。" : "")
      + "Play Console 申报和包名注册待人工核对。",
  };
}
function render() {
  const profile = selected();
  conclusion.replaceChildren();
  report.replaceChildren();
  conclusion.hidden = !bundle && !readError;
  report.hidden = !bundle;
  if (readError) {
    conclusion.textContent = "预检未完成，AAB 读取失败。";
    conclusion.dataset.result = "error";
  }
  if (!bundle) return;

  const issues = [];
  const rows = [];
  let comparisonCount = 0;

  function match(title, actual, expected, required = false) {
    const issue = (!actual && (required || expected)) || (expected && actual !== expected);
    if (issue) issues.push(title);
    if (expected) comparisonCount++;
    const detail = expected ? " ｜ 预期 " + expected + " ｜ " + (issue ? (actual ? "不一致" : "未读取") : "一致") : "";
    rows.push([title + " · " + (actual || "未读取") + detail, issue ? "error" : null]);
  }

  match("包名", bundle.pkg, profile?.pkg, true);
  match("版本名称", bundle.version);
  match("构建号", bundle.code, null, true);
  if (profile?.last) {
    const comparable = /^\d+$/.test(profile.last) && /^\d+$/.test(bundle.code);
    const higher = comparable && BigInt(bundle.code) > BigInt(profile.last);
    if (!higher) issues.push("构建号递增");
    comparisonCount++;
    rows.push(["上次已上传构建号 " + profile.last + " ｜ " + (higher ? "已递增" : comparable ? "未递增" : "无法比较"), higher ? null : "error"]);
  }
  const versions = rows.splice(0);
  const versionIssues = issues.slice();
  const versionChecks = [];
  if (profile?.pkg) versionChecks.push("包名一致");
  if (profile?.last) versionChecks.push("构建号已递增");
  const versionPending = [];
  if (!profile?.pkg) versionPending.push("预期包名");
  if (!profile?.last) versionPending.push("上次已上传构建号");
  const versionSummary = versionIssues.length
    ? "需核对" + versionIssues.join("、") + "。"
    : (versionChecks.length ? versionChecks.join("，") : "已读取包名和构建号")
      + (versionPending.length ? "，待提供" + versionPending.join("和") + "后校对。" : "。");

  const firebaseIssueStart = issues.length;
  match("App ID", bundle.firebase.google_app_id, profile?.google_app_id);
  const firebase = rows.splice(0);
  const firebaseIssue = issues.length > firebaseIssueStart;
  const firebaseSummary = profile?.google_app_id
    ? bundle.firebase.google_app_id
      ? (firebaseIssue ? "包内 Firebase App ID 与预期不一致。" : "包内 Firebase App ID 与预期一致。")
      : "未读取到预期的 Firebase App ID，请核对打包配置。"
    : (bundle.firebase.google_app_id ? "已读取包内 Firebase App ID" : "包内未读取到 Firebase App ID")
      + "，待提供预期值后校对。";

  const adPending = [];
  const placementReview = [];
  const ads = bundle.ads;
  const adIssueStart = issues.length;
  const adComparisonStart = comparisonCount;
  const needsAds = adFields.some(({key}) => Boolean(profile?.[key]));
  const showAds = ads.appId || ads.units.length || ads.source || ads.note || needsAds;
  if (showAds) {
    if (ads.note) {
      issues.push("广告配置");
      rows.push([ads.note, "error"]);
    }
    match("AdMob App ID", ads.appId, profile?.admob_app_id);
    if (ads.appId && !profile?.admob_app_id) adPending.push("AdMob App ID");
    for (const {key, label, type} of adFields.filter(field => field.type)) {
      const codes = new Map();
      for (const placement of ads.units.filter(item => item.type === type)) {
        if (!codes.has(placement.code)) codes.set(placement.code, []);
        codes.get(placement.code).push(placement.id);
      }
      const expected = profile?.[key];
      if (!codes.size && !expected) continue;
      if (codes.size <= 1) {
        match(label, codes.keys().next().value, expected);
        if (!expected) adPending.push(label);
      } else if (expected) {
        comparisonCount++;
        const found = codes.has(expected);
        if (found) placementReview.push(label);
        else issues.push(label);
        rows.push([label + " ｜ 预期 " + expected + " ｜ " + (found ? "已找到，需复核对应关系" : "未找到"), found ? "review" : "error"]);
      } else {
        adPending.push(label);
      }
      for (const [code, placements] of codes) rows.push(["包内配置 " + code + " ｜ " + placements.join("、")]);
    }
    if (!ads.units.length) rows.push(["当前支持的包内配置未读到广告单元 ID。"]);
  }
  const adRows = rows.splice(0);
  const adIssues = issues.slice(adIssueStart);
  const adChecks = [];
  const comparedAds = comparisonCount > adComparisonStart;
  if (comparedAds) {
    adChecks.push(placementReview.length ? "已在包内找到预期 ID" : "已校对的广告 ID 均一致");
  }
  if (adPending.length) adChecks.push(adPending.join("、") + "待提供预期值");
  if (placementReview.length) adChecks.push(placementReview.join("、") + "需复核与触发点的对应关系");
  const adSummary = adIssues.length
    ? "需核对" + adIssues.join("、") + "。"
    : adChecks.length ? adChecks.join("，") + "。" : "当前支持的包内配置未读到广告 ID。";
  const adResult = adIssues.length ? "error" : comparedAds && !adPending.length && !placementReview.length ? "ok" : "review";

  const permissions = new Map(bundle.permissions.map(p => [JSON.stringify([p.module, p.name, p.min, p.max]), p]));
  let attentionCount = 0;
  for (const p of permissions.values()) {
    const focus = attention.test(p.name);
    if (focus) attentionCount++;
    const range = p.min === 23 ? "API 23 起声明" : "普通声明";
    rows.push([[focus ? "重点关注" : "", p.name, p.module, range, p.max ? "上限 API " + p.max : "未声明上限"].filter(Boolean).join(" ｜ "), focus ? "review" : null]);
  }
  if (profile?.notes) rows.push(["权限来源备注 · " + profile.notes]);

  const googlePlay=playChecks(bundle);
  issues.push(...googlePlay.issues);
  const pending = [...adPending];
  if (!profile?.pkg) pending.push("包名");
  if (!profile?.google_app_id) pending.push("Firebase App ID");
  const title = document.createElement("h2");
  title.textContent = issues.length
    ? "包体预检发现问题，需核对" + issues.join("、") + "。"
    : "已检查项未发现异常"
      + (attentionCount ? "，另有 " + attentionCount + " 项权限需人工确认" : "")
      + (googlePlay.needsReview ? "，部分 Google Play 检查需复核" : "")
      + (placementReview.length ? "，部分广告位需复核触发点" : "")
      + (pending.length ? "，" + pending.join("、") + "待提供预期值" : "") + "。";
  conclusion.dataset.result = issues.length ? "error" : (attentionCount || pending.length || placementReview.length || googlePlay.needsReview ? "review" : "ok");
  conclusion.append(title);
  const context = document.createElement("p");
  context.textContent = bundle.file + (profile ? " ｜ " + profile.game : "") + (imported ? " ｜ " + imported.source : "")
    + " ｜ " + comparisonCount + " 项预期值校对";
  conclusion.append(context);

  function group(name, entries, result, summary, note) {
    const section = document.createElement("section");
    section.className = "sheet";
    const heading = document.createElement("h2");
    heading.textContent = name;
    section.append(heading);
    const overview = document.createElement("p");
    overview.className = "section-result";
    overview.dataset.result = result;
    const label = document.createElement("strong");
    label.textContent = {ok: "通过", review: "待核对", error: "发现问题"}[result];
    overview.append(label, " ", summary);
    section.append(overview);
    const attention = document.createDocumentFragment();
    const regular = document.createDocumentFragment();
    for (const [message, status, source] of entries) {
      const item = document.createElement("div");
      item.className = "row";
      if (status) item.dataset.result = status;
      item.textContent = message;
      if (source) {
        const link = document.createElement("a");
        link.href = source;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        const label = document.createElement("u");
        label.textContent = "官方说明";
        link.append(label);
        item.append(" ｜ ", link);
      }
      (status ? attention : regular).append(item);
    }
    const hasAttention = attention.childElementCount > 0;
    if (hasAttention) {
      const visible = document.createElement("div");
      visible.className = "report-attention";
      visible.append(attention);
      section.append(visible);
    }
    const detailCount = regular.childElementCount;
    if (detailCount || note) {
      const details = document.createElement("details");
      details.className = "report-details";
      const toggle = document.createElement("summary");
      toggle.textContent = detailCount
        ? "查看" + (hasAttention ? "其余 " : " ") + detailCount + " 项明细"
        : "查看检查说明";
      details.append(toggle);
      if (note) {
        const description = document.createElement("p");
        description.className = "report-note";
        description.textContent = note;
        details.append(description);
      }
      details.append(regular);
      section.append(details);
    }
    report.append(section);
  }
  group("Google Play 上架预检", googlePlay.rows, googlePlay.issues.length ? "error" : "review", googlePlay.summary,
    "规则核验于 " + playPolicy.checkedOn + "，合规资料 v" + playPolicy.referenceVersion
    + "。适用于普通 Android 手机游戏。有原生库的游戏请在 16 KB 设备上验证运行。");
  group("包名与版本", versions, versionIssues.length ? "error" : versionPending.length ? "review" : "ok", versionSummary);
  group("Firebase 默认配置", firebase, firebaseIssue ? "error" : profile?.google_app_id ? "ok" : "review", firebaseSummary);
  group("广告配置", adRows, adResult, adSummary, ads.source
    ? "游戏内触发点来源于 " + ads.source + "。AdMob App ID 来源于主模块清单。"
    : showAds ? "AdMob App ID 来源于主模块清单。" : "");
  const permissionSummary = attentionCount
    ? "有 " + attentionCount + " 项重点关注权限，请核对游戏和 SDK 是否需要。"
    : permissions.size ? "未发现重点关注权限。" : "各模块均未声明权限。";
  group("清单权限 · " + permissions.size + " 项声明", rows, attentionCount ? "review" : "ok", permissionSummary,
    "重点关注由工具的固定名单标记，覆盖电话状态、媒体与存储、定位、相机、麦克风、联系人、短信读取和通知。");
}
