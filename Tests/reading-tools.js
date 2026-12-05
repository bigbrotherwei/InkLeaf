const body = editor.vditor.wysiwyg.element;
const pause = ms => new Promise(done => setTimeout(done, ms));
const check = (condition, message) => { if (!condition) throw Error(message); };
async function waitFor(checkValue) {
  for (let i = 0; i < 100; i++) { const value = checkValue(); if (value) return value; await pause(30); }
}
const md = ["# 设计", "章内摘要", "## 子节", "子节正文", "~~~cpp\nint a = 123;\nreturn a;\n~~~",
  "# 图示", "~~~mermaid\nflowchart LR\nA[输入] -->|数据| B[输出]\n~~~", "图后正文"].join("\n\n");
window.ink.load(md);
const at = label => [...document.querySelectorAll(".reading-fold:not([hidden])")].find(b => b.getAttribute("aria-label") === label);
async function press(label) {
  const button = await waitFor(() => at(label));
  check(button, "找不到折叠控件 " + label);
  button.click(); await pause(45);
}
const h1 = body.querySelector("h1"), h2 = body.querySelector("h2"), code = body.querySelector('[data-type="code-block"]');
await press("折叠章节 · 子节");
check(!code.getClientRects().length && body.querySelectorAll("h1")[1].getClientRects().length, "子节不应折叠同级或上级章节");
await press("折叠章节 · 设计");
check(!h2.getClientRects().length && h1.getClientRects().length, "折叠章节时应保留标题");
await press("展开章节 · 设计");
check(h2.getClientRects().length && !code.getClientRects().length, "重开父章节应保留子节折叠");
window.ink.folds.reveal(code.querySelector("code").firstChild);
check(code.getClientRects().length && !window.ink.folds.hasFolds(), "检索定位应展开祖先折叠");
code.scrollIntoView({block:"center"}); await pause(80);
await press("折叠代码块");
check(code.getBoundingClientRect().height <= 40 && !code.querySelector(".vditor-wysiwyg__preview > code").getClientRects().length,
  "折叠代码后应保留单行工具栏");
check((await window.ink.flush()) === md, "折叠操作改变了 Markdown");
await press("展开代码块");
check(code.getBoundingClientRect().height > 40 && code.querySelector(".vditor-wysiwyg__preview > code").getClientRects().length, "无法重开代码");
const svg = await waitFor(() => body.querySelector(".language-mermaid > svg"));
check(svg, "无法渲染 Mermaid 流程图");
svg.closest('[data-type="code-block"]').scrollIntoView({block:"center"});
await press("折叠流程图");
check(!svg.getClientRects().length, "折叠流程图后预览仍然可见");
await press("展开流程图");
svg.scrollIntoView({block:"center"}); await pause(80);
const start = body.scrollTop;
svg.dispatchEvent(new MouseEvent("click", {bubbles:true, cancelable:true}));
const viewer = document.getElementById("diagram-viewer"), surface = viewer.querySelector(".diagram-surface");
check(viewer.open && surface.shadowRoot.querySelector("svg .edgePaths") && !svg.closest("pre").previousElementSibling.getClientRects().length,
  "点图应打开独立大图");
const kind = viewer.querySelector(".diagram-view-tools strong");
const edit = viewer.querySelector('[data-view="edit"]').getBoundingClientRect(), label = kind.getBoundingClientRect();
check(kind.textContent === "Mermaid" && edit.left >= label.right - 1 && edit.left - label.right <= 12 &&
  Math.abs(label.top + label.height / 2 - edit.top - edit.height / 2) < 2, "放大图中的编辑按钮应紧邻左侧图表类型");
const scale = () => parseFloat(viewer.querySelector("output").value);
let base = scale();
viewer.querySelector('[data-view="in"]').click();
check(scale() > base, "放大按钮没有放大图表");
const matrix = () => new DOMMatrix(getComputedStyle(surface).transform);
const offset = matrix().e;
viewer.querySelector(".diagram-viewport").dispatchEvent(new WheelEvent("wheel", {deltaX:15, bubbles:true, cancelable:true}));
check(Math.abs(matrix().e - offset + 15) < .1, "触控板平移无效");
viewer.querySelector('[data-view="fit"]').click();
check(scale() === base, "适应窗口没有恢复图表比例");
viewer.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape",bubbles:true,cancelable:true}));
await pause(100);
check(!viewer.open && Math.abs(body.scrollTop - start) <= 1 && await window.ink.flush() === md, "关闭图表后阅读位置或原文改变");
svg.dispatchEvent(new MouseEvent("click", {bubbles:true, cancelable:true}));
viewer.querySelector('[data-view="edit"]').click();
await pause(70);
check(!viewer.open && svg.closest('[data-type="code-block"]')?.querySelector("pre.vditor-wysiwyg__pre").getClientRects().length,
  "从大图返回 Mermaid 源码编辑失败");
return true;
