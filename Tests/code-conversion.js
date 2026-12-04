const body = document.querySelector('.vditor-wysiwyg [contenteditable=true]');
const tick = ms => new Promise(done => setTimeout(done,ms));
const check = (ok, why) => { if (!ok) throw new Error(why); };
async function until(test, why) {
  const end = performance.now() + 3500;
  while (performance.now() < end) { if (test()) return; await tick(25); }
  throw new Error(why);
}
const slash = String.fromCharCode(92), backtick = String.fromCharCode(96);
const literal = text => backtick + text + backtick;
const argumentsList = Array.from({length: 28}, (_, i) => 'chunk' + i).join(', ');
const fixtures = {
  inline: {
    markdown: '前置 **说明split_into**(' + literal('input') + ', ' + argumentsList + ') [result尾注](https://example.org) 后文结束。',
    first:'split_into', last:'result', expected:'split_into(input, ' + argumentsList + ') result',
    before:'前置 说明', after:'尾注 后文结束。', prefixStyle:'strong', suffixStyle:'a',
  },
  macro: {
    markdown: ['宏前 **说明#define WITH_LOCK(x)** ' + literal(slash), literal('    auto lock = (x);') + ' ' + literal(slash),
               literal('    std::vector<int> values;'), '', literal('    consume(&values);') + ' **END尾注** 继续。'].join('\n'),
    first:'#define', last:'END', expected:['#define WITH_LOCK(x) ' + slash,'    auto lock = (x); ' + slash,
                                         '    std::vector<int> values;', '', '    consume(&values); END'].join('\n'),
    before:'宏前 说明', after:'尾注 继续。', prefixStyle:'strong', suffixStyle:'strong',
  },
  fence: {
    markdown: ['前置 **说明FENCE_START** ' + literal('const char* markup = "<b>&amp;</b>";'),
               (slash + backtick).repeat(3), literal('std::vector<int> tokens;') + ' **FENCE_END尾注** 后文。'].join('\n'),
    first:'FENCE_START', last:'FENCE_END', expected:['FENCE_START const char* markup = "<b>&amp;</b>";',backtick.repeat(3),
                                                  'std::vector<int> tokens; FENCE_END'].join('\n'),
    before:'前置 说明', after:'尾注 后文。', prefixStyle:'strong', suffixStyle:'strong',
  },
};
const f = fixtures[sample];
const start = '# 参考资料\n\n', end = '\n\n---\n\n[后续文档](https://example.org/after)';
const full = start + f.markdown + end;
function nodeWith(marker) {
  const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) if (walk.currentNode.data.includes(marker)) return walk.currentNode;
  throw new Error('无法定位选区端点 ' + marker);
}
function checkContext(block) {
  const left = block.previousElementSibling, right = block.nextElementSibling;
  check(left?.innerText === f.before && right?.innerText === f.after,
        '未选中的两侧发生变化：' + JSON.stringify([left?.innerText,right?.innerText]));
  check(left.querySelector(f.prefixStyle)?.textContent === '说明' && right.querySelector(f.suffixStyle)?.textContent === '尾注',
        '未选中的样式或链接丢失');
  check(body.firstElementChild.matches('h1') && body.querySelector('hr') &&
        body.lastElementChild.querySelector('a')?.getAttribute('href') === 'https://example.org/after', '其他正文内容变化');
}
async function checkBlock(expected = f.expected) {
  await until(() => !!body.querySelector('[data-type=code-block]'), '没有生成代码块，正文：' + body.innerText.slice(0,240));
  const blocks = [...body.querySelectorAll('[data-type=code-block]')];
  check(blocks.length === 1, '代码块数量为 ' + blocks.length);
  const block = blocks[0];
  const visible = [...block.querySelectorAll('pre > code')].filter(el => el.getClientRects().length);
  check(visible.length === 1, '可见的代码层数为 ' + visible.length);
  const contents = visible[0].textContent;
  check(contents === expected || contents === expected + '\n', '代码字符或换行变化：' + JSON.stringify(contents));
  check(!visible[0].querySelector('b,a,img,br'), '代码文本被作为富文本或 HTML 处理');
  checkContext(block);
  const md = await window.ink.flush();
  check(md.split(expected).length === 2, 'Markdown 未完整保存选区一次：' + JSON.stringify(md));
  check(body.innerText.split(f.first).length === 2, '正文中选区重复出现');
}
if (phase === 'select') {
  window.ink.load(full);
  const a = nodeWith(f.first), b = nodeWith(f.last);
  body.focus();
  if (sample === 'macro') getSelection().setBaseAndExtent(b,b.data.indexOf(f.last)+f.last.length,a,a.data.indexOf(f.first));
  else getSelection().setBaseAndExtent(a,a.data.indexOf(f.first),b,b.data.indexOf(f.last)+f.last.length);
  const selected = getSelection().toString().replace(/\u200b/g,'');
  check(selected === f.expected, '测试选区实际字符：' + JSON.stringify(selected));
  if (sample === 'inline') {
    const range = getSelection().getRangeAt(0);
    check(range.getBoundingClientRect().height > parseFloat(getComputedStyle(body).lineHeight) * 1.7,
          '转换前的长选区应跨越多条显示行');
  }
  window.__codeGesture = false;
  const shortcut = sample === 'fence';
  window.addEventListener(shortcut ? 'keydown' : 'click', event => {
    window.__codeGesture = event.isTrusted && (shortcut ? event.metaKey && event.key.toLowerCase() === 'u' :
      !!event.target.closest('button[data-type=code]'));
  }, {capture:true, once:true});
} else if (phase === 'history') {
  await tick(260);
  window.ink.history('undo');
  const undone = await window.ink.flush();
  check(!body.querySelector('[data-type=code-block]') && undone === full,
        '一次撤销没有恢复原有段落、内容和格式：' + JSON.stringify(undone));
  window.ink.history('redo');
  await checkBlock();
} else if (phase === 'edit') {
  const block = body.querySelector('[data-type=code-block]');
  block.querySelector('.vditor-wysiwyg__preview > code').click();
  const source = block.querySelector('.vditor-wysiwyg__pre > code');
  const walk = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
  while (walk.nextNode() && !walk.currentNode.data.includes(f.last)) {}
  const tail = walk.currentNode;
  check(tail.nodeType === Node.TEXT_NODE && tail.data.includes(f.last), '不能在重开的代码块末尾继续输入');
  getSelection().collapse(tail,tail.data.indexOf(f.last) + f.last.length);
  check(document.execCommand('insertText',false,'_EDIT'), '重开后代码输入失败');
  source.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  const edited = await window.ink.flush();
  window.ink.load(edited);
  await checkBlock(f.expected + '_EDIT');
} else {
  if (phase === 'converted') await until(() => window.__codeGesture, '没有实际触发 ' + (sample === 'fence' ? '⌘U' : '工具栏代码按钮'));
  await checkBlock();
}
return {expected: f.expected};
