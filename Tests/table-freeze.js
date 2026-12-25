const body = editor.vditor.wysiwyg.element;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate) {
  const deadline = performance.now() + 2200;
  while (!predicate() && performance.now() < deadline) await pause(30);
}
const check = (ok, why) => { if (!ok) throw Error(why); };
const near = (a,b) => Math.abs(a-b) < 2;
const byId = id => document.getElementById(id);
const tip = byId("document-tab-tip");
const name = "样例 · 月度观测点记录与数据汇总 <试验> 2025.md";
await pause(200); // Allow any preceding native window resize to settle.
ink.tabTip(name, "~/Documents/观测样本", 0.98);
check(tip.hidden, "提示不应立即闪现");
await waitFor(() => !tip.hidden);
check(!tip.hidden && tip.firstElementChild.textContent === name && tip.querySelector("span").textContent === "~/Documents/观测样本" &&
  tip.getBoundingClientRect().right <= innerWidth, "标签提示不完整或越界");
ink.tabTip("未命名", "", 0.01);
ink.tabTip();
await pause(520);
check(tip.hidden, "快速移出后仍显示文件名");
const row = (n, f) => "| " + Array.from({length:n}, (_,i) => f(i)).join(" | ") + " |";
const source = ["## 观测点记录", "", row(14, i => "项目" + i), row(14, () => "---"),
  ...Array.from({length:42}, (_,j) => row(14, i => "T" + j + "-" + i)),
  "", "<!-- inkleaf-table-widths: 94,104," + Array(12).fill(146).join(",") + " -->",
  "", "## 附录", "", "| 位置 | 区域 |", "| --- | --- |", "| 东岸 | 样例 |", ""].join("\n");
const load = (md, prefs="") => ink.load(md,null,ink.session,prefs);
load(source);
await pause(210);
let table = body.querySelector("table");
const cell = (i,j) => table.rows[i].cells[j];
const box = (i,j) => cell(i,j).getBoundingClientRect();
const panel = byId("freeze-panel"), summary = byId("freeze-summary");
const step = axis => panel.querySelector('[data-axis="'+axis+'"] button[data-step="1"]').click();
const done = () => panel.querySelector('[data-action="done"]').click();
await waitFor(() => !summary.hidden && !byId("freeze-table").hidden);
check(!summary.hidden && !byId("freeze-table").hidden,"表格冻结入口缺失 " +
  JSON.stringify([summary.hidden,innerWidth,body.scrollTop,table.getBoundingClientRect().top,body.getBoundingClientRect().top]));
byId("freeze-table").click();
check(!panel.hidden && panel.getBoundingClientRect().right <= innerWidth, "冻结面板未正常展开");
step("rows"); step("rows"); step("cols"); step("cols"); done();
await pause(80);
check(summary.textContent.includes("2 行 · 2 列"), "冻结范围显示错误 " + summary.textContent);
const saved = ink.tableFreeze.snapshot(), before = box(0,0);
const oldWidth = table.scrollWidth;
table.scrollLeft = 590;
body.scrollTop += table.getBoundingClientRect().top - body.getBoundingClientRect().top + 455;
await pause(180);
const a = box(0,0), b = box(1,1), vp = body.getBoundingClientRect();
check(table.scrollLeft > 300 && table.scrollWidth === oldWidth && near(a.left,before.left) &&
  near(a.top,vp.top + body.clientTop) && near(b.top,a.bottom) && near(b.left,a.right),
  "交叉区错位 " + JSON.stringify([a.left, before.left, a.top, vp.top, a.bottom,b.top,b.left,a.right,table.scrollLeft,oldWidth,table.scrollWidth]));
check(near(box(16,1).left,b.left) && near(box(0,7).top,a.top), "冻结表头或列随滚动消失");
check(cell(1,1).contains(document.elementFromPoint(b.left+20,b.top+16)), "交叉区被覆盖");
check(tableAxisIndex(table,true,b.top+15) === 1 && tableAxisIndex(table,false,b.left+20) === 1, "冻结区域拖选命中错误");
const hit = document.elementFromPoint(b.right+20,b.bottom+16).closest("td");
check(hit && hit.cellIndex > 2 && hit.parentElement.rowIndex > 2, "未冻结的区域未正常滚动");
check(tableAxisIndex(table,true,b.bottom+16) === hit.parentElement.rowIndex &&
      tableAxisIndex(table,false,b.right+20) === hit.cellIndex, "滚动区拖选命中错误");
getSelection().collapse(hit.firstChild,1);
await pause(70);
check(getComputedStyle(hit).outlineStyle === "solid" &&
  getComputedStyle(cell(0,hit.cellIndex)).backgroundColor === getComputedStyle(cell(hit.parentElement.rowIndex,0)).backgroundColor,
  "行列交叉指示错误");
check(ink.snapshot() === source && !ink.snapshot().includes("freeze"), "冻结修改了文档");
check(!ink.tableFreeze.insets(body.querySelectorAll("table")[1]),"冻结影响到相邻表格");
// Drag back into the pinned corner, across the occluded rows and columns.
// Clipboard contents should still be one rectangle of the original cells.
const start = [b.right+20,b.bottom+16], end = [b.left+20,b.top+16];
const native = window.webkit.messageHandlers.tableTestInput;
const pointer = async (phase, point) => {
  if (native) await native.postMessage({[phase]:point});
  else document.elementFromPoint(...point).dispatchEvent(new MouseEvent("mouse"+phase,
    {bubbles:true, cancelable:true, clientX:point[0], clientY:point[1], buttons:phase === "up" ? 0 : 1}));
};
await pointer("down",start);
try { await pointer("move",end); } finally { await pointer("up",end); }
await pause(80);
const clip = new DataTransfer(), copy = new Event("copy",{bubbles:true,cancelable:true});
Object.defineProperty(copy,"clipboardData",{value:clip});
body.dispatchEvent(copy);
const range = clip.getData("text/plain").split("\n").map(line => line.split("\t"));
check(range.length === hit.parentElement.rowIndex && range[0].length === hit.cellIndex &&
  range[0][0] === cell(1,1).textContent && range.at(-1).at(-1) === hit.textContent,
  "跨冻结区拖选复制不完整 " + range.length + "/" + range[0].length);
load(source,saved);
await pause(170);
table = body.querySelector("table");
check(ink.tableFreeze.snapshot() === saved && ink.tableFreeze.insets(table)?.cols === 2, "未恢复冻结范围");
body.focus({preventScroll:true});
getSelection().collapse(cell(16,3).firstChild,1);
table.scrollLeft = 130;
body.scrollTop += box(16,3).top - vp.top - ink.tableFreeze.insets(table).height;
await pause(120);
if (native) await native.postMessage("ArrowUp");
else body.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowUp",bubbles:true,cancelable:true}));
await pause(110);
check(cell(15,3).contains(getSelection().focusNode) && box(15,3).top >= box(1,1).bottom - 2,
  "上移光标被冻结表头遮挡 " + JSON.stringify([box(15,3).top,box(1,1).bottom,getSelection().focusNode?.textContent?.slice(0,12)]));
ink.find.open(false);
const query = document.querySelector("#document-find [name=query]");
query.value = "T13-2";
query.dispatchEvent(new Event("input",{bubbles:true}));
await pause(100);
check(box(14,2).left >= box(1,1).right - 2 && box(14,2).top >= box(1,1).bottom - 2,
  "查找结果被冻结行列遮挡 " + JSON.stringify([box(14,2).left,box(1,1).right,box(14,2).top,box(1,1).bottom]));
ink.find.reset();
await pause(90);
summary.click();
panel.querySelector('[data-action="clear"]').click();
await pause(100);
check(!ink.tableFreeze.snapshot() && !ink.tableFreeze.insets(table) && ink.snapshot() === source, "取消冻结后仍有残留");
load(source.replace("项目0", "新表"),saved);
await pause(80);
check(!ink.tableFreeze.snapshot(), "不同的表格继承了旧设置");
return true;
