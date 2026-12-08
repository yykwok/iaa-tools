import { bindFilePicker } from "../aab/file-picker.js";
import { appendReportGroup } from "../preflight/report.js?v=1";
import { inspectIPA } from "./package.js?v=2";
import { checkIPA } from "./rules.js?v=3";
import { setupIPASheet } from "./sheet.js?v=1";

const picker = document.querySelector("#current");
const fileStatus = document.querySelector("#current-state");
const expected = document.querySelector("#expected");
const deviceTargets = document.querySelector("#device-targets");
const conclusion = document.querySelector("#conclusion");
const placeholder = document.querySelector(".results-empty");
const report = document.querySelector("#report");
let active, current, imported;

function showConclusion(text, context, result) {
  const title = document.createElement("h2");
  title.textContent = text;
  const details = document.createElement("p");
  details.textContent = context;
  conclusion.replaceChildren(title, details);
  conclusion.dataset.result = result;
  conclusion.hidden = false;
}

function render() {
  if (!current) return;
  const values = Object.fromEntries([...new FormData(expected)].map(([key, value]) => [key, value.trim()]));
  if (imported) Object.assign(values, imported.values, { placements: imported.placements });
  values.devices = [...deviceTargets.querySelectorAll("input:checked")].map(input => Number(input.value));
  const checks = checkIPA(current.data, values);
  const errors = checks.reduce((total, check) => total + check.errors, 0);
  const reviews = checks.reduce((total, check) => total + check.reviews, 0);
  const title = errors ? "包内检查发现 " + errors + " 项问题" : "已检查的包内项目未发现明确异常";
  const next = reviews ? "另有 " + reviews + " 项包内提示需核对，请继续完成人工送审清单。" : "请继续完成人工送审清单。";
  const version = current.data.info.CFBundleShortVersionString;
  const context = [current.name, typeof version === "string" && version && "版本 " + version, imported?.name].filter(Boolean).join(" ｜ ");
  showConclusion(title + "。" + next, context, errors ? "error" : "review");
  const expanded = new Set([...report.children].filter(section => section.querySelector(".report-details")?.open)
    .map(section => section.querySelector("h2").textContent));
  report.replaceChildren();
  checks.forEach(({ title, rows, result, summary, note }) => {
    appendReportGroup(report, title, rows, result, summary, note);
    const details = report.lastElementChild.querySelector(".report-details");
    if (details && expanded.has(title)) details.open = true;
  });
  report.hidden = false;
}

expected.addEventListener("change", render);
expected.addEventListener("submit", event => { event.preventDefault(); render(); });
deviceTargets.addEventListener("change", render);
setupIPASheet(selection => { imported = selection; render(); });

bindFilePicker(picker, async file => {
  active?.abort();
  const controller = new AbortController();
  active = controller;
  current = null;
  conclusion.hidden = true;
  report.hidden = true;
  report.replaceChildren();
  placeholder.textContent = "正在读取 IPA，读取完成后显示结果。";
  fileStatus.textContent = "正在读取 " + file.name;
  try {
    if (!/\.ipa$/i.test(file.name)) throw Error("请选择扩展名为 .ipa 的 iOS 安装包。");
    const data = await inspectIPA(file, controller.signal);
    if (controller.signal.aborted) return;
    current = { name: file.name, data };
    fileStatus.textContent = file.name + " · 已读取";
    render();
  } catch (failure) {
    if (controller.signal.aborted) return;
    current = null;
    fileStatus.textContent = file.name + " · 读取失败";
    showConclusion("IPA 预检未完成。", failure.message, "error");
  }
});
