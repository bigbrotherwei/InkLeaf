const assert = (value, message) => { if (!value) throw new Error(message); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, message) {
  for (let i = 0; i < 90; i++) {
    if (predicate()) return;
    await wait(35);
  }
  throw new Error(message);
}
const rich = editor.vditor.wysiwyg.element;
const fixture = "保留前文\n\n```swift\nint count = 7;\n\n\treturn count; // &amp;\n```\n\n保留后文\n";
const blocks = () => rich.querySelectorAll('[data-type="code-block"]');
const source = () => blocks()[0].querySelector(":scope > pre:first-child > code");
const preview = () => blocks()[0].querySelector(":scope > pre.vditor-wysiwyg__preview");
const toggle = () => blocks()[0].querySelector(".code-language-toggle");
const panel = document.querySelector(".code-language-picker");
const input = panel.querySelector("input"), list = panel.querySelector('[role="listbox"]');
const key = name => input.dispatchEvent(new KeyboardEvent("keydown", {key: name, bubbles: true, cancelable: true}));
function open() {
  toggle().scrollIntoView({block: "nearest"});
  toggle().click();
  assert(!panel.hidden && (!document.hasFocus() || document.activeElement === input), "点击代码头没有展开搜索框");
}
function search(text) {
  input.value = text;
  input.dispatchEvent(new Event("input", {bubbles: true}));
}
function pick(text) { open(); search(text); key("Enter"); }
window.ink.load(fixture);
await until(() => toggle(), "已有代码块缺少语言按钮");
const original = source().textContent;
const header = preview().querySelector(".vditor-copy");
const headerBox = header.getBoundingClientRect(), inset = parseFloat(getComputedStyle(header).paddingInlineStart);
const langBox = toggle().getBoundingClientRect(), copyBox = header.querySelector(".code-copy").getBoundingClientRect();
assert(header.firstElementChild === toggle() && !header.querySelector(".code-kind") &&
  Math.abs(langBox.left - headerBox.left - inset) < 2 && langBox.right <= copyBox.left, "代码语言未占据块头左侧或与复制按钮重叠");
open();
assert(list.children[0].textContent === "C" && list.children[1].textContent === "C++" && list.scrollTop === 0,
  "常用 C++、C 未出现在顶部");
assert(list.querySelector('[aria-selected=true]')?.textContent === "Swift", "旧代码块当前语言错误");
const optionRect = () => document.getElementById(input.getAttribute("aria-activedescendant")).getBoundingClientRect();
const firstRect = optionRect();
key("ArrowRight");
assert(optionRect().left > firstRect.left && Math.abs(optionRect().top - firstRect.top) < 1,
  "语言菜单按右键未移动到同一行的右列");
key("ArrowLeft");
assert(input.getAttribute("aria-activedescendant") === list.firstElementChild.id, "语言菜单按左键未回到左列");
key("ArrowDown");
assert(document.getElementById(input.getAttribute("aria-activedescendant")).textContent === "Python", "下方向键没有移动到下一行同列");
key("ArrowUp");
panel.querySelector(".code-language-caption button").click();
assert(Array.from(list.children).some(item => item.textContent === "JavaScript") && !list.textContent.includes("Mermaid"), "代码语言列表混入图表类型");
key("Enter");
assert(toggle().dataset.label === "C" && panel.hidden, "方向键选择 C 失败");
await until(() => preview().querySelector("code.hljs span"), "改语言后没有语法高亮");
assert(source().textContent === original && (await window.ink.flush()) === fixture.replace("```swift", "```c"),
  "改语言破坏代码或周围正文");
pick("cxx");
assert(toggle().dataset.label === "C++", "cxx 没有匹配 C++");
const cpp = await window.ink.flush();
assert(cpp === fixture.replace("```swift", "```cpp"), "保存后 C++ 代码围栏不正确");
window.ink.history("undo");
assert(toggle().dataset.label === "C", "撤销语言选择失败");
window.ink.history("undo");
assert(toggle().dataset.label === "Swift", "连续撤销停在相同语言");
window.ink.history("redo"); window.ink.history("redo");
assert((await window.ink.flush()) === cpp && toggle().dataset.label === "C++", "连续重做语言失败");
window.ink.load(cpp);
open(); search("garbage language"); key("Escape");
assert(panel.hidden && toggle().dataset.label === "C++", "Esc 取消影响了已保存的语言");
pick("my-dsl");
assert(toggle().dataset.label === "my-dsl" && (await window.ink.flush()).includes("```my-dsl\n"), "自定义语言未保存");
pick("text");
assert(toggle().dataset.label === "纯文本" && (await window.ink.flush()) === fixture.replace("```swift", "```"),
  "切回纯文本失败");
// In editing view, Escape should return to the same offset in the same block.
preview().querySelector("code").dispatchEvent(new MouseEvent("click", {bubbles: true}));
const textNode = source().firstChild;
getSelection().collapse(textNode, 2);
source().dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", altKey: true, bubbles: true, cancelable: true}));
assert(!panel.hidden, "编辑中 Option+Return 没有打开语言菜单");
key("Escape");
assert(panel.hidden && getSelection().anchorNode === textNode && getSelection().anchorOffset === 2,
  "取消语言选择后代码光标没有返回原位");
// On a long document the popup belongs to the visible scrollport, even when
// the block is far from either end of the editable body.
const padding = Array.from({length: 32}, (_, i) => "段落 " + i).join("\n\n");
window.ink.load(padding + "\n\n" + fixture + "\n" + padding);
await until(() => toggle() && rich.querySelectorAll("p").length >= 64, "长文档的代码栏未出现");
const scroller = rich;
toggle().scrollIntoView({block: "center"});
const viewport = scroller.getBoundingClientRect();
scroller.scrollTop += toggle().getBoundingClientRect().bottom - viewport.bottom + 18;
const before = scroller.scrollTop;
toggle().click();
let bounds = panel.getBoundingClientRect();
assert(!panel.hidden && bounds.bottom <= toggle().getBoundingClientRect().top &&
  bounds.top >= viewport.top && Math.abs(scroller.scrollTop - before) < 2,
  "视口下缘的语言菜单越界或滚动了正文 " + JSON.stringify({top:bounds.top, bottom:bounds.bottom,
    anchor:toggle().getBoundingClientRect().top, viewport:[viewport.top,viewport.bottom], scroll:[before, scroller.scrollTop,scroller.scrollHeight], hidden:panel.hidden}));
const searchTop = input.getBoundingClientRect().top;
search("py");
assert(Math.abs(searchTop - input.getBoundingClientRect().top) < 2, "筛选语言时搜索框移动");
key("Escape");
// Existing fences may use the aliases accepted by the picker. "shell" in
// Highlight.js means a terminal transcript, whereas this menu's Shell is Bash.
for (const alias of ["zsh", "shell"]) {
  const shell = "```" + alias + "\nif true; then echo \"ready\"; fi\n```\n";
  window.ink.load(shell);
  await until(() => {
    const code = preview()?.querySelector(":scope > code");
    const keyword = code?.querySelector(".hljs-keyword");
    return keyword?.getClientRects().length && getComputedStyle(keyword).color !== getComputedStyle(code).color;
  }, "已有 " + alias + " 代码在阅读时没有 Shell 高亮");
  assert(toggle().dataset.label === "Shell" && await window.ink.flush() === shell, "显示高亮时改写了原有语言别名");
}
// These languages must be direct picks in the initial menu, independent of
// the current fence. Use a real snippet to distinguish coloring from a label.
const commonSamples = [
  ["Shell", "bash", "zsh", 'if true; then echo "ready"; fi', "keyword"],
  ["YAML", "yaml", "yml", "ready: true", "attr"],
  ["XML", "xml", "XML", '<project status="ready"/>', "name"],
  ["JSON", "json", "json", '{"ready":true}', "attr"],
  ["Protobuf", "protobuf", "proto", "message Project { string name = 1; }", "keyword"],
  ["INI", "ini", "ini", "[project]\nname = ready", "attr"],
  ["PHP", "php", "php", '<?php echo "ready";', "keyword"]
];
for (const [label, id, query, snippet, scope] of commonSamples) {
  const fence = ["```", snippet, "```", ""].join("\n");
  window.ink.load(fence);
  await until(() => toggle()?.dataset.label === "纯文本", label + " 测试的原始围栏未就绪");
  toggle().click();
  assert(!panel.hidden, label + " 的语言菜单没有打开");
  const item = () => [...list.querySelectorAll('[role="option"]')].find(el => el.textContent === label);
  assert(item() && panel.querySelector(".code-language-caption span").textContent === "常用语言", label + " 不在初始常用列表");
  search(query);
  assert(item() && !item().querySelector("small") && input.getAttribute("aria-activedescendant") === item().id,
    query + " 没有匹配内置语言 " + label);
  search("");
  const row = item();
  row.scrollIntoView({block:"nearest"});
  const rect = row.getBoundingClientRect();
  assert(row.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)), label + " 无法点击");
  row.click();
  const colored = () => {
    const code = preview()?.querySelector(":scope > code"), token = code?.querySelector(".hljs-" + scope);
    return toggle()?.dataset.label === label && token?.getClientRects().length && getComputedStyle(token).color !== getComputedStyle(code).color;
  };
  await until(colored, label + " 点选后未显示语法高亮");
  const saved = await window.ink.flush();
  assert(saved === "```" + id + fence.slice(3), label + " 保存后的围栏或代码有误");
  window.ink.load(saved);
  await until(colored, label + " 重新打开后没有恢复标签和高亮");
  assert(await window.ink.flush() === saved, label + " 重新打开改变了 Markdown");
}
const graphSource = "flowchart LR\n  A --> B";
const codeFence = ["~~~cpp", graphSource, "~~~", ""].join("\n");
window.ink.load(codeFence);
await until(() => toggle(), "普通代码菜单未就绪");
open();
for (const reserved of ["MeRmAiD", "mmd", "flowchart.js", "WAVEDROM", "echarts", "ABCJS", "PlantUML", "Dot", "MATH"]) {
  search(reserved); key("Enter");
  assert(!list.querySelector("[role=option]") && !panel.hidden && toggle().dataset.label === "C++",
    "普通代码允许通过自定义名称切换为 " + reserved);
}
key("Escape");
assert(await window.ink.flush() === codeFence, "搜索图表名改写了普通代码");
// Classify historical renderer names without invoking a network renderer.
for (const [tag, name] of [["DOT","Graphviz"],["graphviz","Graphviz"],["PUML","PlantUML"],["plantuml","PlantUML"],["SMILES","SMILES"]]) {
  const standalone = document.createElement("code"), controls = document.createElement("div");
  standalone.className = "language-" + tag;
  renderCodeHeader(standalone, controls);
  assert(controls.querySelector(".code-language-toggle")?.getAttribute("aria-label") === "图表类型，" + name &&
    !!controls.querySelector(".diagram-edit-toggle"), "旧图表未分类 " + tag);
}
const math = "~~~math\na^2\n~~~";
window.ink.load(math);
await until(() => preview()?.querySelector(".katex") && preview().querySelector(".formula-label"), "数学围栏未作为公式显示");
assert(!toggle() && await window.ink.flush() === math, "公式混入语言列表或源码被改写");
const diagram = ["~~~mermaid", graphSource, "~~~", ""].join("\n");
for (const alias of ["mermaid", "MerMaid", "mmd"]) {
  const existing = diagram.replace("~~~mermaid", "~~~" + alias);
  window.ink.load(existing);
  await until(() => toggle()?.dataset.label === "Mermaid" &&
    preview().querySelector(".language-mermaid svg .edgePaths"), alias + " 没有恢复为可编辑图表");
  assert(await window.ink.flush() === existing, "打开已有图表时改写了原始围栏 " + alias);
  open();
  assert(!panel.querySelector(".code-language-caption button").getClientRects().length &&
    input.getAttribute("aria-label") === "搜索图表类型" && list.textContent.includes("WaveDrom"), "图表未提供专用类型列表");
  for (const language of ["cpp", "cXX", "Rust", "my-dsl"]) {
    search(language); key("Enter");
    assert(!list.querySelector("[role=option]") && !panel.hidden, "图表菜单允许使用代码语言或自定义类型 " + language);
  }
  key("Escape");
}
pick("Flowchart.js");
const changedGraph = await window.ink.flush();
assert(source().textContent === graphSource + "\n" && /^(?:`{3}|~{3})flowchart\n/.test(changedGraph) &&
  changedGraph.includes("\n" + graphSource + "\n"), "切换图表类型未保留原有内容和围栏 " + changedGraph);
window.ink.history("undo");
await until(() => toggle()?.dataset.label === "Mermaid", "切换图表类型后不能撤销");
const nativeRecent = editor.vditor.hint.recentLanguage;
assert(!diagramType(nativeRecent), "绘图语言泄漏到常规代码的上次使用语言");
const insertDiagram = editor.vditor.toolbar.elements.diagram?.querySelector("button");
assert(insertDiagram?.querySelector("svg") && insertDiagram.getAttribute("aria-label").includes("流程图"), "顶部缺少独立流程图图标");
window.ink.load("左边右边");
rich.focus(); getSelection().collapse(rich.firstElementChild.firstChild, 2);
insertDiagram.click();
await until(() => toggle()?.dataset.label === "Mermaid" && preview().querySelector(".language-mermaid svg") &&
  source().contains(getSelection().focusNode), "工具栏没有在正文插入可立即编辑且有预览的流程图");
const inserted = await window.ink.flush();
assert(inserted.startsWith("左边\n\n```mermaid\n") && inserted.endsWith("\n\n右边\n") && blocks().length === 1,
  "插入图表破坏了光标两侧的段落");
await wait(editor.vditor.options.undoDelay + 50);
window.ink.history("undo");
assert(!blocks().length && await window.ink.flush() === "左边右边", "一次撤销流程图未能还原段落");
window.ink.history("redo");
await until(() => blocks().length === 1 && preview().querySelector(".language-mermaid svg .edgePaths"),
  "重做流程图没有恢复预览");
assert(await window.ink.flush() === inserted, "重做流程图破坏了光标两侧的段落");
const numbered = "```cpp\n" + "answer ".repeat(37) + "ends\n\nreturn 0;\n```\n";
window.ink.load(numbered);
const numbers = () => [...document.querySelectorAll(".code-gutter span")];
function lastNumberAligned() {
  const code = [...blocks()[0].querySelectorAll("pre > code")].find(node => node.getClientRects().length);
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode, start = node.data.indexOf("return");
    if (start < 0) continue;
    const range = document.createRange();
    range.setStart(node, start); range.setEnd(node, start + 1);
    const glyph = range.getBoundingClientRect();
    const labels = numbers(), last = labels.at(-1)?.getBoundingClientRect();
    return labels.map(label => label.textContent).join() === "1,2,3" &&
      Math.abs(last.top + last.height/2 - glyph.top - glyph.height/2) < 2 &&
      last.right < glyph.left;
  }
  return false;
}
await until(lastNumberAligned, "阅读代码时软折行或空行使行号错位");
preview().querySelector("code").click();
await until(lastNumberAligned, "直接编辑代码时行号错位");
assert(!rich.contains(numbers()[0]) && await window.ink.flush() === numbered, "行号混入可编辑 DOM 或文件");
const longCode = "```text\n" + Array.from({length:180}, (_, i) => "line " + (i + 1)).join("\n") + "\n```\n";
window.ink.load(longCode);
await until(() => numbers().some(node => node.textContent === "9"), "长代码的可见行号没有出现");
const retainedNumber = numbers().find(node => node.textContent === "9");
const beforeTop = retainedNumber.getBoundingClientRect().top, beforeScroll = rich.scrollTop;
rich.scrollTop += 54;
await until(() => retainedNumber.isConnected && Math.abs(retainedNumber.getBoundingClientRect().top -
  beforeTop + rich.scrollTop - beforeScroll) < 2 && rich.scrollTop > beforeScroll + 40,
  "滚动时可见行号被反复替换或未与代码同步移动");
rich.scrollTop += 1800;
await until(() => !retainedNumber.isConnected && numbers().some(node => Number(node.textContent) > 60),
  "滚动到长代码后半段未更新可见行号");
assert(numbers().length < 100 && await window.ink.flush() === longCode, "不可见行号没有移出，或长代码内容发生改变");

const columns = Array.from({length:15}, (_, i) => "Column" + i);
window.ink.load("```text\nline 1\nline 2\n```\n\n| " + columns.join(" | ") +
  " |\n| " + columns.map(() => "---").join(" | ") + " |\n| " + columns.join(" | ") + " |\n");
await until(() => numbers().length === 2 && rich.querySelector("table")?.scrollWidth > rich.querySelector("table").clientWidth,
  "未能创建并排可见的代码行号与宽表格");
const wideTable = rich.querySelector("table"), visibleCode = preview().querySelector("code");
const originalRect = visibleCode.getBoundingClientRect;
// The code gutter schedules its scroll work in a microtask. Measure exactly
// that event and its queued work, independently of late font or resize events.
await wait(150);
let codeMeasurements = 0;
visibleCode.getBoundingClientRect = function () { codeMeasurements++; return originalRect.call(this); };
try {
  wideTable.dispatchEvent(new Event("scroll"));
  await Promise.resolve();
  assert(codeMeasurements === 0, "横向滚动独立表格触发了代码行号重排");
} finally { delete visibleCode.getBoundingClientRect; }
wideTable.scrollLeft = 48;
await until(() => wideTable.scrollLeft > 0 && numbers().length === 2, "表格横向滚动后代码行号未保留");

return true;
