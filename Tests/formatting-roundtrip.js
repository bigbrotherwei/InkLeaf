const body = editor.vditor.wysiwyg.element;
window.ink.load([
  "记录", "", "> 引用说明", "",
  "| 组件 | 状态 |", "| --- | --- |",
  '| 测试 | **<span style="color:#245db5">已处理</span>** |', "",
  "<!-- inkleaf-table-widths: 180,200 -->", "", "<!-- inkleaf-table-fills: 1.1=#dce9ff -->", ""
].join("\n"));
const quote = body.querySelector("blockquote");
for (const prop of ["backgroundColor", "borderLeftColor"]) {
  const rgb = getComputedStyle(quote)[prop].match(/\d+/g).slice(0, 3).map(Number);
  if (Math.max(...rgb) - Math.min(...rgb) > 5) throw Error("引用颜色偏离中性灰");
}
for (const element of [body.querySelector("th"), body.querySelector("tbody td")]) {
  if (getComputedStyle(element).backgroundColor !== "rgb(255, 255, 255)") throw Error("表格默认底色不是白色");
}
// Editing forces serialization through the text-color and table-layout adapters together.
const text = body.querySelector("p").firstChild;
body.focus();
getSelection().collapse(text, text.length);
return document.execCommand("insertText", false, "修改");
