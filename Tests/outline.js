const body = document.querySelector(".vditor-wysiwyg [contenteditable=true]");
const panel = document.querySelector(".vditor-outline");
const toggle = document.querySelector('.vditor-toolbar button[data-type="outline"]');
const visible = () => !!panel.getClientRects().length;
const tick = () => new Promise(resolve => setTimeout(resolve, 80));
const check = (value, message) => { if (!value) throw new Error(message); };
const entriesInOutline = () => panel.querySelectorAll('[role="link"][data-target-id]').length;
const contents = panel.querySelector(".vditor-outline__content");
const nativeHeader = window.inkNativeTabHeader === true;
const toolbarTitle = document.querySelector(".vditor-toolbar > .vditor-outline__title");
const changeOutline = () => nativeHeader ? window.ink.toggleOutline() : toggle.click();
window.ink.load("");
await tick();
check(visible() && contents.textContent.trim() === "" && entriesInOutline() === 0 &&
  toggle.getAttribute("aria-expanded") === "true" && !toggle.disabled &&
  (nativeHeader ? toolbarTitle?.getClientRects().length && !toggle.getClientRects().length :
    document.querySelector(".outline-brand img")?.getClientRects().length),
  "新建空文档时应显示大纲，并使用所在窗口的大纲入口");
if (nativeHeader) {
  const heading = document.createRange();
  heading.selectNodeContents(toolbarTitle);
  const caption = heading.getBoundingClientRect(), style = document.getElementById("paragraph-style").getBoundingClientRect();
  check(Math.abs(caption.top + caption.height / 2 - style.top - style.height / 2) < 2 &&
    Math.abs(toolbarTitle.getBoundingClientRect().right - panel.getBoundingClientRect().right) < 1,
    "大纲标题应与段落样式控件处于同一行，标题与目录的右侧边缘应对齐");
}
changeOutline();
await tick();
check(!visible() && (nativeHeader ? !toolbarTitle.getClientRects().length : toggle.getClientRects().length) &&
  !toggle.disabled, "收起空大纲后应能重新打开");
changeOutline();
await tick();
check(visible() && (await window.ink.flush()) === "", "展开空大纲后修改了空白文档");
window.ink.load("# 独立段落\n\n唯一段落");
await tick();
check(visible() && entriesInOutline() === 1, "首个标题应直接出现在已经展开的大纲中");
window.ink.load("仅有正文");
await tick();
check(visible() && entriesInOutline() === 0 && contents.textContent.trim() === "", "最后一个标题消失后应保留空的大纲栏");

const text = "iiiiWWWW中中，一行正文。\n\n".repeat(25);
const markdown = "# **总览**\n\n" + text + "## 第二节\n\n" + text + "## 第三节\n\n" + text;
window.ink.load(markdown);
await tick();
check(visible(), "打开多章节文档后大纲应保持展开");
await tick();
const footer = document.querySelector("footer");
const surface = getComputedStyle(panel).backgroundColor;
const channels = surface.match(/\d+/g).slice(0, 3).map(Number);
check(surface === getComputedStyle(footer).backgroundColor && Math.min(...channels) >= 240 &&
  Math.max(...channels) - Math.min(...channels) <= 2, "大纲与底栏应共用近白色的中性背景");
const state = document.getElementById("document-state");
const stateLabel = document.getElementById("status");
const wasState = state.dataset.state;
state.dataset.state = "saved";
const savedX = stateLabel.getBoundingClientRect().left;
state.dataset.state = "pending";
check(Math.abs(stateLabel.getBoundingClientRect().left - savedX) < 1, "保存状态变化导致底栏文字左右跳动");
if (wasState === undefined) delete state.dataset.state;
else state.dataset.state = wasState;
for (const button of document.querySelectorAll(".vditor-toolbar__item > button[data-type], #view-zoom button")) {
  const glyph = button.querySelector("svg");
  if (!glyph) continue;
  const frame = button.getBoundingClientRect(), icon = glyph.getBoundingClientRect();
  check(Math.abs((frame.top + frame.bottom - icon.top - icon.bottom) / 2) < 1, "按钮图标垂直偏移 " + button.outerHTML.slice(0, 100));
}
const entries = panel.querySelectorAll('[role="link"][data-target-id]');
check(entries.length === 3 && entries[1].tabIndex === 0, "目录条目未支持键盘访问");
function regularOutline() {
  return [...entries].every(link => [link, ...link.querySelectorAll("b,strong")]
    .every(label => getComputedStyle(label).fontWeight === "400"));
}
check(regularOutline(), "大纲的各级标题和当前章节应使用常规字重");
await document.fonts.ready;
const sample = body.querySelector("p").firstChild;
function averageAdvance(start, end) {
  const r = document.createRange();
  r.setStart(sample, start); r.setEnd(sample, end);
  return r.getBoundingClientRect().width / (end - start);
}
const latin = averageAdvance(0, 4);
check(latin > 0 && Math.abs(averageAdvance(4, 8) - latin) < 0.6 && Math.abs(averageAdvance(8, 10) - latin * 2) < 1.5,
  "正文的英文字母应等宽，两个字母约占一个汉字的宽度");
for (const [key, expected] of [["ArrowLeft", "false"], ["ArrowRight", "true"]]) {
  entries[0].dispatchEvent(new KeyboardEvent("keydown", {key, bubbles:true}));
  await tick();
  check(entries[0].getAttribute("aria-expanded") === expected, "键盘不能折叠和展开子章节");
}
entries[1].focus();
entries[1].dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true}));
await tick();
check(body.scrollTop > 100 && entries[1].getAttribute("aria-current") === "location", "键盘没有跳到指定章节");
check(regularOutline(), "切换章节后大纲字重发生变化");
const scrolled = new Promise(resolve => body.addEventListener("scroll", resolve, {once:true}));
body.scrollTop = 0;
await Promise.race([scrolled, new Promise(resolve => setTimeout(resolve, 500))]);
check(entries[0].getAttribute("aria-current") === "location", "滚动后未更新当前章节");
for (const method of ["pointerdown", "mousedown", "keyboard"]) {
  body.focus({preventScroll:true});
  window.ink.selectDocumentContents();
  check(!getSelection().isCollapsed, "未选中全文");
  body.scrollTop = 70;
  const link = entries[2];
  if (method === "keyboard") link.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true}));
  else {
    link.dispatchEvent(new MouseEvent(method, {button:0,bubbles:true,cancelable:true}));
    check(getSelection().isCollapsed, "大纲按下阶段没有解除全选 " + method);
    // A quick native press immediately after Copy may not emit click.
    if (method === "mousedown") link.click();
  }
  await tick();
  check(getSelection().isCollapsed && !body.parentElement.classList.contains("ink-document-selected") &&
    link.getAttribute("aria-current")==="location" &&
    Math.abs(document.getElementById(link.dataset.targetId).getBoundingClientRect().top - body.getBoundingClientRect().top) < 28,
    "全选后大纲没有在首次操作时定位 " + method);
}
body.scrollTop = 0;
await tick();
const divider = document.querySelector('[role="separator"][aria-controls="document-outline"]');
check(divider && divider.tabIndex === 0 && divider.getAttribute("aria-orientation") === "vertical", "大纲缺少可用键盘调整的分隔线");
const railWidth = () => panel.getBoundingClientRect().width;
const pageWidth = () => body.getBoundingClientRect().width;
const originalWidth = railWidth(), originalPage = pageWidth();
divider.focus();
const press = key => divider.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles:true}));
press("ArrowRight");
const wider = railWidth();
check(wider > originalWidth && Math.abs((originalPage - pageWidth()) - (wider - originalWidth)) < 2,
  "调宽大纲后正文未同步缩窄");
press("Home");
check(Math.abs(railWidth() - Number(divider.getAttribute("aria-valuemin"))) <= 1, "未能调整至大纲最小宽度");
press("End");
check(Math.abs(railWidth() - Number(divider.getAttribute("aria-valuemax"))) <= 1 && pageWidth() > railWidth(),
  "最宽大纲未为正文保留足够空间");
press("ArrowLeft");
const chosenWidth = railWidth();
check(Number(divider.getAttribute("aria-valuenow")) === Math.round(chosenWidth), "分隔线没有报告实际宽度");
changeOutline();
check(!divider.getClientRects().length, "收起大纲后分隔线仍挡住正文");
changeOutline();
check(Math.abs(railWidth() - chosenWidth) <= 1, "重新打开大纲后丢失用户选定的宽度");
check((await window.ink.flush()) === markdown, "浏览目录时修改了文档");
changeOutline();
window.dispatchEvent(new Event("resize"));
await tick();
check(!visible() && toggle.getAttribute("aria-expanded") === "false", "调整窗口后丢失了手动收起目录的选择");
return true;
