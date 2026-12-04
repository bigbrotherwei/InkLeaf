const body = editor.vditor.wysiwyg.element;
const block = () => body.querySelector('[data-type="code-block"]');
const chart = () => block()?.querySelector('.language-mermaid svg');
const source = () => block()?.querySelector('.vditor-wysiwyg__pre > code');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (result, message) => { if (!result) throw Error(message); };
async function until(test, message) {
  for (let i = 0; i < 140; i++) {
    if (test()) return;
    await pause(30);
  }
  throw Error(message);
}

await until(() => chart()?.getBoundingClientRect().width && block().querySelector('.diagram-edit-toggle'), '图表未载入');
check(!body.contains(document.activeElement), '测试文档在滚动阅读前不应有编辑焦点');
const viewport = body.getBoundingClientRect(), targetY = viewport.top + viewport.height * .4;
body.scrollTop += block().getBoundingClientRect().top - targetY;
await pause(80);
const before = body.scrollTop, startY = block().getBoundingClientRect().top;
check(before > viewport.height * 2 && Math.abs(startY - targetY) < 2, '未把文档下方的图表滚动到窗口中部');
if (enlarged) {
  chart().dispatchEvent(new MouseEvent('click', {bubbles:true, button:0}));
  const viewer = document.getElementById('diagram-viewer');
  check(viewer.open, '放大图表入口未打开');
  viewer.querySelector('[data-view=edit]').click();
} else {
  block().querySelector('.diagram-edit-toggle').click();
}
const samePosition = () => Math.abs(body.scrollTop - before) <= 2 && Math.abs(block().getBoundingClientRect().top - startY) <= 2;
const position = () => `滚动 ${before} → ${body.scrollTop}，图表顶边 ${startY} → ${block().getBoundingClientRect().top}`;
check(samePosition(), '打开图表源码时页面跳动：' + position());
await until(() => source().offsetWidth && source().contains(getSelection().focusNode), '光标没有进入当前图表源码');
await pause(150);
check(samePosition(), '打开图表源码后页面延迟跳动：' + position());

const readerTop = body.scrollTop + 75;
body.scrollTop = readerTop;
await pause(300);
check(Math.abs(body.scrollTop - readerTop) <= 2, '打开源码后滚动被强行复位');
const code = source(), target = 'A --> B', start = code.textContent.indexOf(target);
check(start >= 0, '编辑源码缺少目标连线 ' + target);
const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
let offset = start + target.length, text = walker.nextNode();
while (text && offset > text.length) {
  offset -= text.length;
  text = walker.nextNode();
}
check(text, '找不到连线末尾的文字节点');
getSelection().collapse(text, offset);
check(document.execCommand('insertText', false, 'New'), '滚动后无法编辑图表');
await until(() => chart()?.querySelector('.nodes')?.textContent.includes('BNew'), '滚动后继续编辑没有更新图表');
check(Math.abs(body.scrollTop - readerTop) <= 2 && source().contains(getSelection().focusNode),
  '编辑当前可见的代码后阅读位置或光标发生了跳转');
return true;
