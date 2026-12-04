const fixture = '前文\n\n```cpp\nconstexpr value = 42;\npass\nanchor\n```\n\n后文\n';
const body = editor.vditor.wysiwyg.element;
const block = () => body.querySelector('[data-type="code-block"]');
const source = () => block().querySelector('pre.vditor-wysiwyg__pre > code');
const preview = () => block().querySelector('pre.vditor-wysiwyg__preview > code');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function locate(code, word) {
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode, index = node.data.indexOf(word);
    if (index === -1) continue;
    const range = new Range();
    range.setStart(node, index);
    range.setEnd(node, index + word.length);
    return range;
  }
  throw Error('无法定位文字 ' + word);
}
function enterCode() {
  if (!source().getClientRects().length) preview().click();
  body.focus();
  const start = locate(source(), 'value');
  getSelection().collapse(start.startContainer, start.startOffset);
}
function pick(query) {
  block().querySelector('.code-language-toggle').click();
  const input = document.querySelector('.code-language-search input');
  input.value = query;
  input.dispatchEvent(new Event('input', {bubbles:true}));
  input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true}));
}
if (phase === 'read') {
  window.ink.load(fixture);
  for (let i = 0; i < 100 && !preview()?.querySelector('.hljs-keyword'); ++i) await pause(25);
  block().scrollIntoView({block:'center'});
} else if (phase === 'edit') {
  enterCode();
} else if (phase === 'python') {
  pick('python');
} else if (phase === 'type') {
  const insertion = locate(source(), 'anchor');
  getSelection().collapse(insertion.startContainer, insertion.startOffset);
  if (!document.execCommand('insertText', false, 'return ')) throw Error('代码输入未生效');
} else if (phase === 'undo') {
  window.ink.history('undo');
  enterCode();
} else if (phase === 'plain') {
  pick('text');
}
await pause(300); // Include the editor's deferred input/undo checkpoint.
const code = phase === 'read' ? preview() : source();
if (!code.getClientRects().length) throw Error(phase + ' 测到的是隐藏代码');
if (phase !== 'read' && !code.contains(getSelection().anchorNode)) throw Error(phase + ' 光标离开了代码');
const expectedLanguage = ['read','edit'].includes(phase) ? 'cpp' : phase === 'plain' ? '' : 'python';
const expected = fixture.replace('```cpp', '```' + expectedLanguage).replace('anchor', phase === 'type' ? 'return anchor' : 'anchor');
if ((await window.ink.flush()) !== expected) throw Error(phase + ' 着色后 Markdown 或撤销结果发生变化');
return ['constexpr', 'pass', 'value', ...(phase === 'type' ? ['return'] : [])].map(word => {
  const box = locate(code, word).getBoundingClientRect();
  return [box.x, box.y, box.width, box.height];
});
