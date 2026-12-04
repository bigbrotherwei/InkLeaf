const body = editor.vditor.wysiwyg.element, sel = getSelection();
const colorButton = document.querySelector('[data-type="text-color"]');
const picker = document.querySelector("#ink-color-picker");
const assert = (ok, message) => { if (!ok) throw Error(message); };
function nodeWith(text) {
  const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) if (walk.currentNode.data.includes(text)) return walk.currentNode;
  throw Error("找不到正文文字 " + text);
}
function range(start, startOffset, end = start, endOffset = start.length) {
  body.focus(); sel.setBaseAndExtent(start,startOffset,end,endOffset);
}
function paint(color) {
  colorButton.dispatchEvent(new MouseEvent("mousedown", {bubbles:true, cancelable:true}));
  colorButton.click();
  assert(!picker.hidden, "选中文字后没有打开色板");
  const swatch = picker.querySelector('[data-color="' + color + '"]');
  if (swatch) swatch.click();
  else {
    const input = picker.querySelector(".ink-color-hex");
    input.value = color; input.dispatchEvent(new Event("input", {bubbles:true}));
    picker.querySelector(".ink-color-apply").click();
  }
  assert(picker.hidden, "应用文字颜色后色板仍打开");
}
const sample = "前缀 **粗体文本** 与 [链接文字](https://example.org)\n\n次段保留 `code`。\n";
const blue = "#245db5", purple = "#923dcc";
const spans = (color = blue) => [...body.querySelectorAll('[data-ink-color="' + color + '"]')];
window.ink.load(sample);
const bold = nodeWith("粗体文本"), next = nodeWith("次段保留");
range(next,2,bold,1);
const chosen = sel.toString();
paint(blue);
assert(sel.toString() === chosen && body.querySelector("strong [data-ink-color]")?.textContent === "体文本" &&
  body.querySelector("a [data-ink-color]")?.textContent.includes("链接文字") &&
  spans().at(-1)?.textContent === "次段", "跨段反向选区或加粗、链接内的改色范围有误");
assert(spans().every(s => getComputedStyle(s).color === "rgb(36, 93, 181)"), "正文未显示所选字色");
const blueMd = await window.ink.flush();
assert(blueMd.includes('<span style="color:#245db5">') && blueMd.includes("https://example.org") &&
  blueMd.includes("`code`") && !blueMd.includes("data-ink-color"), "未写成可移植的 Markdown 行内 HTML");
window.ink.history("undo");
assert((await window.ink.flush()) === sample, "无法一次撤销跨段改色");
window.ink.history("redo");
assert((await window.ink.flush()) === blueMd, "无法重做跨段改色");
window.ink.load(blueMd);
assert(spans().some(s => s.textContent === "体文本") && body.querySelector('a [data-ink-color]'), "保存重开后文字颜色或链接丢失");
const link = nodeWith("链接文字"), from = link.data.indexOf("链接文字");
range(link, from+1, link, from+3);
paint(purple);
assert(body.querySelector('a [data-ink-color="#923dcc"]')?.textContent === "接文" && sel.toString() === "接文",
  "局部改色影响了相邻文字或破坏了链接");
paint("");
assert(!spans(purple).length && spans().filter(s=>s.closest("a")).map(s=>s.textContent).join("") === "链字", "局部清除字色误改了同一链接中的其他文字");

window.ink.load("写入新字。\n");
let text = nodeWith("写入新字");
range(text,2,text,4); paint(blue);
const styled = nodeWith("新字");
range(styled,1,styled,1);
assert(document.execCommand("insertText", false, "的"), "彩色文字内不能继续输入");
await new Promise(resolve=>setTimeout(resolve,250));
const typed = await window.ink.flush();
assert(typed.includes('<span style="color:#245db5">新的字</span>'), "继续输入后颜色或文字丢失 " + typed);
window.ink.load(typed);
assert(spans()[0]?.textContent === "新的字", "重开彩色文字后未保留输入");

window.ink.load("前文替换后文\n");
const sentence = nodeWith("前文替换后文");
range(sentence,2,sentence,4); paint(blue);
assert(document.execCommand("insertText", false, "新内容"), "彩色选区不能键入替换");
await new Promise(resolve=>setTimeout(resolve,220));
const replacement = await window.ink.flush();
assert(replacement === '前文<span style="color:#245db5">新内容</span>后文\n', "键入替换时字色或相邻文字变化 " + replacement);

const plain = "起点 `literal <span style=\"color:#ff0000\">` 与 $a+b$。\n";
window.ink.load(plain);
const first = body.querySelector("p").firstChild, last = body.querySelector("p").lastChild;
range(first,0,last,last.length); paint(blue);
const protectedMd = await window.ink.flush();
assert(protectedMd.includes('`literal <span style="color:#ff0000">`') && protectedMd.includes("$a+b$") &&
  !body.querySelector("code [data-ink-color],.katex [data-ink-color]"), "文字颜色改写了行内代码或公式");
return true;
