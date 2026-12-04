"use strict";

const byId = id => document.getElementById(id);

async function showAvailableRelease() {
  if (!["http:", "https:"].includes(location.protocol)) return;
  const ns = "http://www.andymatuschak.org/xml-namespaces/sparkle";
  try {
    const response = await fetch(new URL("appcast.xml", document.baseURI), {credentials:"omit", cache:"no-cache"});
    if (!response.ok) return;
    const feed = new DOMParser().parseFromString(await response.text(), "application/xml");
    if (feed.querySelector("parsererror") || feed.documentElement.localName !== "rss") return;
    let newest;
    for (const item of feed.querySelectorAll("channel > item")) {
      const file = item.querySelector("enclosure");
      if (!file) continue;
      const value = key => (item.getElementsByTagNameNS(ns, key)[0]?.textContent || file.getAttributeNS(ns, key) || "").trim();
      const version = value("shortVersionString"), build = value("version");
      if (!/^[0-9]+(?:\.[0-9]+)*$/.test(version) || !/^\d+$/.test(build)) continue;
      const signature = file.getAttributeNS(ns, "edSignature") || "";
      if (!/^[A-Za-z0-9+/]{86}==$/.test(signature) || !(Number(file.getAttribute("length")) > 0)) continue;
      const url = "https://github.com/bigbrotherwei/InkLeaf/releases/download/v" + version + "-" + build + "/InkLeaf-" + version + "-" + build + ".zip";
      if (file.getAttribute("url") !== url || (newest && Number(build) <= newest.build)) continue;
      newest = {url, version, build:Number(build)};
    }
    if (newest) {
      const link = byId("main-action");
      link.href = newest.url;
      link.firstElementChild.textContent = "下载 Mac 版 · ZIP";
      link.lastElementChild.textContent = "↓";
      byId("release-note").textContent = "正式版 " + newest.version + " · 构建 " + newest.build;
    }
  } catch {
    // Keep the published DMG link when the feed is unavailable.
  }
}

function installTableDemo() {
  const table = byId("demo-table"), frame = table.parentElement;
  const rows = Array.from(table.rows), columns = rows[0].cells.length;
  const outline = frame.querySelector(".selection-outline");
  let anchor = rows[1].cells[1], end = rows[2].cells[2], press;
  const at = (r,c) => rows[Math.max(0, Math.min(rows.length-1, r))].cells[Math.max(0, Math.min(columns-1, c))];
  function draw() {
    const r1 = Math.min(anchor.parentElement.rowIndex,end.parentElement.rowIndex), r2 = Math.max(anchor.parentElement.rowIndex,end.parentElement.rowIndex);
    const c1 = Math.min(anchor.cellIndex,end.cellIndex), c2 = Math.max(anchor.cellIndex,end.cellIndex);
    for (const row of rows) for (const cell of row.cells) {
      const selected = row.rowIndex >= r1 && row.rowIndex <= r2 && cell.cellIndex >= c1 && cell.cellIndex <= c2;
      cell.classList.toggle("selected",selected);
      cell.setAttribute("aria-selected",String(selected));
      cell.tabIndex = cell === end ? 0 : -1;
    }
    const first = at(r1,c1).getBoundingClientRect(), last = at(r2,c2).getBoundingClientRect(), box = frame.getBoundingClientRect();
    Object.assign(outline.style, {left:first.left-box.left-frame.clientLeft+"px", top:first.top-box.top-frame.clientTop+"px",
      width:last.right-first.left+"px",height:last.bottom-first.top+"px"});
  }
  function announce() {
    byId("table-status").textContent = "已选中 " + (1+Math.abs(end.parentElement.rowIndex-anchor.parentElement.rowIndex)) + " 行、" + (1+Math.abs(end.cellIndex-anchor.cellIndex)) + " 列。";
  }
  table.addEventListener("pointerdown", e => {
    const cell = e.target.closest("td,th");
    if (!cell || e.button !== 0 || !e.isPrimary) return;
    press = e.pointerId;
    if (!e.shiftKey) anchor = cell;
    end = cell;
    cell.focus({preventScroll:true});
    table.setPointerCapture(e.pointerId);
    draw();
  });
  table.addEventListener("pointermove", e => {
    if (press !== e.pointerId) return;
    const cell = document.elementFromPoint(e.clientX,e.clientY)?.closest("td,th");
    if (table.contains(cell) && cell !== end) { end = cell; draw(); }
  });
  function finish(e) {
    if (e.pointerId !== press) return;
    press = undefined;
    announce();
  }
  table.addEventListener("pointerup",finish);
  table.addEventListener("pointercancel",finish);
  table.addEventListener("keydown", e => {
    const delta = {ArrowRight:[0,1],ArrowLeft:[0,-1],ArrowDown:[1,0],ArrowUp:[-1,0]}[e.key];
    if (!delta) return;
    e.preventDefault();
    end = at(end.parentElement.rowIndex+delta[0],end.cellIndex+delta[1]);
    if (!e.shiftKey) anchor = end;
    draw(); end.focus({preventScroll:true}); announce();
  });
  new ResizeObserver(draw).observe(frame);
  draw();
}

function installFlowDemo() {
  const type = byId("flow-type"), editor = byId("flow-code"), input = byId("flow-source"), toggle = byId("edit-flow");
  const nodes = [...document.querySelectorAll(".flow-path li")];
  let labels = nodes.map(node => node.textContent);
  const drafts = new Map();
  const initial = () => type.value === "mermaid"
    ? "flowchart LR\n  A[" + labels[0] + "] --> B[" + labels[1] + "] --> C[" + labels[2] + "]"
    : ["a=>start: " + labels[0],"b=>operation: " + labels[1],"c=>end: " + labels[2],"a->b->c"].join("\n");
  function render() {
    const code = input.value;
    drafts.set(type.value,code);
    const match = type.value === "mermaid"
      ? /^(?:flowchart|graph)\s+LR\s+\w+\[([^\]\n]+)\]\s*-->\s*\w+\[([^\]\n]+)\]\s*-->\s*\w+\[([^\]\n]+)\]\s*;?$/.exec(code.trim())
      : /^(\w+)=>start:\s*([^\n]+)\n(\w+)=>operation:\s*([^\n]+)\n(\w+)=>end:\s*([^\n]+)\n\1\s*->\s*\3\s*->\s*\5$/.exec(code.trim());
    if (!match) {
      byId("flow-error").textContent = "请保留三个相连的步骤。当前显示上一次有效预览。";
      input.setAttribute("aria-invalid","true"); return;
    }
    labels = (type.value === "mermaid" ? match.slice(1,4) : [match[2],match[4],match[6]]).map(label=>label.trim());
    nodes.forEach((node,i)=>{node.textContent=labels[i];});
    byId("flow-error").textContent = ""; input.removeAttribute("aria-invalid");
  }
  input.value = initial();
  type.addEventListener("change", () => {input.value = drafts.get(type.value) ?? initial(); render();});
  toggle.addEventListener("click", () => {
    editor.hidden = !editor.hidden; toggle.setAttribute("aria-expanded",String(!editor.hidden));
    toggle.textContent = editor.hidden ? "编辑代码" : "收起代码";
    if (!editor.hidden) input.focus({preventScroll:true});
  });
  input.addEventListener("input",render);
  input.addEventListener("keydown", e => {if (e.key === "Escape") { toggle.click(); toggle.focus(); }});
}

function installViewer() {
  const dialog = byId("viewer"), picture = byId("full-image");
  if (typeof dialog.showModal !== "function") return;
  const captions = {editor:"正文与大纲", table:"表格选区与格式面板", diagram:"流程图源码与实时预览"};
  const buttons = [...dialog.querySelectorAll("[data-image]")];
  function show(name) {
    picture.src = "assets/"+name+".webp";
    picture.alt = "轻页实际窗口，" + captions[name];
    byId("viewer-title").textContent = captions[name];
    buttons.forEach(button => button.setAttribute("aria-pressed",String(button.dataset.image === name)));
  }
  for (const link of document.querySelectorAll("[data-screenshot]")) {
    link.addEventListener("click", e => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      show(link.dataset.screenshot);
      dialog.showModal();
    });
  }
  buttons.forEach(button => button.addEventListener("click",()=>show(button.dataset.image)));
  byId("close-viewer").addEventListener("click",()=>dialog.close());
  dialog.addEventListener("click",e => {if (e.target===dialog) {const r=dialog.getBoundingClientRect();if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) dialog.close();}});
}
installTableDemo();
installFlowDemo();
installViewer();
showAvailableRelease();
