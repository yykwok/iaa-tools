export function appendReportGroup(report, name, entries, result, summary, note) {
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
