const rich = editor.vditor.wysiwyg.element;
const fixture = [
  "```mermaid", "stateDiagram-v2",
  "    [*] --> kFollower",
  "    kFollower --> kFollower: 抢主失败或回退，下一轮续约",
  "    kFollower --> kBecomingLeader: 接管事务提交成功 (epoch+1)",
  "    kBecomingLeader --> kLeader: BecomeLeader 闭包成功",
  "    kBecomingLeader --> EXIT: 闭包失败（接管已成功）／续约期间发现已被接管",
  "    kLeader --> EXIT: 被接管／续约超时／主动让位／写围栏发现 epoch 不符",
  "    EXIT --> [*]: 外部监护重新拉起，新进程从 kFollower 重新开始",
  "```", "", "```mermaid", "flowchart LR",
  "    A[读取目录] -->|缓存命中| B[返回列表]", "    A -->|需要刷新| C[扫描目录]", "    C --> B",
  "    style B fill:#def5df,stroke:#25763d,color:#18351b", "```", ""
].join("\n");
window.ink.load(fixture);
const charts = () => [...rich.querySelectorAll('.language-mermaid > svg')];
const delay = () => new Promise(done => setTimeout(done, 45));
const check = (value, reason) => { if (!value) throw Error(reason); };
for (let i = 0; i < 140 && charts().length < 2; i++) await delay();
const [state, flow] = charts();
check(state?.getAttribute("aria-roledescription") === "stateDiagram" && flow?.querySelector(".edgePaths path"), "状态图或流程图未在正文中展示");
const labels = [...state.querySelectorAll(".edgeLabels .label")];
const self = labels.find(l => l.textContent.includes("下一轮续约"));
const next = labels.find(l => l.textContent.includes("epoch+1"));
check(self && next, "找不到自循环和出边标签");
function separated() {
  const a = self.getBoundingClientRect(), b = next.getBoundingClientRect();
  return a.right <= b.left || b.right <= a.left || a.top >= b.bottom || b.top >= a.bottom;
}
for (let i = 0; i < 35 && !separated(); i++) await delay();
check(separated(), "状态图自循环与出边标签仍然重叠");
for (const graph of [state, flow]) {
  const parts = graph.querySelectorAll(".edgeLabels .labelBkg, .edgeLabels .edgeLabel, .edgeLabels .edgeLabel p");
  check(parts.length && [...parts].every(el => getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)"),
        "连线标签仍有灰色或黑色底框");
  const edges = [...graph.querySelectorAll(".edgePaths path")];
  check(edges.some(path => path.hasAttribute("marker-end") && getComputedStyle(path).stroke !== "none"), "箭头消失");
  for (const part of graph.querySelectorAll(".label > foreignObject")) {
    const text = new Range();
    text.selectNodeContents(part);
    const right = text.getBoundingClientRect().right;
    check(right <= part.getBoundingClientRect().right + 1 || getComputedStyle(part).overflow === "visible",
          "图表标签的最后一个字符被裁切");
  }
  check(graph.closest('[data-type="code-block"]').querySelector('pre:first-child').getClientRects().length === 0,
        "打开图表后显示了重复的源码");
}
const styled = [...flow.querySelectorAll(".node")].find(node => node.textContent.includes("返回列表")).querySelector("rect");
check(getComputedStyle(styled).fill === "rgb(222, 245, 223)" && getComputedStyle(styled).stroke === "rgb(37, 118, 61)", "自定义节点样式被覆盖");
check(await window.ink.flush() === fixture, "图表排版改写了 Markdown");
const simple = ["~~~mermaid", "flowchart LR", "A --> B", "~~~", "", "另一段正文", "",
  "~~~mermaid", "sequenceDiagram", "Alice->>Bob: hello", "~~~", ""].join("\n");
window.ink.load(simple);
async function until(test, message) {
  for (let i = 0; i < 110; i++) { if (test()) return; await delay(); }
  throw Error(message);
}
const blocks = () => [...rich.querySelectorAll('[data-type="code-block"]')];
const source = i => blocks()[i].querySelector(":scope > .vditor-wysiwyg__pre > code");
const graphic = i => blocks()[i].querySelector(".vditor-wysiwyg__preview .language-mermaid > svg");
const control = i => blocks()[i].querySelector(".diagram-edit-toggle");
const editorHasCaret = i => source(i).contains(getSelection().focusNode);
function replaceLastLine(i, newText) {
  const code = source(i), sel = getSelection();
  rich.focus({preventScroll:true});
  const range = document.createRange();
  const end = code.lastChild;
  range.setStart(end, end.data.lastIndexOf("\n", end.length - 2) + 1);
  range.setEnd(end, end.length - 1);
  sel.removeAllRanges(); sel.addRange(range);
  document.execCommand("insertText", false, newText);
}
await until(() => graphic(0) && graphic(1), "测试图表未绘出");
check(control(0), "图表工具栏缺少直接编辑代码入口");
function checkHeader(button) {
  const toolbar = button.parentElement, type = toolbar.querySelector(".code-language-toggle").getBoundingClientRect();
  const edit = button.getBoundingClientRect(), copy = toolbar.querySelector(".code-copy").getBoundingClientRect();
  const bounds = toolbar.getBoundingClientRect();
  check(type.width > 0 && type.left - bounds.left < 40 && edit.left >= type.right - 1 &&
    edit.left - type.right <= 12 && Math.abs(type.top + type.height / 2 - edit.top - edit.height / 2) < 2 &&
    edit.right <= copy.left + 1 && copy.right <= bounds.right + 1,
    "图表类型、编辑及复制按钮错位 " + toolbar.querySelector(".code-language-toggle").dataset.label);
}
function checkButtonLabel(button, text) {
  checkHeader(button);
  button.scrollIntoView({block:"nearest"});
  const caption = [...button.children].find(el => el.innerText === text && el.offsetWidth);
  check(caption, "图表按钮缺少可见文字 " + text);
  const word = document.createRange();
  word.selectNodeContents(caption);
  const ink = word.getBoundingClientRect(), box = button.getBoundingClientRect();
  check(ink.width > 16 && ink.left >= box.left && ink.right <= box.right + 1 &&
    ink.top >= box.top && ink.bottom <= box.bottom + 1 &&
    button.contains(document.elementFromPoint(ink.x + ink.width / 2, ink.y + ink.height / 2)),
    "图表按钮标题超出自己的点击范围 " + text);
}
checkButtonLabel(control(0), "编辑代码");
control(0).click();
await until(() => source(0).offsetWidth && graphic(0)?.getBoundingClientRect().width && editorHasCaret(0),
  "编辑图表时没有同时看到可编辑的代码和预览");
checkButtonLabel(control(0), "收起代码");
const linkDisabled = () => editor.vditor.toolbar.elements.link.querySelector("button").classList.contains("vditor-menu--disabled");
rich.dispatchEvent(new KeyboardEvent("keyup", {key:"ArrowRight", bubbles:true}));
await until(linkDisabled, "图表源码内的链接按钮应禁用");
control(0).click();
await until(() => !linkDisabled() && !source(0).offsetWidth && rich.querySelector(":scope > p").contains(getSelection().focusNode),
  "同文档收起代码后正文光标和链接工具未恢复");
control(0).click();
await until(() => source(0).offsetWidth && editorHasCaret(0), "收起图表后不能重新打开源码");
const blockWidth = blocks()[0].getBoundingClientRect().width;
if (blockWidth >= 600) {
  const left = source(0).getBoundingClientRect(), right = graphic(0).closest("pre").getBoundingClientRect();
  check(right.left >= left.right - 2 && Math.abs(left.top - right.top) < 8, "宽窗口的代码和实时预览没有并排");
}
const limited = document.createElement("style");
document.head.append(limited);
limited.textContent = '#editor [data-type="code-block"]{width:350px;max-width:100%}';
const narrowLeft = source(0).getBoundingClientRect(), narrowRight = graphic(0).closest("pre").getBoundingClientRect();
check(narrowRight.top >= narrowLeft.bottom - 2 && narrowRight.width >= 220, "窄栏应将完整图表放在代码下方");
checkHeader(control(0));
limited.remove();
check(await window.ink.flush() === simple, "打开代码编辑改变了 Markdown");
const updated = "flowchart LR\nStart --> Complete";
replaceLastLine(0, "Start --> Complete");
await until(() => graphic(0)?.querySelector(".node") && graphic(0).querySelector(".nodes").textContent.includes("Complete"),
  "更改图表代码后预览没有显示新节点");
check(editorHasCaret(0), "实时预览抢走了代码光标");
check((await window.ink.flush()).includes(updated), "保存时丢失了正在编辑的代码");
checkpointPendingEdits(editor);
replaceLastLine(0, "Start --> [");
await until(() => blocks()[0].querySelector(".language-mermaid small, .vditor-reset--error"), "错误语法没有提示");
check(editorHasCaret(0) && source(0).offsetWidth, "错误语法使代码无法继续编辑");
window.ink.history("undo");
await until(() => source(0).textContent.includes("Complete") && graphic(0)?.querySelector(".nodes")?.textContent.includes("Complete"),
  "撤销后图表与源码不同步");
control(1).click();
await until(() => editorHasCaret(1) && !source(0).offsetWidth && graphic(1).getBoundingClientRect().width, "切换代码块后新旧预览混淆");
control(1).click();
await until(() => !source(1).offsetWidth && graphic(1).getBoundingClientRect().width, "收起代码未回到阅读状态");
const markdown = await window.ink.flush();
check(!markdown.includes("<svg") && !markdown.includes("实时预览") && (markdown.match(/Complete/g) || []).length === 1,
  "实时预览或重复的代码被写入 Markdown");
const otherTypes = [
  ["flowchart", "s=>start: Start\ne=>end: End\ns->e", "svg"],
  ["wavedrom", '{"signal":[{"name":"clk","wave":"p..."}]}', "svg"],
  ["echarts", '{"xAxis":{"data":["A","B"]},"yAxis":{},"series":[{"type":"bar","data":[2,3]}]}', "canvas"]
];
for (const [lang, code, shape] of otherTypes) {
  const doc = ["~~~" + lang, code, "~~~", ""].join("\n");
  window.ink.load(doc);
  const figure = () => rich.querySelector('.vditor-wysiwyg__preview > .language-' + lang + ' ' + shape);
  await until(() => figure() && control(0), lang + " 未在本地绘出");
  checkHeader(control(0));
  control(0).click();
  checkHeader(control(0));
  await until(() => source(0).offsetWidth && figure()?.getBoundingClientRect().width &&
    (shape !== "canvas" || figure().getBoundingClientRect().width <= figure().closest("pre").clientWidth),
    lang + " 未适应代码侧边预览");
  check((await window.ink.flush()) === doc, lang + " 的只读预览破坏了文档");
}
window.ink.load("~~~swift\nlet answer = 42\n~~~");
await until(() => rich.querySelector(".code-copy"), "普通代码块未渲染");
check(!control(0), "普通代码块仍显示图表编辑控件");
const plainBar = rich.querySelector(".vditor-copy");
check(plainBar.querySelector(".code-language-toggle").getBoundingClientRect().left - plainBar.getBoundingClientRect().left < 40 &&
  plainBar.getBoundingClientRect().right - plainBar.querySelector(".code-copy").getBoundingClientRect().right < 15,
  "普通代码块的语言和复制位置发生变化");
return true;
