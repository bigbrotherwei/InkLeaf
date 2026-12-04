const check = (ok, message) => {
  if (!ok) throw new Error(phase + "模式：" + message);
};
const rich = document.querySelector(".vditor-wysiwyg [contenteditable=true]");
if (phase === "正文") window.ink.load(markdown);
if (phase === "编辑") {
  rich.querySelector(".vditor-wysiwyg__preview > code").click();
  const source = rich.querySelector(".vditor-wysiwyg__pre > code");
  check(source.getClientRects().length, "点代码后无法直接编辑");
  const node = source.lastChild;
  const end = node.textContent.indexOf("原结尾") + "原结尾".length;
  getSelection().collapse(node, end);
  // Composition keeps Vditor's preview on its previous revision while the source changes.
  source.dispatchEvent(new CompositionEvent("compositionstart", {bubbles: true}));
  check(document.execCommand("insertText", false, newTail), "无法在代码块末尾输入");
  check(!rich.querySelector(".vditor-wysiwyg__preview > code").textContent.includes(newTail), "未覆盖预览滞后的输入时机");
}
if (phase === "离开代码块") {
  rich.dispatchEvent(new CompositionEvent("compositionend", {bubbles: true, data: newTail}));
  const source = rich.querySelector(".vditor-wysiwyg__pre > code");
  source.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true, cancelable: true}));
  await window.ink.flush();
}

const area = rich;
for (let i = 0; !area.querySelector(".code-copy") && i < 80; i++) {
  await new Promise(resolve => setTimeout(resolve, 25));
}
const codes = [...area.querySelectorAll("pre > code")].filter(node => node.getClientRects().length);
check(codes.length === 1, "一个代码块显示了 " + codes.length + " 份代码");
const code = codes[0];
if (phase === "编辑") check(code.parentElement.matches(".vditor-wysiwyg__pre"), "输入后退出了代码编辑");

// The markers share a source line but appear on separate visual lines.
function glyph(marker) {
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const offset = node.data.indexOf(marker);
    if (offset < 0) continue;
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    return range.getBoundingClientRect();
  }
  throw new Error(phase + "模式下找不到 " + marker);
}
check(glyph("行尾").top > glyph("InodeLockMode").top + 1, "代码长行未随窗口折行");
const tab = glyph("缩进"), spaces = glyph("原结尾");
check(tab.top > glyph("行尾").top, "手动换行未显示");
check(spaces.top - tab.top > parseFloat(getComputedStyle(code).lineHeight) * 1.5, "中间的空行丢失");
check(Math.abs(tab.left - spaces.left) < 1, "Tab 与四个空格未对齐，横向偏差 " + Math.abs(tab.left - spaces.left) + " 像素");

const inline = getComputedStyle(area.querySelector("p code"));
check(parseFloat(inline.paddingLeft) > 0 && inline.paddingLeft === inline.paddingRight, "行内代码左右留白不一致");
const quote = area.querySelector("blockquote");
const stripe = getComputedStyle(quote, "::before");
check(!(parseFloat(getComputedStyle(quote).borderLeftWidth) > 0 && stripe.display !== "none" &&
  stripe.content !== "none" && parseFloat(stripe.width) > 0), "引用块有两条左边线");
const [left, middle, right] = [...area.querySelectorAll("th")].map(cell => {
  const range = document.createRange();
  range.selectNodeContents(cell);
  const text = range.getBoundingClientRect(), rect = cell.getBoundingClientRect(), style = getComputedStyle(cell);
  return [text.left - rect.left - parseFloat(style.paddingLeft), rect.right - text.right - parseFloat(style.paddingRight)];
});
check(Math.abs(left[0]) < 2 && Math.abs(middle[0] - middle[1]) < 2 && Math.abs(right[1]) < 2,
  "表头默认左齐或显式居中、右齐未生效");

check(code.scrollWidth <= code.clientWidth + 2, "折行后的代码仍需横向滚动");
return true;
