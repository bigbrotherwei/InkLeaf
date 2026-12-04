const body = editor.vditor.wysiwyg.element;
const words = '窗口宽度测试 '.repeat(10).trimEnd();
const identifier = 'z'.repeat(96);
if (phase === 'fixture') {
  return [
    '## 起始' + '窗口宽度'.repeat(7) + '终点',
    '起始 **粗体** [链接](https://example.org) ' + words + '正文终点',
    '> 起始 ' + words + '引用终点',
    '- 起始 ' + words + '列表终点',
    '起始 `' + identifier + '` 行内终点',
    '| 名称 | 内容 |\n| --- | --- |\n| 示例 | 起始 ' + '列宽测试 '.repeat(6) + '表格终点<br>表格另起 |',
    '```js\nconst ' + identifier + ' = 5;\n    next();\n\n```',
    '短句',
    '手动首行\n手动次行',
    '另起首行  \n另起次行'
  ].join('\n\n') + '\n';
}

const paragraphs = body.querySelectorAll(':scope > p');
const prose = paragraphs[0];
function glyph(block, token, tail = false) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode, i = node.data.indexOf(token);
    if (i < 0) continue;
    const range = document.createRange(), offset = i + (tail ? token.length-1 : 0);
    range.setStart(node, offset);
    range.setEnd(node, offset+1);
    return range;
  }
  throw Error('找不到排版测试文字 ' + token);
}
if (phase === 'edit') {
  body.focus();
  const end = glyph(prose, '正文终点', true);
  getSelection().collapse(end.endContainer, end.endOffset);
  return document.execCommand('insertText', false, '续写');
}
if (phase === 'reopened') {
  return prose.textContent.endsWith('正文终点续写') && !!prose.querySelector('strong') && !!prose.querySelector('a');
}

const tableCell = body.querySelector('tbody td:last-child');
const code = [...body.querySelectorAll('[data-type="code-block"] pre > code')].find(node => node.getClientRects().length);
const inlineCode = paragraphs[1].querySelector('code');
const short = [...paragraphs].find(p => p.textContent === '短句');
function y(block, word, tail = false) {
  return glyph(block, word, tail).getBoundingClientRect().top;
}
for (const [el, a, b] of [
  [body.querySelector('h2'),'起始','终点'], [prose,'起始','正文终点'],
  [body.querySelector('blockquote p'),'起始','引用终点'], [body.querySelector('li'),'起始','列表终点'],
  [paragraphs[1],'起始','行内终点'], [tableCell,'起始','表格终点'],
  [inlineCode,identifier,identifier], [code,identifier,identifier]
]) {
  const start = y(el,a), end = y(el,b,true);
  if (phase === 'narrow' ? end <= start+5 : Math.abs(end-start) > 3)
    throw Error(el.tagName + ' 在 ' + innerWidth + ' 点窗口的首末字高度有误 ' + [start,end]);
}
if (Math.abs(y(short,'短') - y(short,'句')) > 1 || body.scrollWidth > body.clientWidth+2)
  throw Error('缩放后短句折行或正文仍需横向滚动 ' + [body.scrollWidth, body.clientWidth]);

for (const [el,a,b] of [
  [paragraphs[3],'手动首行','手动次行'], [paragraphs[4],'另起首行','另起次行'],
  [tableCell,'表格终点','表格另起'], [code,'=','next']
]) {
  if (y(el,b) <= y(el,a,true)+5) throw Error('原文换行丢失于 ' + a);
}
return true;
