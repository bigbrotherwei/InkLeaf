const rich = editor.vditor.wysiwyg.element;
const fixture = [
  '| 姓名 | 地区 | 状态 |\n| --- | --- | --- |\n| 甲 | 东 | 完成 |\n| 乙 | 北 | 等待 |\n| 丙 | 西 | 完成 |',
  '<!-- inkleaf-table-widths: 165,180,175 -->',
  '| 邻表 |\n| --- |\n| 保持 |'
].join('\n\n') + '\n';
const pause = ms => new Promise(r => setTimeout(r, ms));
const check = (value, why) => { if (!value) throw Error(why); };
const tables = () => rich.querySelectorAll('table'), table = () => tables()[0];
const button = action => document.querySelector('#table-edges [data-table-action="' + action + '"]');
function grip(r, c, axis, modifiers = {}) {
  const td = table().rows[r].cells[c], box = td.getBoundingClientRect();
  td.dispatchEvent(new PointerEvent('pointermove', {bubbles:true, clientX:box.left+10, clientY:box.top+10}));
  const control = button(axis + '-select');
  check(control.getClientRects().length, '未出现行列手柄');
  control.dispatchEvent(new MouseEvent('click', {bubbles:true, ...modifiers}));
}
function pickFill(color) {
  const popup = document.querySelector('.table-axis-menu');
  check(!popup.hidden && popup.querySelector('.ink-color-swatches').getClientRects().length &&
    document.getElementById('ink-color-picker').hidden, '背景色块应直接显示在选区面板内');
  const visibleSwatch = () => [...popup.querySelectorAll('button[data-color="' + color + '"]')]
    .find(button => button.getClientRects().length);
  if (!visibleSwatch() && !popup.querySelector('.ink-color-hex').getClientRects().length) {
    popup.querySelector('.ink-color-more').click();
  }
  const swatch = visibleSwatch();
  if (swatch) swatch.click();
  else {
    const hex = popup.querySelector('.ink-color-hex');
    check(hex.getClientRects().length, '更多颜色没有提供自定义颜色');
    hex.focus(); hex.value = color; hex.dispatchEvent(new Event('input', {bubbles:true}));
    popup.querySelector('.ink-color-apply').click();
  }
}
function checkFills(expect, reason) {
  for (const row of table().rows) for (const td of row.cells) {
    check((td.dataset.inkFill || '') === expect(row.rowIndex, td.cellIndex), reason + ' @ ' + row.rowIndex + ',' + td.cellIndex);
  }
  check(!tables()[1].querySelector('[data-ink-fill]'), '邻表被意外填色');
}
const rowColor = '#dce9ff', colColor = '#172941';
function checkGrid(cell) {
  const style = getComputedStyle(cell);
  const components = value => value.match(/[\d.]+/g).map(Number);
  const fill = components(style.backgroundColor);
  const luminance = rgb => rgb.slice(0, 3).reduce((sum, value, i) => {
    const v = value / 255;
    return sum + [.2126, .7152, .0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  }, 0);
  const contrast = (a,b) => (Math.max(a,b) + .05) / (Math.min(a,b) + .05);
  const selected = getComputedStyle(cell, '::selection');
  check(contrast(luminance(components(selected.color)), luminance(components(selected.backgroundColor))) >= 4.5,
    '格内选中文字的前景和底色不易区分');
  check(contrast(luminance(components(style.caretColor)), luminance(fill)) >= 3,
    '当前填色上难以看见插入光标');
  const sides = ['Right', 'Bottom'];
  if (!cell.cellIndex) sides.push('Left');
  if (!cell.parentElement.rowIndex) sides.push('Top');
  for (const side of sides) {
    const stroke = components(style['border' + side + 'Color']), alpha = stroke[3] ?? 1;
    const line = luminance(fill.map((v, i) => stroke[i] * alpha + v * (1 - alpha))), bg = luminance(fill);
    check(style['border' + side + 'Width'] === '1px' && style['border' + side + 'Style'] === 'solid' &&
      contrast(line, bg) >= 1.45, '填色后格线不清晰：' + side + ' ' + cell.dataset.inkFill);
  }
  check(style.outlineStyle === 'none', '选区描边盖住了实际表格边线');
}
const rows = r => r === 1 || r === 2 ? rowColor : '';
const columns = (r,c) => c === 0 || c === 2 ? colColor : rows(r);
window.ink.load(fixture);
await pause(80);
table().scrollIntoView({block:'center'});
check([table().rows[0], table().rows[1]].every(row => getComputedStyle(row.cells[0], '::after').content === 'none'),
  '首格有行内占位，WebKit 会把插入光标绘制为整行高度');
grip(3, 0, 'row');
const menu = document.querySelector('.table-axis-menu');
const rowBox = table().rows[3].getBoundingClientRect(), menuBox = menu.getBoundingClientRect();
check(Math.min(Math.abs(rowBox.top - menuBox.bottom), Math.abs(rowBox.bottom - menuBox.top)) <= 6,
  '行操作菜单应该靠近选中的行');
grip(1, 1, 'table');
check(button('table-select').getAttribute('aria-pressed') === 'true', '左上角没有选中整表');
pickFill(rowColor);
checkFills(() => rowColor, '整表填色');
pickFill('');
grip(1,1,'row'); grip(2,1,'row',{shiftKey:true});
pickFill(rowColor);
checkFills(rows, 'Shift 连选两行填色');
check(getComputedStyle(table().rows[2].cells[0]).backgroundColor === 'rgb(220, 233, 255)', '选中时看不到实际背景色');
checkGrid(table().rows[1].cells[0]);
grip(2,0,'col'); grip(2,2,'col',{metaKey:true});
pickFill(colColor);
checkFills(columns, '⌘ 间隔选列与自选颜色');
check(getComputedStyle(table().rows[2].cells[2]).color === 'rgb(255, 255, 255)', '深底未配浅色文字');
checkGrid(table().rows[0].cells[0]);
window.ink.history('undo'); checkFills(rows, '一次撤销跨列填色');
window.ink.history('redo'); checkFills(columns, '一次重做跨列填色');
const saved = await window.ink.flush();
check(saved.includes('| 姓名 | 地区 | 状态 |') && saved.includes('<!-- inkleaf-table-widths: 165,180,175 -->') &&
  saved.includes('<!-- inkleaf-table-fills:'), '没有同时保存普通管道表、列宽和单元格底色');
window.ink.load(saved);
checkFills(columns, '保存回读');
checkGrid(table().rows[2].cells[1]);
check(!rich.innerText.includes('inkleaf-table-'), '样式注释显示在正文里');
const td = table().rows[1].cells[1];
rich.focus(); getSelection().collapse(td.firstChild, td.firstChild.length);
document.execCommand('insertText', false, '部');
await pause(320);
checkFills(columns, '输入后保留格子底色');
check(getComputedStyle(table().rows[1].cells[1]).backgroundColor === 'rgb(220, 233, 255)', '输入后颜色不可见');
grip(0,0,'row'); button('row-before').click();
check(table().rows[0].cells[0].textContent === '' && !table().rows[0].cells[0].dataset.inkFill &&
  table().rows[1].cells[0].textContent === '姓名' && table().rows[1].cells[0].dataset.inkFill === colColor, '插入新表头后颜色未跟随原内容');
grip(0,0,'row'); button('row-delete').click();
checkFills(columns, '表头提升保留单元格底色');
grip(1,0,'col'); grip(1,2,'col',{metaKey:true}); grip(1,0,'col',{metaKey:true});
pickFill('');
checkFills((r,c) => c === 2 ? '' : columns(r,c), '⌘ 取消其中一列仅清除余下目标');
window.ink.load(saved);
grip(1,0,'row');
const target = table().rows[3].cells[1];
target.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, cancelable:true, button:0, metaKey:true}));
target.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, metaKey:true}));
button('row-delete').click();
check(table().rows.length === 2 && table().rows[1].cells[0].textContent === '乙', '间隔多行删除范围有误');
window.ink.load(fixture.replace('<!-- inkleaf-table-widths: 165,180,175 -->\n\n', ''));
grip(0,0,'col'); pickFill(rowColor);
const fillOnly = await window.ink.flush();
check(fillOnly.includes('inkleaf-table-fills:') && !fillOnly.includes('inkleaf-table-widths:'), '仅填色生成了无关列宽数据');
window.ink.load(fillOnly);
checkFills((r,c) => c === 0 ? rowColor : '', '纯填色表重新打开');
grip(0,0,'col'); pickFill('');
check(!(await window.ink.flush()).includes('inkleaf-table-'), '清空所有填色后残留样式注释');
window.ink.load(fixture);
grip(0, 0, 'col'); pickFill('#e6ebf1');
checkGrid(table().rows[0].cells[0]);
window.ink.load(fixture.replace('| --- | --- | --- |', '| :--- | :---: | ---: |'));
await pause(80);
grip(1, 0, 'col'); grip(1, 2, 'col', {metaKey:true});
const panel = menu;
const align = id => panel.querySelector('[data-align-column][data-type="' + id + '"]');
check(![...panel.querySelectorAll('[data-align-column]')].some(item => item.disabled), '所选列混合对齐时应允许选择任意对齐');
align('right').click();
check(align('right').disabled && [...table().rows].every(row => row.cells[0].align === 'right' &&
  row.cells[2].align === 'right' && row.cells[1].align === 'center'), '必须将对齐应用于所选列并保留其他列');
const aligned = await window.ink.flush();
window.ink.load(aligned);
check(table().rows[0].cells[0].align === 'right', '保存回读后列对齐丢失');
grip(0, 0, 'table');
align('center').click();
check(align('center').disabled && [...table().querySelectorAll('td,th')].every(cell => cell.align === 'center'),
  '整表对齐应更新每一列并选中当前对齐方式');
// A pipe table can mix column defaults with exceptions on selected rows.
const input = fixture.replace('| --- | --- | --- |', '| :--- | ---: | :---: |')
  .replace('<!-- inkleaf-table-widths: 165,180,175 -->', '<!-- inkleaf-table-widths: 165,180,175 -->\n\n<!-- inkleaf-table-fills: 1.0=#dce9ff -->');
function rowAlignments() {
  return [...table().rows].map(row => [...row.cells].map(cell => {
    const value = getComputedStyle(cell).textAlign.replace('-webkit-', '');
    return value === 'start' ? 'left' : value;
  }).join(','));
}
const defaults = 'left,right,center', centered = 'center,center,center', right = 'right,right,right';
window.ink.load(input);
await pause(80);
grip(1,0,'row'); grip(3,2,'row',{metaKey:true});
const alignRow = dir => menu.querySelector('[data-align-column][data-type="' + dir + '"]');
check(!['left','center','right'].some(id => alignRow(id).disabled), '不同行内含有多种对齐方式时不能置灰');
alignRow('center').click();
check(rowAlignments().join('/') === [defaults,centered,defaults,centered].join('/'), '居中应只影响所选两行的所有单元格');
check(alignRow('center').disabled && !alignRow('right').disabled, '行居中后按钮状态错误');
alignRow('right').click();
check(rowAlignments().join('/') === [defaults,right,defaults,right].join('/'), '行右对齐影响了选区以外的格子');
const customRows = await window.ink.flush();
check(customRows.includes('inkleaf-table-widths: 165,180,175') && customRows.includes('1.0=#dce9ff'), '行对齐丢失列宽或填色');
window.ink.history('undo');
check(rowAlignments().join('/') === [defaults,centered,defaults,centered].join('/'), '行对齐撤销后显示错误');
window.ink.history('redo');
window.ink.load(await window.ink.flush());
check(rowAlignments().join('/') === [defaults,right,defaults,right].join('/') && tables()[1].rows[1].cells[0].textContent === '保持', '重新打开或重做后行对齐丢失');
grip(0,0,'row');
alignRow('center').click();
window.ink.load(await window.ink.flush());
check(rowAlignments().join('/') === [centered,right,defaults,right].join('/'), '只对齐表头时影响其他行的默认对齐');
grip(1,0,'col'); alignRow('left').click();
check([...table().rows].every(row => !row.cells[0].dataset.inkAlign && row.cells[0].align === 'left'), '整列设置应覆盖该列的行例外');
grip(1,0,'table'); alignRow('left').click();
const resetAlign = await window.ink.flush();
check(!resetAlign.includes('inkleaf-table-align:') && resetAlign.includes('inkleaf-table-fills:'),
  '整表恢复左对齐应只清除对齐例外');
return true;
