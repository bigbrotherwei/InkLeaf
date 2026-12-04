const check = (condition, message) => { if (!condition) throw Error(message); };
const body = editor.vditor.wysiwyg.element;
const padding = Array.from({length: 60}, (_, i) => '正文样例 ' + i).join('\n\n');
const md = '# 章节\n\n临时**函数**名 和 临时函数名' +
  '\n\n| 项目 |\n| --- |\n| 临时函数名 |\n\n```cpp\nint 临时函数名() { return 0; }\n```\n\n' + padding;
window.ink.load(md);
await new Promise(r => setTimeout(r, 260));
const paragraph = body.lastElementChild;
body.focus();
getSelection().collapse(paragraph.firstChild, 2);
paragraph.scrollIntoView({block:'end'});
const top = body.scrollTop;
window.ink.find.open(true);
const bar = document.querySelector('#document-find');
const query = bar.querySelector('[name=query]'), replacement = bar.querySelector('[name=replacement]');
const click = name => bar.querySelector('[data-find="' + name + '"]').click();
const type = (input, value) => { input.value = value; input.dispatchEvent(new Event('input', {bubbles:true})); };
const count = () => bar.querySelector('output').textContent;
type(query, '临时函数名');
check(count() === '1 / 4', '查找没有覆盖正文、跨格式、表格及代码，或重复了代码预览：' + count());
click('next'); click('previous');
check(count() === '1 / 4', '前后定位不正确');
click('previous');
check(count() === '4 / 4', '向前循环定位不正确');
type(replacement, 'Run');
click('replace');
check(count().endsWith('/ 3') && body.querySelector('.vditor-wysiwyg__pre > code').textContent.includes('Run()'),
      '单项替换没有更新代码源');
await new Promise(r => setTimeout(r, 260));
check(body.querySelector('.vditor-wysiwyg__preview > code').textContent.includes('Run()'), '代码预览没有随替换更新');
click('all');
check(!body.querySelector('td').textContent.includes('临时') && body.querySelector('td').textContent === 'Run', '替换全部漏了表格');
check(body.querySelector('p').textContent === 'Run 和 Run', '替换全部漏了跨格式正文');
const saved = await window.ink.flush();
check(!saved.includes('临时') && saved.includes('int Run()'), '替换结果没有写入文件');
query.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true,cancelable:true}));
check(bar.hidden && Math.abs(body.scrollTop-top) <= 1 && getSelection().focusNode === paragraph.firstChild &&
  getSelection().focusOffset === 2, '退出查找未恢复原阅读位置和光标');
window.ink.history('undo');
check(body.querySelector('td').textContent === '临时函数名' && body.querySelector('p').textContent.includes('临时函数名') &&
  body.querySelector('.vditor-wysiwyg__pre code').textContent.includes('Run()'), '替换全部未作为一步撤销');
window.ink.history('undo');
check(body.querySelector('.vditor-wysiwyg__pre code').textContent.includes('临时函数名()'), '单项替换无法撤销');
window.ink.history('redo');
window.ink.history('redo');
check((await window.ink.flush()) === saved, '重做没有恢复替换结果');
window.ink.load(md);
window.ink.find.open();
type(query, '正文样例');
check(count() === '1 / 60', '重新打开后查找缓存没有更新');
click('close');
check((await window.ink.flush()) === md, '单纯查找改变了 Markdown');
window.ink.load('**Run** [Run](https://example.org/Run) &amp;');
window.ink.find.open(true);
type(query, 'run'); type(replacement, 'runMore');
check(count() === '1 / 2', '链接地址被当成显示文字或未忽略大小写');
click('replace');
check(count() === '2 / 2', '替换文字包含查找词时没有前进到下一项');
click('replace');
type(query, '&'); type(replacement, '和'); click('replace');
const inline = await window.ink.flush();
check(inline.includes('**runMore**') && inline.includes('[runMore](https://example.org/Run)') &&
  !inline.includes('&amp;') && inline.includes('和'), '替换丢失粗体、链接地址或未写入 HTML 实体');
click('close');

// Literal punctuation in a cell must survive reopening a pipe table.
const literalCell = String.raw`left|right \path **literal** [x] <tag> &amp;`;
window.ink.load('| 内容 | 邻格 |\n| --- | --- |\n| 前 **abc** 后 | 保留 |');
window.ink.find.open(true);
type(query, 'abc'); type(replacement, literalCell); click('replace'); click('close');
const literalMD = await window.ink.flush();
window.ink.load(literalMD);
const literalRow = body.querySelector('tbody tr');
check(literalRow.cells.length === 2 && literalRow.cells[1].textContent === '保留' &&
  tableClipboardText(literalRow.cells[0]) === '前 ' + literalCell + ' 后' &&
  tableClipboardText(literalRow.cells[0].querySelector('strong')) === literalCell,
  '表格替换字面符号后重开丢失列或文本格式：' + literalMD);

const special = "# **label** [go](url) " + String.raw`a\|b` + " a`b &amp;";
window.ink.load('abc\n\n| 代码 | 邻格 |\n| --- | --- |\n| `abc` | 保留 |\n\n~~~txt\nabc\n~~~');
window.ink.find.open(true); type(query, 'abc'); type(replacement, special); click('all'); click('close');
const literalCode = await window.ink.flush(); window.ink.load(literalCode);
const plainP = body.querySelector('p'), codeRow = body.querySelector('tbody tr');
check(body.firstElementChild === plainP && tableClipboardText(plainP) === special && !plainP.querySelector('strong,a') &&
  codeRow.cells.length === 2 && codeRow.cells[1].textContent === '保留' &&
  codeRow.cells[0].querySelector('code[data-marker]')?.textContent.replace(/\u200b/g, '') === special &&
  body.querySelector('[data-type="code-block"] pre:first-child > code').textContent.trimEnd() === special,
  '查找替换的字面文本在正文、行内代码或围栏中改变含义：' + literalCode);
window.ink.load('| 字段 |\n| --- |\n| abc |');
window.ink.find.open(true); type(query, 'abc'); type(replacement, '   '); click('replace');
type(query, ' '); type(replacement, 'X'); click('replace'); click('close');
const singleSpace = await window.ink.flush(); window.ink.load(singleSpace);
check(tableClipboardText(body.querySelector('td')) === 'X  ', '替换实体里的一个空格误删其余字符');
return true;
