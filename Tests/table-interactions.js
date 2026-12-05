const body = document.querySelector('.vditor-wysiwyg [contenteditable=true]');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (ok, why) => { if (!ok) throw new Error(why); };
async function until(get, why) {
  const deadline = performance.now() + 2600;
  while (performance.now() < deadline) { if (get()) return; await pause(20); }
  throw new Error(typeof why === 'function' ? why() : why);
}
const sample = [
  '表格之前',
  '| 名称 | 类型 | 备注 |\n| :--- | :---: | ---: |\n| 甲 | **一二** | [保留](https://example.org) |\n| 乙 | 上行<br>下行 | 结束 |\n| 丙 | ' + '折'.repeat(160) + ' | 末格 |',
  '<!-- inkleaf-table-widths: 180,220,180 -->',
  '| 邻表 | 说明 |\n| --- | --- |\n| 不变 | **哨兵** |',
  '表格之后',
].join('\n\n');
const tables = () => [...body.querySelectorAll('table')];
const cell = (t, r, c) => tables()[t].rows[r].cells[c];
const selection = () => getSelection();
const active = () => {
  const node = selection().focusNode;
  return (node?.nodeType === 1 ? node : node?.parentElement)?.closest('td,th');
};
function focus(target, node = target.firstChild, offset = 0) {
  target.scrollIntoView({block:'center',inline:'center'});
  body.focus();
  selection().collapse(node,offset);
}
async function key(name) {
  const expected = name.split('+').at(-1);
  let received = false;
  const capture = event => { if (event.isTrusted && event.key === expected) received = true; };
  window.addEventListener('keydown',capture,true);
  try {
    await window.webkit.messageHandlers.tableTestInput.postMessage(name);
    await until(() => received, 'WebKit 未收到原生 ' + name);
  } finally { window.removeEventListener('keydown',capture,true); }
  await pause(40);
}
async function arrows(t, r, c, name, endRow, note, offset = 0) {
  const entry = cell(t,r,c);
  focus(entry, entry.firstChild, offset);
  await key(name);
  check(active() === cell(t,endRow,c), note + '，实际光标：' + (active()?.innerText ?? selection().focusNode?.textContent));
}
async function navigation() {
  window.ink.load(sample);
  await until(() => tables().length === 2, '未加载两张独立表格');
  await arrows(1,0,1,'ArrowUp',0,'第二张表的表头越界到了上一张表',1);
  await arrows(0,1,0,'ArrowUp',0,'向上未在同列进入表头');
  await arrows(0,0,2,'ArrowDown',1,'向下未在同列进入下一行');

  const multiline = cell(0,2,1);
  const caretLine = target => {
    const rect = selection().getRangeAt(0).getBoundingClientRect();
    check(rect.height > 0, '无法测量光标行');
    return rect.top - target.getBoundingClientRect().top;
  };
  async function stepLine(target, name, sign, context) {
    const before = caretLine(target);
    await key(name);
    check(active() === target, context + '离开了当前单元格');
    const moved = (caretLine(target) - before) * sign;
    const height = parseFloat(getComputedStyle(target).lineHeight);
    check(moved > height * .5 && moved < height * 1.5, context + '移动 ' + moved + ' 像素，行高 ' + height);
  }
  focus(multiline,multiline.firstChild,1);
  await stepLine(multiline,'ArrowDown',1,'手动换行向下');
  await stepLine(multiline,'ArrowUp',-1,'手动换行向上');
  await key('ArrowUp');
  check(active() === cell(0,1,1), '硬换行首行向上未进上方同列');
  focus(multiline,multiline.lastChild,1);
  await key('ArrowDown');
  check(active() === cell(0,3,1), '硬换行末行向下未进下方同列');
  const end = cell(0,3,2);
  focus(end);
  selection().setBaseAndExtent(end.firstChild,0,end.firstChild,2);
  await key('ArrowDown');
  check(selection().isCollapsed && active() === end, '表尾文字选区按向下越出了本表');

  const longLine = cell(0,3,1), text = longLine.firstChild;
  const glyph = document.createRange();
  function topOf(index) {
    glyph.setStart(text,index); glyph.setEnd(text,index+1);
    return glyph.getBoundingClientRect().top;
  }
  const firstTop = topOf(0);
  let second = 1;
  while (second < text.length && Math.abs(topOf(second) - firstTop) < 2) second++;
  check(second + 2 < text.length && !longLine.querySelector('br'), '长单元格未产生视觉折行');
  focus(longLine,text,second+2);
  await stepLine(longLine,'ArrowUp',-1,'软折行向上');
  await stepLine(longLine,'ArrowDown',1,'软折行向下');
  focus(longLine,text,4);
  await key('ArrowUp');
  check(active() === multiline, '软折行首行向上应移到上一格的末行');
  await key('ArrowDown');
  check(active() === longLine, '硬换行末行向下应回到长单元格');
  check(await window.ink.flush() === sample, '方向键改动了文档');

  const lengths = '| 第一列 | 说明 |\n| --- | --- |\n| 长 | 一二三四五六七八九 |\n| 短 | 短 |\n| 空 | |\n| 长 | 一二三四五六七八九 |';
  window.ink.load(lengths);
  const long = cell(0,1,1), last = cell(0,4,1);
  focus(long,long.firstChild,6);
  for (const row of [2,3,4]) {
    await key('ArrowDown');
    check(active() === cell(0,row,1), '跨越短格或空格时意外离开当前列');
  }
  check(selection().focusNode === last.firstChild && selection().focusOffset === 6,
    '跨过短格和空格后未恢复原光标横向位置，实际偏移 ' + selection().focusOffset);
  for (const row of [3,2,1]) {
    await key('ArrowUp');
    check(active() === cell(0,row,1), '向上跨越短格或空格时意外离开当前列');
  }
  check(selection().focusNode === long.firstChild && selection().focusOffset === 6,
    '反向移动后未恢复原光标横向位置');
  await key('ArrowDown');
  await click(cell(0,2,1));
  await key('ArrowDown'); await key('ArrowDown');
  check(selection().focusNode === last.firstChild && selection().focusOffset === 1,
    '在短格中点击后，方向键仍使用上一次的横向位置');

  const manyLines = Array.from({length:66}, (_, i) => '行' + i).join('<br>');
  window.ink.load('| 项目 | 内容 |\n| --- | --- |\n| 前一行 | ' + manyLines + ' |\n| 后一行 | 内容 |');
  const beforeTall = cell(0,1,0), belowTall = cell(0,2,0);
  focus(belowTall,belowTall.firstChild,2);
  await key('ArrowUp');
  const caretRect = selection().getRangeAt(0).getBoundingClientRect();
  const viewport = body.parentElement.getBoundingClientRect();
  check(active() === beforeTall && selection().focusOffset === 2 && caretRect.height &&
    caretRect.top >= viewport.top - 1 && caretRect.bottom <= viewport.bottom + 1,
    '跨入旁边有长内容的行时，插入点不可见或偏移错误：' +
    JSON.stringify([caretRect.top, viewport.top, viewport.bottom, selection().focusOffset]));
  const tallText = cell(0,1,1);
  focus(tallText,tallText.childNodes[60],1);
  body.scrollTop += selection().getRangeAt(0).getBoundingClientRect().bottom - viewport.bottom;
  for (let n = 31; n <= 35; n++) {
    await key('ArrowDown');
    const range = selection().getRangeAt(0).cloneRange(), at = range.getBoundingClientRect();
    range.setStart(tallText,0);
    const prefix = Array.from({length:n}, (_, i) => '行' + i).join('') + '行';
    check(active() === tallText && range.toString() === prefix && at.bottom <= viewport.bottom + 1,
      '向下越过可见区域时跳过了当前单元格的第 ' + n + ' 行');
  }

  const wideRow = value => '| ' + Array(10).fill(value).join(' | ') + ' |';
  window.ink.load([wideRow('表头'),wideRow('---'),wideRow('文字一二三四五六'),wideRow('短'),wideRow('文字一二三四五六')].join('\n'));
  const endColumn = cell(0,1,9);
  focus(endColumn,endColumn.firstChild,5);
  await key('ArrowDown'); await key('ArrowDown');
  const horizontal = selection().getRangeAt(0).getBoundingClientRect(), grid = tables()[0].getBoundingClientRect();
  check(active() === cell(0,3,9) && selection().focusOffset === 5 &&
    horizontal.left >= grid.left && horizontal.right <= grid.right,
    '横向滚动过的宽表中，连续向下失去了当前列的可见插入点');

  window.ink.load('| 名称 | 说明 |\n| --- | --- |\n| 甲 | 开始<br><br>结束 |\n| 乙 | 下一行 |');
  const blank = cell(0,1,1);
  focus(blank,blank.firstChild,1);
  await key('ArrowDown');
  check(active() === blank && selection().focusNode !== blank.lastChild, '跳过了单元格里的空白行');
  await key('ArrowDown');
  check(active() === blank && selection().focusNode === blank.lastChild && selection().focusOffset === 1,
    '经过单元格内空白行后没有回到对齐的文字位置');
}

async function leaveTable() {
  const grid = '| 名称 | 说明 |\n| --- | --- |\n| 首项 | 上行<br>末行 |';
  const neighborTable = '| 邻表 |\n| --- |\n| 保留 |';
  for (const following of ['下段正文', '## 后续标题', '> 引用正文', '- 列表项', neighborTable, '```c\nint x;\n```', '']) {
    const markdown = following ? grid + '\n\n' + following : grid;
    window.ink.load(markdown);
    const table = tables()[0], neighbor = table.nextElementSibling, end = cell(0,1,1);
    focus(end,end.firstChild,1);
    await key('ArrowDown');
    check(active() === end && selection().focusNode === end.lastChild, '末行单元格内的硬换行被跳过');
    await key('ArrowDown');
    const next = table.nextElementSibling;
    check(next && !active() && next.contains(selection().focusNode), '表格末行向下未进入紧随其后的可编辑行：' + following);
    if (neighbor?.matches('p,h2,blockquote,ul')) check(next === neighbor, '已有后续正文时插入了多余空行');
    else check(next !== neighbor && next.nextElementSibling === neighbor, '跳进了后面的表格或代码块');
    check(await window.ink.flush() === markdown, '仅向下移出表格就改动了 Markdown：' + following);
    if (!neighbor || neighbor.matches('table')) {
      focus(end,end.lastChild,1);
      await key('ArrowDown');
      check(table.nextElementSibling === next && next.contains(selection().focusNode), '反复移出表格增加了多余行');
      document.execCommand('insertText',false,'表后新段落');
      const value = await window.ink.flush();
      check(value.includes('末行 |\n\n表后新段落') && (!neighbor || value.includes('表后新段落\n\n| 邻表 |')),
        '移出表格后输入的正文没有保存在两块之间：' + value);
    }
  }
  window.ink.load(grid + '\n\n' + neighborTable);
  focus(cell(0,1,0));
  await key('ArrowDown');
  rememberSelection();
  window.ink.insertImage('插图.png','表后图');
  const savedImage = await window.ink.flush();
  check(/末行\s*\|\n\n!\[表后图\]\([^\n]+\)\n\n\|\s*邻表/.test(savedImage) &&
    !tables().some(table => table.querySelector('img')), '相邻表格之间插入的图片未保存为独立段落');

  window.ink.load(grid);
  const last = cell(0,1,1);
  focus(last,last.firstChild,1);
  await key('Shift+ArrowDown');
  check(!selection().isCollapsed && selection().anchorNode === last.firstChild &&
    body.children.length === 1, 'Shift+向下没有延伸文字选区');
}

function visiblePoint(node) {
  const rect = node.getBoundingClientRect();
  for (const x of [.5,.17,.83,.05,.95]) for (const y of [.5,.2,.8]) {
    const point = [rect.left + rect.width * x, rect.top + rect.height * y];
    if (node.contains(document.elementFromPoint(...point))) return point;
  }
}
// Record the trusted DOM hit as well as the AppKit input coordinates. A
// moving handle and a missing event otherwise produce the same failure.
function recordInput(types, accepted) {
  const events = new Map(), stop = new AbortController();
  for (const type of types) {
    window.addEventListener(type, event => {
      if (!event.isTrusted) return;
      const target = event.target.closest?.('[data-table-action]')?.dataset.tableAction || event.target.nodeName;
      events.set(type, type + '=' + target + '@' + event.clientX + ',' + event.clientY);
      accepted?.(event);
    }, {capture:true, signal:stop.signal});
  }
  return {summary:() => [...events.values()].join(' ') || '无原生事件', stop:() => stop.abort()};
}
async function click(node) {
  const point = visiblePoint(node);
  check(point, '窗口中的目标被挡住：' + node.outerHTML.slice(0,140));
  let trusted = false;
  const input = recordInput(['mousedown','mouseup','click'], event => {
    if (event.type === 'click' && node.contains(event.target)) trusted = true;
  });
  try {
    await window.webkit.messageHandlers.tableTestInput.postMessage(point);
    await until(() => trusted, () => '鼠标没有实际点中 ' + node.outerHTML.slice(0,100) +
      '，目标坐标 ' + point.map(Math.round) + '，实际 ' + input.summary());
  } finally { input.stop(); }
}
const button = action => [...document.querySelectorAll('[data-table-action="' + action + '"]')].find(b => b.getClientRects().length);
const colors = () => tables().flatMap(t => [...t.querySelectorAll('td, th')].map(td => getComputedStyle(td).backgroundColor));
const matrix = table => [...table.rows].map(row => [...row.cells].map(td => td.textContent));
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
// WKWebView can suppress unpressed AppKit mouseMoved in a background test
// window. Hit-test hover at the real coordinates; clicks/drags use AppKit.
function hoverAt(x, y) {
  const hit = document.elementFromPoint(x,y);
  check(hit, '表格把手悬停位置不在窗口内');
  hit.dispatchEvent(new PointerEvent('pointermove', {bubbles:true, pointerType:'mouse',
    isPrimary:true, clientX:x, clientY:y}));
}
async function gripVisibilityChecks() {
  window.ink.load(sample); await until(() => tables().length === 2, '悬停样稿未载入');
  const axes = ['row','col','table'];
  const shown = () => axes.filter(axis => {
    const node = button(axis + '-select');
    return node && getComputedStyle(node).visibility === 'visible' && getComputedStyle(node).opacity === '1';
  });
  const target = cell(0,1,1), table = tables()[0];
  target.scrollIntoView({block:'center',inline:'start'});
  const center = visiblePoint(target);
  await click(target); hoverAt(...center);
  check(!shown().length, '编辑格内文字时显示了三点把手');
  check(![...document.querySelectorAll('.table-edge-marks path')].some(path => path.getTotalLength() > 0),
    '编辑单元格时出现了整圈边缘标记');
  const grid = table.getBoundingClientRect(), box = target.getBoundingClientRect();
  const top = Math.max(grid.top, body.getBoundingClientRect().top + 17);
  for (const [axis, point] of [
    ['row',[grid.left+3,box.top+box.height/2]],
    ['col',[box.left+box.width/2,top+3]],
    ['table',[grid.left-7,top-8]]
  ]) {
    hoverAt(...point);
    check(same(shown(),[axis]), '靠近边缘没有只显示当前把手 ' + axis + ' ' + shown());
    const grip = button(axis+'-select'), hit = visiblePoint(grip);
    check(hit, '已显示的把手无法点击 ' + axis);
    hoverAt(...hit);
    check(same(shown(),[axis]), '移动到把手后消失 ' + axis);
    if (axis === 'table') {
      await click(grip);
      check(tableSelection.cells().length === table.querySelectorAll('th,td').length, '左上角把手没有选中整表');
      hoverAt(5,5);
      check(!shown().length && button('align-center'), '离开边缘时三点把手或选区菜单状态错误');
      await key('Escape');
    } else { hoverAt(...center); check(!shown().length,'移回单元格后把手没有收起'); }
  }
  focus(target);
  body.dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true}));
  check(document.activeElement === button('row-select') && shown().includes('row'), '键盘无法定位并显示行把手 '+JSON.stringify([active()?.textContent,document.activeElement?.outerHTML.slice(0,110),shown()]));
  await key('Escape');
}
async function select(t,r,c,axis) {
  const target = cell(t,r,c);
  target.scrollIntoView({block:'center',inline:'center'});
  await pause(80);
  if (!visiblePoint(target)) {
    const paragraph = body.querySelector(':scope > p');
    paragraph.scrollIntoView({block:'center'});
    await click(paragraph);
    await until(() => !button('row-select'), '点击表格外正文未收起单元格面板');
    target.scrollIntoView({block:'center',inline:'center'});
  }
  const name = axis + '-select';
  await click(target);
  // The previous panel may still be visible while Vditor rebuilds. A quick click
  // must act on the cell the user just clicked.
  await until(() => button(name), () => '表格面板缺少 ' + name + '，目标 ' + target.innerHTML.slice(0,60) +
    '，当前格 ' + active()?.innerHTML.slice(0,60) + '，面板 ' + document.querySelector('.vditor-wysiwyg .vditor-panel')?.outerHTML.slice(0,280));
  const initial = colors();
  const expected = tables().flatMap((table,i) => [...table.rows].flatMap((row,j) =>
    [...row.cells].map((_,k) => i === t && (axis === 'row' ? j === r : k === c))));
  await click(button(name));
  await until(() => button(name)?.getAttribute('aria-pressed') === 'true', '行/列按钮没有标示选中状态');
  const painted = colors().map((color,i) => color !== initial[i]);
  check(same(painted,expected), '高亮超出选区或不完整：' + name + ' 第 ' + (r+1) + ' 行、第 ' + (c+1) + ' 列。' + painted);
  const panel = document.querySelector('.vditor-wysiwyg .vditor-panel');
  if (panel.querySelector('[data-type=remove]')?.getClientRects().length || !button(axis + '-delete')) {
    failures.push('选中后整表删除仍可见，或缺少对应的删行/删列按钮');
  }
  return initial;
}
async function selectionChecks() {
  window.ink.load(sample);
  await until(() => tables().length === 2, '选区样稿未载入');
  const original = matrix(tables()[0]), neighbor = matrix(tables()[1]);
  const layout = table => [...table.rows[0].cells].map(td => [td.align, Math.round(td.getBoundingClientRect().width)]);
  const originalLayout = layout(tables()[0]);
  const middle = cell(0,1,1).querySelector('strong').firstChild;
  await click(cell(0,1,1));
  focus(cell(0,1,1), middle, 1);
  await click(button('row-select'));
  await key('Escape');
  check(selection().focusNode === middle && selection().focusOffset === 1, '取消选行没有回到原字符');
  const preserved = () => {
    check(same(matrix(tables()[1]),neighbor) && tables()[1].querySelector('strong')?.textContent === '哨兵', '相邻表格意外变化');
  };
  let stage = 0;
  async function restored() {
    stage++;
    await pause(330);
    const undo = document.querySelector('.vditor-toolbar button[data-type="undo"]');
    await click(undo);
    await until(() => tables().length === 2 && same(matrix(tables()[0]),original), () => '第 '+stage+' 次撤销未还原原表 '+JSON.stringify(matrix(tables()[0])).slice(0,220));
    check(cell(0,1,1).querySelector('strong')?.textContent === '一二' && cell(0,1,2).querySelector('a')?.href === 'https://example.org/', '撤销后行内格式或链接丢失');
    preserved();
  }
  // Click the actual edge handles and neighboring insertion controls.
  await select(0,1,1,'row');
  await click(button('row-before'));
  check(matrix(tables()[0]).length === original.length+1 && cell(0,2,0).textContent === original[1][0], '行把手上方插入没有保留原来的数据行');
  await restored();
  await select(0,0,1,'col');
  await click(button('col-after'));
  check(matrix(tables()[0])[0].length === original[0].length+1 && cell(0,0,3).textContent === original[0][2], '列把手右侧插入位置不对');
  await restored();
  const last = cell(0,3,2);
  last.scrollIntoView({block:'end',inline:'end'});
  await click(last);
  await until(() => button('col-append'), '表格右缘缺少追加列按钮');
  await click(button('col-append'));
  check(matrix(tables()[0]).every(row => row.length === 4), '表格右缘按钮没有追加一列');
  const added = active(), edge = tables()[0].getBoundingClientRect();
  check(added?.cellIndex === 3 && added.getBoundingClientRect().left < edge.right - 12, '新列没有获得可见的插入点');
  await restored();
  const end = cell(0,3,0);
  end.scrollIntoView({block:'center',inline:'nearest'});
  await click(end);
  await until(() => button('row-append'), '表格底部缺少追加行按钮');
  await click(button('row-append'));
  check(tables()[0].rows.length === original.length+1 && active()?.parentElement.rowIndex === original.length, '底部按钮未追加可编辑的新行');
  await restored();
  const initial = await select(0,1,0,'row');
  check(await window.ink.flush() === sample, '仅选择整行就改写了 Markdown');
  await key('Escape');
  check(same(colors(),initial) && same(matrix(tables()[0]),original), 'Escape 未无损取消选区');
  await select(0,3,2,'row');
  await key('Backspace');
  check(same(matrix(tables()[0]),original.slice(0,3)), '退格没有只删除所选最后一行');
  preserved();
  await restored();
  await select(0,2,2,'col');
  await key('Delete');
  check(same(matrix(tables()[0]),original.map(row => row.slice(0,2))), '向前 Delete 没有只删除所选最后一列');
  preserved();
  await restored();
  await select(0,0,0,'row');
  await click(button('row-delete'));
  check(same(matrix(tables()[0]),original.slice(1)) && [...tables()[0].rows[0].cells].every(c => c.tagName === 'TH'), '删除表头没有将首个数据行提升为表头');
  check(cell(0,0,1).querySelector('strong')?.textContent === '一二' && !!cell(0,0,2).querySelector('a'), '提升表头时丢失了格式或链接');
  check(same(layout(tables()[0]),originalLayout), '提升表头时对齐或手动列宽变化');
  const saved = await window.ink.flush();
  check(saved.includes('**一二**') && saved.includes('[保留](https://example.org)') &&
        saved.includes('inkleaf-table-widths: 180,220,180'), '删行后序列化丢失格式或手动宽度');
  preserved();
  await restored();
  await select(0,0,0,'col');
  await click(button('col-delete'));
  check(same(matrix(tables()[0]),original.map(row => row.slice(1))), '删列按钮误删了其他列');
  preserved();
  await restored();

  for (const [axis,markdown] of [
    ['row','| 仅有表头 | 标题 |\n| --- | --- |'],
    ['col','| 唯一列 |\n| --- |\n| 内容 |'],
  ]) {
    const isolated = markdown + '\n\n| 邻表 | 说明 |\n| --- | --- |\n| 不变 | **哨兵** |\n\n后文';
    window.ink.load(isolated);
    const first = matrix(tables()[0]);
    check(axis === 'row' ? first.length === 1 : first[0].length === 1, '测试样稿不是唯一行/列');
    await select(0,0,0,axis);
    await key('Backspace');
    check(tables().length === 1 && same(matrix(tables()[0]),neighbor) && body.innerText.includes('后文'), '删除唯一行/列后表格或相邻正文错误');
    await pause(330);
    await click(document.querySelector('.vditor-toolbar button[data-type="undo"]'));
    await until(() => tables().length === 2 && same(matrix(tables()[0]),first), '撤销删除唯一行/列失败');
  }
  window.ink.load(sample);
  await select(0,1,2,'col');
  await key('Escape');
}
async function dragSelectionChecks() {
  const fixture = [
    '项目跟踪',
    '| 项目 | 地区 | 状态 | 负责人 | 备注 |\n| --- | --- | --- | --- | --- |\n' +
      Array.from({length:5}, (_, i) => '| 项目' + i + ' | 北京 | 已审 | 小李 | 完成 |').join('\n'),
    '| 邻表 |\n| --- |\n| 保持 |'
  ].join('\n\n');
  const pointer = (phase, point) => window.webkit.messageHandlers.tableTestInput.postMessage({[phase]:point});
  for (const axis of ['row','col']) {
    window.ink.load(fixture);
    const isRow = axis === 'row', start = isRow ? 4 : 1, end = isRow ? 2 : 3;
    const target = i => isRow ? cell(0,i,1) : cell(0,1,i);
    const inside = (r,c) => (isRow ? r : c) >= Math.min(start,end) && (isRow ? r : c) <= Math.max(start,end);
    target(start).scrollIntoView({block:'center',inline:'center'});
    if (isRow) {
      const grid = tables()[0].getBoundingClientRect(), row = target(start).getBoundingClientRect();
      const edge = [grid.left - 8, row.top + row.height / 2];
      // Background WKWebView suppresses unpressed AppKit mouseMoved events.
      // Use the real hit target at the edge, then deliver the drag via AppKit.
      const hit = document.elementFromPoint(...edge);
      check(hit && !hit.closest('td,th'), '拖选入口应在表格左侧空隙');
      hoverAt(...edge);
      await until(() => button('row-select')?.contains(document.elementFromPoint(...edge)),
        '直接移入表格左侧时未显示目标行的拖选把手');
    } else await click(target(start));
    const grip = button(axis + '-select');
    const from = visiblePoint(grip);
    check(from, '表格拖选把手不可点击 ' + axis);
    const original = colors();
    const highlight = () => colors().map((color,i) => color !== original[i]);
    const expected = tables().flatMap((t,i) => [...t.rows].flatMap((row,r) => [...row.cells].map((_,c) => !i && inside(r,c))));
    const to = i => {
      const box = target(i).getBoundingClientRect();
      return isRow ? [from[0], box.top + box.height/2] : [box.left + box.width/2, from[1]];
    };
    const input = recordInput(['pointerdown','mousedown','pointermove','mousemove']);
    let pressed = false;
    try {
      await pointer('down', from);
      pressed = true;
      await pointer('move', to(isRow ? 1 : 4)); // Overshoot, then shrink the range without releasing.
      await pause(50);
      await pointer('move', to(end));
      await until(() => same(highlight(), expected), () => '拖动把手未实时高亮所选的三' + (isRow ? '行' : '列') +
        '，按下坐标 ' + from.map(Math.round) + '，实际 ' + input.summary() +
        '，高亮单元格 ' + highlight().flatMap((on,i) => on ? [i] : []));
    } finally {
      input.stop();
      if (pressed) await pointer('up', to(end));
    }
    const menu = document.querySelector('.table-axis-menu');
    await until(() => menu.getClientRects().length && same(highlight(), expected), '松开把手后多选丢失');
    const box = menu.getBoundingClientRect(), [x,y] = to(end);
    const gap = Math.hypot(Math.max(0, box.left-x, x-box.right), Math.max(0, box.top-y, y-box.bottom));
    check(gap > 0 && gap <= 14, axis + ' 拖选操作面板距离松手位置 ' + gap + 'px');
    let fill;
    if (isRow) {
      const swatch = [...menu.querySelectorAll('[data-color^="#"]')].find(item => item.getClientRects().length);
      fill = swatch.dataset.color;
      await click(swatch);
    } else {
      await click(document.querySelector('.vditor-toolbar button[data-type="bold"]'));
    }
    const formatted = tables().flatMap(t => [...t.querySelectorAll('th,td')].map(td =>
      isRow ? td.dataset.inkFill === fill : !!td.querySelector('strong')));
    check(same(formatted, expected), '格式没有精确应用到拖选范围：' + axis);
  }
}
const failures = [];
for (const run of [gripVisibilityChecks,dragSelectionChecks,navigation,leaveTable,selectionChecks]) {
  try { await run(); } catch (error) { failures.push(run.name + ' · ' + String(error)); }
}
if (failures.length) throw new Error(failures.join('；'));
return true;
