const body = editor.vditor.wysiwyg.element;
const native = message => window.webkit.messageHandlers.tableTestInput.postMessage(message);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (ok, why) => { if (!ok) throw Error(why); };
const fixture = ['| A | B | C | D | E |', '| --- | --- | --- | --- | --- |',
  ...[1,2,3,4].map(r => '| ' + [1,2,3,4,5].map(c => 'R'+r+'C'+c+'Text').join(' | ')+' |')].join('\n') +
  '\n\n<!-- inkleaf-table-widths: 85,85,100,100,85 -->\n\n' + '| 邻表 |\n| --- |\n| 原样 |';
const table = () => body.querySelector('table');
const cell = (r, c) => table().rows[r].cells[c-1];
const chosen = (r, c) => r >= 1 && r <= 3 && c >= 3 && c <= 4;
function cellPoint(el, offset) {
  const range = document.createRange(), text = el.firstChild;
  range.setStart(text, offset); range.setEnd(text, offset+1);
  const b = range.getBoundingClientRect(), point = [b.left+Math.min(1,b.width/3), b.top+b.height/2];
  check(el.contains(document.elementFromPoint(...point)), '矩形拖动的单元格被控件遮住 ' + el.textContent);
  return point;
}
async function drag(from, to) {
  await native({down:from});
  try {
    const step = [(from[0]+to[0])/2, (from[1]+to[1])/2];
    await native({move:step}); await pause(40);
    await native({move:to}); await pause(50);
  } finally { await native({up:to}); }
  await pause(60);
}
for (const reverse of [false,true]) {
  window.ink.load(fixture);
  await pause(230);
  let trusted = false;
  body.addEventListener('pointerdown', e => {trusted=e.isTrusted;}, {capture:true, once:true});
  const start = cellPoint(cell(1,3),1), end = cellPoint(cell(3,4),2);
  await drag(reverse ? end : start, reverse ? start : end);
  const menu = document.querySelector('.table-axis-menu[data-axis="rect"]');
  check(trusted && menu?.getClientRects().length, '鼠标跨格拖动没有形成矩形选区 · ' +
    JSON.stringify({reverse,trusted, selected:tableSelection.cells().length, text:getSelection().toString()}));
  const expected = [...table().rows].flatMap((row,r) => [...row.cells].filter((td,c) => chosen(r,c+1)));
  check(expected.length === 6 && expected.every((td,i) => tableSelection.cells()[i] === td) &&
    tableSelection.cells().length === 6, '矩形范围或反向拖选边界有误');
  const [x, y] = reverse ? start : end;
  const panel = menu.getBoundingClientRect(), frame = body.parentElement.getBoundingClientRect();
  const distance = Math.hypot(Math.max(0, panel.left-x, x-panel.right), Math.max(0, panel.top-y, y-panel.bottom));
  check(distance > 0 && distance <= 14, '矩形选区操作面板距离松手位置 ' + distance + 'px，反向拖选 ' + reverse);
  check(panel.left >= frame.left && panel.right <= frame.right && panel.top >= frame.top && panel.bottom <= frame.bottom,
    '矩形选区操作面板超出编辑区域');
  const clipboard = new DataTransfer();
  body.dispatchEvent(new ClipboardEvent('copy', {bubbles:true, cancelable:true, clipboardData:clipboard}));
  const tsv = [1,2,3].map(r=>'R'+r+'C3Text\tR'+r+'C4Text').join('\n');
  check(clipboard.getData('text/plain') === tsv, '矩形复制没有输出预期的三行两列');
  const swatch = [...menu.querySelectorAll('button[data-color^="#"]')].find(el=>el.getClientRects().length);
  const rect = swatch.getBoundingClientRect();
  const color = swatch.dataset.color;
  await native([rect.x+rect.width/2, rect.y+rect.height/2]); await pause(50);
  check([...table().rows].every((row,r)=>[...row.cells].every((td,c)=>(td.dataset.inkFill===color) === chosen(r,c+1))),
    '矩形填色超出六格或漏填');
  const beforeClear = await window.ink.flush();
  await native('Backspace'); await pause(150);
  check(table().rows.length === 5 && [...table().rows].every(row=>row.cells.length===5) &&
    [...table().rows].every((row,r)=>[...row.cells].every((td,c)=> r===0 || td.textContent.trim() ===
      (chosen(r,c+1) ? '' : 'R'+r+'C'+(c+1)+'Text'))) &&
    body.querySelectorAll('table')[1].rows[1].cells[0].textContent === '原样', '矩形清除应只清空选中六格的内容');
  window.ink.history('undo');
  check((await window.ink.flush()) === beforeClear, '一次撤销没有还原全部清空的内容及格式');
}
window.ink.load(fixture); await pause(250);
const before = [...table().rows].map(row => [...row.cells].map(td => getComputedStyle(td).backgroundColor));
await drag(cellPoint(cell(0,3),0), cellPoint(cell(2,4),2));
check([...table().rows].every((row,r) => [...row.cells].every((td,c) =>
  (before[r][c] !== getComputedStyle(td).backgroundColor) === (r <= 2 && c >= 2 && c <= 3))),
  '从表头拖入表身时，两列的表头与两个数据行应一起高亮');
window.ink.load(fixture); await pause(250);
const word = cell(2,3);
const startWord = cellPoint(word,1), endWord = cellPoint(word,5);
await native({doubleClick:startWord}); await pause(80);
check(getSelection().toString() === word.textContent && word.contains(getSelection().anchorNode),
  '双击未选择格内词语');
await drag(startWord, endWord);
check(!tableSelection.cells().length && word.contains(getSelection().anchorNode) && word.contains(getSelection().focusNode) &&
  getSelection().toString() === word.textContent.slice(1,5), "同格内拖动没有选中准确的文字 " + JSON.stringify([getSelection().toString(),getSelection().anchorOffset,getSelection().focusOffset,word.innerHTML,tableSelection.cells().length]));
await native(cellPoint(word,0)); await pause(40);
const adjacent = cell(3,4), endCell = cellPoint(adjacent,2);
await native({down:startWord});
try {
  await native({move:endWord}); await pause(50);
  check(getSelection().toString() === word.textContent.slice(1,5) && !document.body.classList.contains("ink-table-dragging"),
    "跨格前没有保留普通文本选区");
  await native({move:endCell}); await pause(60);
  const fill = getComputedStyle(word).backgroundColor;
  check(getSelection().isCollapsed && getComputedStyle(adjacent).backgroundColor === fill && fill !== getComputedStyle(cell(2,2)).backgroundColor,
    "鼠标经过别的单元格后文字选区未立即转换为矩形选区 " + JSON.stringify([getSelection().toString(),getComputedStyle(adjacent).backgroundColor,fill,document.body.className,getSelection().anchorNode?.nodeName,getSelection().focusNode?.nodeName]));
  await native({move:endWord}); await pause(50);
  check(getSelection().isCollapsed && getComputedStyle(adjacent).backgroundColor !== fill &&
    getComputedStyle(word).backgroundColor === fill, "拖回起点没有保留单格选区");
} finally { await native({up:endWord}); }
await pause(70);
check(tableSelection.cells().length === 1 && tableSelection.cells()[0] === word && getSelection().isCollapsed,
  "跨格后拖回起点松手没有保留整个单元格");
// A compatibility mousedown may arrive without a pointerdown. It must support
// both text selection and switching to rectangular selection independently.
window.addEventListener('pointerdown', e => e.stopImmediatePropagation(), {capture:true, once:true});
await drag(startWord, endWord);
check(!tableSelection.cells().length && getSelection().toString() === word.textContent.slice(1,5),
  "兼容鼠标事件没有完成单元格内文字选择");
window.addEventListener('pointerdown', e => e.stopImmediatePropagation(), {capture:true, once:true});
await drag(startWord, endCell);
check(tableSelection.cells().length === 4 && getSelection().isCollapsed, "兼容鼠标事件没有完成跨格矩形拖选");
await native(cellPoint(word,3)); await pause(60);
const caret = getSelection();
check(!tableSelection.cells().length && caret.isCollapsed && caret.anchorNode === word.firstChild && caret.anchorOffset === 3,
  '单击已选单元格未回到点击位置编辑');
check(document.execCommand('insertText',false,'新') && word.textContent === 'R2C新3Text', '单击单元格后不能在光标处输入');
await pause(250);
check((await window.ink.flush()).includes('R2C新3Text'), '单击输入的文字没有写入原单元格');
window.ink.load("| 内容 | 邻格 |\n| --- | --- |\n| 开头**粗体**跟进 | 保留 |"); await pause(180);
const richCell = cell(1,1);
function charPoint(text, offset) {
  const range = new Range();
  range.setStart(text, offset); range.setEnd(text, offset + 1);
  const rect = range.getBoundingClientRect();
  return [rect.left + Math.min(1, rect.width / 3), rect.top + rect.height / 2];
}
await drag(charPoint(richCell.firstChild,1), charPoint(richCell.lastChild,1));
check(getSelection().toString() === "头粗体跟" && !tableSelection.cells().length, "单格内跨粗体拖选的文字范围不对");
await native("Backspace"); await pause(120);
check(cell(1,1).textContent === "开进" && cell(1,2).textContent === "保留" &&
  (await window.ink.flush()).includes("开进"), "删除表格内选中的文字时误删了其它文字或相邻单元格");

window.ink.load(fixture + "\n\n表后正文"); await pause(200);
const neighbour = body.querySelectorAll("table")[1].rows[1].cells[0];
await drag(cellPoint(cell(4,1),1), cellPoint(neighbour,1));
check(!tableSelection.cells().some(el => neighbour.closest("table").contains(el)) &&
  !getSelection().toString().includes("原样") && !getSelection().toString().includes("邻表"),
  "直接向下拖出表格时选区串到了相邻表格 " + getSelection().toString());
for (const action of ['row-after', 'col-after', 'rect-clear']) {
  window.ink.load(fixture); await pause(180);
  // A reverse drag makes the focus cell the upper-left corner. Insertions
  // still belong below or to the right of the full selection.
  await drag(cellPoint(cell(3,4),1), cellPoint(cell(1,3),1));
  const before = await window.ink.flush();
  const control = document.querySelector('.table-axis-menu [data-table-action="' + action + '"]');
  const at = control.getBoundingClientRect(), point = [at.x+at.width/2, at.y+at.height/2];
  check(at.width && control.contains(document.elementFromPoint(...point)), '矩形选区操作不可点击 ' + action + ' '+
    JSON.stringify([point,tableSelection.cells().map(el=>el.textContent),document.elementFromPoint(...point)?.outerHTML.slice(0,150)]));
  await native(point); await pause(90);
  if (action === 'row-after') {
    check(table().rows.length === 6 && cell(4,1).textContent === '' && cell(5,1).textContent === 'R4C1Text',
      '反向拖选后新增行应位于选区下方');
  } else if (action === 'col-after') {
    check(table().rows[0].cells.length === 6 && cell(1,5).textContent === '' && cell(1,6).textContent === 'R1C5Text',
      '反向拖选后新增列应位于选区右边');
  } else {
    check(table().rows.length === 5 && [...table().rows].every((row,r) => row.cells.length === 5 &&
      [...row.cells].every((td,c) => !r || (td.textContent === '') === chosen(r,c+1))),
      '面板清空操作只应影响矩形选区内的内容');
  }
  window.ink.history('undo');
  check((await window.ink.flush()) === before, '矩形选区操作未能一次撤销 ' + action);
}
window.ink.load(fixture + '\n\n' + Array.from({length:40}, (_,i) => '段落 ' + i).join('\n\n'));
await pause(180);
const from = cellPoint(cell(1,2),1), drop = cellPoint(cell(4,3),4);
await drag(from, drop);
const pinned = document.querySelector('.table-axis-menu');
const initial = pinned.getBoundingClientRect(), oldScroll = body.scrollTop;
body.scrollTop += 35;
await pause(80);
const movement = body.scrollTop - oldScroll;
check(movement > 0 && Math.abs(pinned.getBoundingClientRect().top - initial.top + movement) <= 1,
  '滚动后操作面板没有跟随松手的单元格');
body.scrollTop += body.clientHeight;
await pause(80);
check(!pinned.getClientRects().length && tableSelection.cells().length === 8, '选区离开视口后面板悬浮在正文上或选区丢失');
body.scrollTop = oldScroll;
await pause(80);
check(pinned.getClientRects().length && Math.abs(pinned.getBoundingClientRect().top - initial.top) <= 1,
  '滚回选区后操作面板没有回到原位');
// A clipped starting cell can hide its entire neighbour. One move past the
// scrollport must keep scrolling even while the pointer stands still.
window.ink.load(fixture);
await pause(180);
const edgeGrid = table(), edgeStyle = document.createElement("style");
edgeStyle.textContent = "#editor .vditor-reset table[data-block] {width:218px}";
document.head.append(edgeStyle);
async function dragFromClippedCell(right) {
  tableSelection.reset();
  const limit = edgeGrid.scrollWidth - edgeGrid.clientWidth;
  edgeGrid.scrollLeft = right ? 0 : limit;
  const box = edgeGrid.getBoundingClientRect(), x = right ? box.right - 1 : box.left + 1;
  const row = edgeGrid.rows[1], start = [...row.cells].find(td => {
    const rect = td.getBoundingClientRect(); return rect.left < x && rect.right > x;
  });
  const clip = start.getBoundingClientRect(), y = clip.top + clip.height / 2;
  const press = [(Math.max(clip.left, box.left) + Math.min(clip.right, box.right)) / 2, y];
  const outside = [right ? box.right + 8 : box.left - 8, y], destination = right ? limit : 0;
  let interrupted = false;
  const onBlur = () => { interrupted = true; };
  window.addEventListener("blur", onBlur);
  try {
    await native({down:press});
    try {
      await native({move:outside});
      for (let tick = 0; !interrupted && tick < 120 && Math.abs(edgeGrid.scrollLeft - destination) > 1; tick++) await pause(25);
    } finally { await native({up:outside}); }
  } finally { window.removeEventListener("blur", onBlur); }
  if (interrupted) return false;
  const end = row.cells[right ? row.cells.length - 1 : 0];
  const selected = tableSelection.cells(), unchanged = await window.ink.flush() === fixture;
  check(Math.abs(edgeGrid.scrollLeft - destination) <= 1 && selected.includes(start) && selected.includes(end) && unchanged,
    "截断的边缘单元格无法拖选到屏外已有列 " + JSON.stringify({right, destination, offset:edgeGrid.scrollLeft,
      selected:selected.map(cell => cell.cellIndex), start:start.cellIndex, end:end.cellIndex, unchanged}));
  return true;
}
try {
  for (const right of [true, false]) {
    // Switching away from the test window correctly cancels a held drag.
    // Only retry if macOS actually took window focus during the gesture.
    let completed = false;
    for (let attempt = 0; !completed && attempt < 3; attempt++) completed = await dragFromClippedCell(right);
    check(completed, "系统持续打断鼠标拖动，无法验证表格边缘选区");
  }
} finally { tableSelection.reset(); edgeStyle.remove(); }
return true;
