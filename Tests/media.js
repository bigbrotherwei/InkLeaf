// Run inside the actual document window with the packaged editor.
const body = document.querySelector(".vditor-wysiwyg [contenteditable=true]");
const byID = id => document.getElementById(id);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (ok, message) => { if (!ok) throw new Error(message); };
const selectEnd = element => {
  body.focus();
  const range = document.createRange();
  range.selectNodeContents(element);
  range.collapse(false);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
};
const original = "表格前\n\n![样图](图%20片.png)\n\n表格后";
window.ink.load(original);
selectEnd(body.firstElementChild);
document.querySelector('.vditor-toolbar button[data-type="table"]').click();
check(byID("table-picker")?.open, "表格按钮未提供尺寸选择");
const grid = byID("table-grid"), picker = byID("table-picker");
grid.querySelector('[tabindex="0"]').dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowRight", bubbles:true}));
check(document.activeElement.dataset.cols === "4" && byID("table-size").textContent === "3 行 × 4 列",
  "按方向键未同步更新选中的表格尺寸");
picker.querySelector("[data-cancel]").click();
check(!picker.open && body.contains(getSelection().focusNode), "取消表格插入后没有回到正文插入点");
document.querySelector('.vditor-toolbar button[data-type="table"]').click();
byID("table-picker").querySelector('[data-rows="4"][data-cols="2"]').click();
const table = body.querySelector("table");
check(table?.rows.length === 4 && table.rows[0].cells.length === 2, "没有在光标位置插入 4 行 2 列表格");
check(body.firstElementChild.nextElementSibling === table, "表格插入位置错误");
selectEnd(table.rows[1].cells[0]);
table.rows[1].cells[0].dispatchEvent(new MouseEvent("click", {bubbles:true}));
await delay(320);
const action = name => document.querySelector('#table-edges [data-table-action="' + name + '"]');
function run(axis, command) {
  action(axis + "-select").click();
  action(axis + "-" + command).click();
}
const grip = action("row-select").getBoundingClientRect();
const cellRect = table.rows[1].cells[0].getBoundingClientRect();
check(grip.width > 0 && grip.left >= 0 && grip.right <= cellRect.left + 1 &&
  Math.abs((grip.top + grip.bottom - cellRect.top - cellRect.bottom) / 2) <= 2, "行把手未贴在当前行的左侧");
check(!document.querySelector('.vditor-panel[data-context="table"]')?.getClientRects().length, "点单元格就展开了高级工具");
run("col", "after");
check(table.rows[0].cells.length === 3, "右侧加列没有生效");
const continued = action("col-after");
check(continued.getClientRects().length && continued.getBoundingClientRect().height >= 29, "插入后未保留可连续操作的菜单");
continued.click();
check(table.rows[0].cells.length === 4, "连续添加第二列需要重选");
action("col-delete").click();
check(table.rows[0].cells.length === 3, "连续操作未以新列为目标");
selectEnd(table.rows[1].cells[0]);
table.rows[1].cells[0].dispatchEvent(new MouseEvent("click", {bubbles:true}));
await delay(320);
run('row', 'after');
check(table.rows.length === 5, "下方加行没有生效");
const image = body.querySelector("img");
image.click();
check(byID("image-settings")?.open, "点击图片没有打开设置");
byID("image-alt").value = "尺寸示例";
byID("image-width").value = "216";
byID("image-settings").querySelector('button[type="submit"]').click();
const saved = await window.ink.flush();
check(saved.includes('width="216"') && saved.includes("尺寸示例"), "图片宽度或说明没有写回 Markdown");
window.ink.load(saved);
check(body.querySelector('img[width="216"][alt="尺寸示例"]'), "重新打开后图片尺寸丢失");
check(body.querySelector("table").rows.length === 5 && body.querySelector("table").rows[0].cells.length === 3, "重新打开后表格尺寸丢失");
const loadedTable = body.querySelector("table");
const focusCell = async () => {
  const cell = loadedTable.rows[1].cells[0];
  selectEnd(cell);
  cell.dispatchEvent(new MouseEvent("click", {bubbles:true}));
  await delay(320);
};
await focusCell();
run('row', 'delete');
check(loadedTable.rows.length === 4, "删除当前行失败");
await focusCell();
run('col', 'delete');
check(loadedTable.rows[0].cells.length === 2, "删除当前列失败");
await focusCell();
action('col-select').click();
const settingsPanel = document.querySelector('.table-axis-menu');
check(settingsPanel.getClientRects().length && settingsPanel.querySelectorAll('[data-align-column]').length === 3 &&
  settingsPanel.querySelector('.ink-color-swatches button').getClientRects().length &&
  settingsPanel.querySelectorAll('input[type=number]').length === 2 &&
  !settingsPanel.querySelector('[data-table-action=settings], [data-table-action=fill]'), "行列操作、对齐、底色和尺寸应在同一个面板内直接可用");
const activeRect = loadedTable.rows[1].cells[0].getBoundingClientRect(), settingsRect = settingsPanel.getBoundingClientRect();
check(settingsRect.bottom <= activeRect.top || settingsRect.top >= activeRect.bottom ||
  settingsRect.right <= activeRect.left || settingsRect.left >= activeRect.right, "表格设置遮住正在编辑的单元格");
settingsPanel.querySelector('button[data-type=right]').click();
await delay(220);
const align = direction => settingsPanel.querySelector('button[data-type="' + direction + '"]');
check([...loadedTable.rows].every(row => row.cells[0].align === "right") && align('right').disabled &&
  align('right').getAttribute('aria-pressed') === 'true' && !align('left').disabled, "右对齐后置灰状态没有跟随所选列");
align('center').click();
check([...loadedTable.rows].every(row => row.cells[0].align === "center") &&
  align('center').disabled && !align('right').disabled, "连续切换居中后按钮状态或实际列对齐错误");
const rowCount = settingsPanel.querySelector('input[type=number]');
const lastCell = loadedTable.rows[3].cells[0];
lastCell.textContent = "保留末行";
rowCount.focus();
rowCount.value = "1";
rowCount.dispatchEvent(new Event("input", {bubbles:true}));
check(loadedTable.rows.length === 4, "输入两位数的过程中误删已有行");
rowCount.value = "12";
rowCount.dispatchEvent(new Event("change", {bubbles:true}));
check(loadedTable.rows.length === 12 && lastCell.isConnected && lastCell.textContent === "保留末行", "设置表格尺寸时丢失已有内容");
check(Math.abs(body.querySelector('img[width="216"]').getBoundingClientRect().width - 216) < 1,
  "正文没有按设定尺寸显示图片");

const inline = '图前 ![插图](图%20片.png "保留标题") 图后';
window.ink.load(inline);
const inlineImage = body.querySelector("img");
inlineImage.click();
byID("image-width").value = "120";
byID("image-settings").querySelector('button[type="submit"]').click();
inlineImage.scrollIntoView({block:"center"});
inlineImage.dispatchEvent(new PointerEvent("pointerover", {bubbles:true}));
const handle = byID("image-resize");
check(!handle.hidden && getComputedStyle(handle).position === "fixed", "图片边角没有缩放手柄");
// Synthetic pointer sequences have no OS pointer to capture.
handle.setPointerCapture = () => {};
const pointer = (type, x) => handle.dispatchEvent(new PointerEvent(type, {pointerId:1, clientX:x, bubbles:true, cancelable:true}));
pointer("pointerdown", 180);
pointer("pointermove", 230);
check(handle.dataset.size === "170 px", "拖动过程中没有按实际宽度预览");
pointer("pointerup", 230);
delete handle.setPointerCapture;
let resized = await window.ink.flush();
check(resized.includes('width="170"') && resized.includes("图前") && resized.includes("图后") &&
  resized.includes("保留标题") && resized.includes("图%20片.png"), "行内图片缩放影响了正文或图片属性");
window.ink.history("undo");
check((await window.ink.flush()).includes('width="120"'), "拖动缩放没有作为一次修改撤销");
window.ink.history("redo");
check((await window.ink.flush()).includes('width="170"'), "没有重做图片缩放");
window.ink.load(resized);
const restored = body.querySelector('img[width="170"]');
check(restored?.parentElement.textContent.includes("图后"), "重开后行内图片或周围文字丢失");
selectEnd(restored.parentElement);
document.execCommand("insertText", false, "继续写");
check((await window.ink.flush()).includes('width="170"') && body.innerText.includes("继续写"), "在缩放后的图片旁继续写作丢失尺寸或文字");
body.querySelector('img[width="170"]').click();
byID("image-width").value = "";
byID("image-settings").querySelector('button[type="submit"]').click();
const natural = await window.ink.flush();
check(natural.includes("![插图](") && !natural.includes("<img"), "恢复原始大小后没有还原 Markdown 图片");
window.ink.load(saved);

const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1sAAAAASUVORK5CYII="), c=>c.charCodeAt(0));
const data = new DataTransfer();
data.items.add(new File([png], "截图.png", {type:"image/png"}));
selectEnd(body.lastElementChild);
const event = new Event("paste", {bubbles:true, cancelable:true});
Object.defineProperty(event, "clipboardData", {value:data});
body.dispatchEvent(event);
const pasted = await window.ink.flush();
check(event.defaultPrevented && pasted.includes("data:image/png;base64,"), "粘贴后立即保存丢失图片");
const dest = body.lastElementChild.getBoundingClientRect();
const drop = new MouseEvent("drop", {bubbles:true, cancelable:true, clientX:dest.left+1, clientY:dest.top+1});
Object.defineProperty(drop, "dataTransfer", {value:data});
body.dispatchEvent(drop);
await window.ink.flush();
check(drop.defaultPrevented && body.querySelectorAll('img[src^="data:image/png"]').length === 2, "拖放图片失败");
// During dragover the platform can expose Files while keeping their MIME types private.
const over = new Event("dragover", {bubbles:true, cancelable:true});
Object.defineProperty(over, "dataTransfer", {value:{types:["Files"], items:[{kind:"file", type:""}]}});
body.dispatchEvent(over);
check(over.defaultPrevented, "未公开 MIME 类型的照片无法拖入普通正文");
window.ink.load("照片之前\n\n目标段落\n\n照片之后");
selectEnd(body.firstElementChild);
const target = body.children[1], at = target.getBoundingClientRect();
const fileDrop = new MouseEvent("drop", {bubbles:true, cancelable:true, clientX:at.left+2, clientY:at.top+8});
const photo = new DataTransfer();
photo.items.add(new File([png], "photo.PNG"));
Object.defineProperty(fileDrop, "dataTransfer", {value:photo});
target.dispatchEvent(fileDrop);
await window.ink.flush();
const photoInText = body.children[1].querySelector('img[src^="data:image/png;base64,"]');
check(fileDrop.defaultPrevented && photoInText && !body.firstElementChild.querySelector("img"), "照片没有落在鼠标所在的普通段落");
photoInText.setAttribute("width", "90");
const edge = photoInText.getBoundingClientRect();
check(edge.width === 90, "正文图片未按测试宽度显示");
handle.setPointerCapture = () => {};
photoInText.dispatchEvent(new PointerEvent("pointerdown", {pointerId:1, button:0, bubbles:true, cancelable:true,
  clientX:edge.right - 1, clientY:edge.top + edge.height / 2}));
pointer("pointermove", edge.right + 29);
pointer("pointerup", edge.right + 29);
delete handle.setPointerCapture;
check((await window.ink.flush()).includes('width="120"'), "直接拖动正文图片右侧边缘未能调整宽度");
return true;
