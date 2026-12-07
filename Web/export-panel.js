"use strict";

function installExportPanel(editor) {
  const button = editor.vditor.toolbar.elements["ink-export"].querySelector("button");
  const panel = document.getElementById("export-panel");
  const form = panel.querySelector("form");
  const name = form.querySelector("#export-name");
  const images = form.querySelector("#export-images");
  const extension = {markdown:"md", html:"html", pdf:"pdf"};
  const suffix = /\.(?:md|markdown|mdown|mkd|mkdn|mdwn|html?|pdf)$/i;
  const selection = () => form.elements.format.value;
  button.insertAdjacentText("beforeend", "导出");
  button.setAttribute("aria-controls", panel.id);
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");
  for (const card of form.querySelectorAll(".export-formats label")) {
    card.querySelector("span").insertAdjacentHTML("afterbegin", inkIcon("file"));
  }

  let customName = false;
  let embedLocal = true;
  let includeInPDF = true;
  function defaultName() {
    const stem = (document.getElementById("document-name").textContent || "未命名").replace(suffix, "");
    return stem + (selection() === "markdown" && window.ink.hasFile ? "-副本" : "") + "." + extension[selection()];
  }
  function updateHint() {
    const pdf = selection() === "pdf";
    form.querySelector("#export-image-label").textContent = pdf ? "包含正文插图" : "嵌入本地图片";
    form.querySelector("#export-hint").textContent = pdf
      ? (images.checked ? "正文插图会随页面一起打印到 PDF。" : "省略正文插图，保留图片说明。")
      : (images.checked ? "只发这份 ." + extension[selection()] + "，也能离线看本地图片。"
        : selection() === "markdown" ? "保留图片路径。建议存到原文档旁，方便继续在轻页看图。" : "保留图片路径，分享时需附上图片文件。");
  }
  function position() {
    if (!panel.open) return;
    const anchor = button.getBoundingClientRect();
    const x = Math.max(6, Math.min(innerWidth - panel.offsetWidth - 8, anchor.right - panel.offsetWidth));
    panel.style.left = x + "px";
    panel.style.top = Math.min(anchor.bottom + 8, Math.max(6, innerHeight - panel.offsetHeight - 6)) + "px";
  }
  function close() {
    if (panel.open) panel.close();
    button.setAttribute("aria-expanded", "false");
  }
  function open(format) {
    if (panel.open && !format) { close(); return; }
    form.elements.format.value = Object.hasOwn(extension, format) ? format : "markdown";
    customName = false;
    name.value = defaultName();
    embedLocal = includeInPDF = images.checked = true;
    name.setCustomValidity("");
    updateHint();
    if (!panel.open) panel.showModal();
    button.setAttribute("aria-expanded", "true");
    position();
    form.querySelector("input:checked").focus({preventScroll:true});
  }
  form.onchange = event => {
    if (event.target === images) {
      if (selection() === "pdf") includeInPDF = images.checked;
      else embedLocal = images.checked;
    }
    if (event.target.name === "format") {
      images.checked = selection() === "pdf" ? includeInPDF : embedLocal;
      name.value = customName ? name.value.trim().replace(suffix, "") + "." + extension[selection()] : defaultName();
      name.setCustomValidity("");
    }
    updateHint();
  };
  name.oninput = () => { customName = true; name.setCustomValidity(""); };
  form.onsubmit = event => {
    event.preventDefault();
    const value = name.value.trim(), ext = "." + extension[selection()];
    if (!value || /[\\/\u0000-\u001f]/.test(value) || !value.replace(suffix, "").trim() || /^\.+$/.test(value)) {
      name.setCustomValidity("请输入文件名，保存位置可在下一步选择。");
      name.reportValidity();
      return;
    }
    const filename = value.toLowerCase().endsWith(ext) ? value : value.replace(suffix, "") + ext;
    close();
    post("exportDocument", {format:selection(), name:filename, images:images.checked});
  };
  form.querySelector("[data-export-cancel]").onclick = close;
  panel.onclose = () => button.setAttribute("aria-expanded", "false");
  panel.addEventListener("click", event => {
    const r = panel.getBoundingClientRect();
    if (event.target === panel && (event.clientX < r.left || event.clientX >= r.right || event.clientY < r.top || event.clientY >= r.bottom)) close();
  });
  window.addEventListener("resize", position);
  return {open, close};
}
