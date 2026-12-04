const body = editor.vditor.wysiwyg.element;
const assert = (ok, message) => { if (!ok) throw Error(message); };
const source = [
  '| 甲 | 乙 |', '| --- | --- |', '| [链接](https://example.org) | **旧粗体**后缀 |', '| 戊 | 己 |', '',
  '<!-- inkleaf-table-widths: 175,215 -->', '', '<!-- inkleaf-table-fills: 1.0=#dce9ff -->', '',
  '| 邻表 |', '| --- |', '| 独立单元 |', ''
].join('\n');
const table = () => body.querySelector('table');
const cells = () => [...table().querySelectorAll('th,td')];
const edges = document.querySelector('#table-edges');
function select(axis, row, col) {
  const cell = table().rows[row].cells[col];
  const r = cell.getBoundingClientRect();
  cell.dispatchEvent(new PointerEvent('pointermove', {bubbles:true,clientX:r.x+4,clientY:r.y+4}));
  const grip = edges.querySelector('[data-table-action="' + axis + '-select"]');
  assert(grip && !grip.hidden, '没有显示表格选区按钮 ' + axis);
  grip.click();
}
function clickFormat(type) {
  const btn = editor.vditor.toolbar.element.querySelector('[data-type="' + type + '"]');
  for (const evt of ['pointerdown','mousedown','click']) {
    btn.dispatchEvent(new (evt === 'pointerdown' ? PointerEvent : MouseEvent)(evt, {bubbles:true,cancelable:true}));
  }
}
window.ink.load(source);
await new Promise(resolve => setTimeout(resolve, 70));
const originalText = cells().map(c => c.textContent).join('/');
select('table', 1, 0);
clickFormat('bold');
assert(cells().every(cell => cell.querySelector('strong')?.textContent === cell.textContent), '整表未统一加粗');
assert(body.querySelectorAll('table')[1].querySelector('strong') === null, '整表加粗误改旁表');
const bold = await window.ink.flush();
assert(bold.includes('https://example.org') && bold.includes('inkleaf-table-widths: 175,215') &&
  bold.includes('inkleaf-table-fills: 1.0=#dce9ff'), '整表改格式丢失链接、列宽或背景');
window.ink.history('undo');
assert(await window.ink.flush() === source, '整表加粗无法一次撤销');
window.ink.history('redo');
assert(await window.ink.flush() === bold, '整表加粗无法重做');
window.ink.load(bold);
assert(cells().every(c => c.querySelector('strong')?.textContent === c.textContent) &&
  cells().map(c => c.textContent).join('/') === originalText && table().querySelector('a[href="https://example.org"]'),
  '重开后文字、链接或整表粗体错误');
select('col', 1, 0);
clickFormat('italic');
assert([...table().rows].every(row => row.cells[0].querySelector('em') && !row.cells[1].querySelector('em')), '斜体超出指定列');
clickFormat('text-color');
const picker = document.getElementById('ink-color-picker');
assert(!picker.hidden, '列选区不能打开文字颜色');
picker.querySelector('[data-color="#245db5"]').click();
assert([...table().rows].every(row => row.cells[0].querySelector('[data-ink-color="#245db5"]') &&
  !row.cells[1].querySelector('[data-ink-color]')), '给列设置文字颜色出错');
const styled = await window.ink.flush();
window.ink.history('undo');
assert(!table().querySelector('[data-ink-color]') && table().querySelector('em'), '列字色的撤销没有独立记录');
window.ink.load(styled);
select('row', 2, 0);
clickFormat('strike');
clickFormat('inline-code');
assert([...table().rows[2].cells].every(c => c.querySelector('s,del') && c.querySelector('code')) &&
  !table().rows[1].querySelector('s,del,code'), '行格式超出所选行');
const withCode = await window.ink.flush();
window.ink.load(withCode);
assert([...table().rows[2].cells].every(c => c.querySelector('s,del') && c.querySelector('code')) &&
  table().querySelector('a[href="https://example.org"]') && table().querySelector('[data-ink-color="#245db5"]'),
  '重开后表格的代码、删除线或已有格式丢失');
select('row', 2, 0);
clickFormat('inline-code');
assert(!table().rows[2].querySelector('code'), '再次设置行内代码不能还原');
return true;
