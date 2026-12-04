const root = document.querySelector('.vditor-wysiwyg [contenteditable=true]');
const outline = document.querySelector('.vditor-outline');
const outlineButton = document.querySelector('.vditor-toolbar button[data-type=outline]');
const visible = node => !!node.getClientRects().length;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

if (!root.querySelector('h1')?.textContent.includes('排版手记')) {
  const headers = Array.from({length: 16}, (_, i) => '第' + (i + 1) + '列');
  const row = cells => '| ' + cells.join(' | ') + ' |';
  window.ink.load([
    '# 排版手记', '正文、表格和代码沿用同一条边线。', '> 需要同时看清说明和数据时，可以收起大纲。',
    '- 打开 Markdown 文档\n- 在正文直接编辑',
    '| 项目 | 状态 |\n| :--- | ---: |\n| 本地存储 | 就绪 |',
    '## 代码示例',
    '```swift\nlet options = [' + Array(80).fill('"read", "write"').join(', ') + ']\n```',
    '## 宽表', [row(headers), row(headers.map(() => '---')), row(headers)].join('\n'),
  ].join('\n\n'));
}
for (let i = 0; i < 80; i++) {
  if (root.querySelector('.vditor-copy') && root.querySelectorAll('table').length === 2 && innerWidth === width) break;
  await wait(25);
}
if (visible(outline) !== withOutline) outlineButton.click();
await wait(100);

const failures = [];
const near = (a, b) => Math.abs(a - b) <= 2;
const check = (ok, message) => { if (!ok) failures.push(message); };
check(innerWidth === width, '目标窗口宽度 ' + width + '，实际 ' + innerWidth);
check(visible(outline) === withOutline, '大纲状态不符');
const stylePicker = document.getElementById('paragraph-style');
const styleBox = getComputedStyle(stylePicker);
const textWidth = stylePicker.clientWidth - parseFloat(styleBox.paddingLeft) - parseFloat(styleBox.paddingRight);
const measure = document.createElement('canvas').getContext('2d');
measure.font = styleBox.font;
for (const option of stylePicker.options) {
  check(measure.measureText(option.text).width <= textWidth, '段落样式文字空间不足：' + option.text);
}
const pickerFrame = stylePicker.getBoundingClientRect();
check(document.elementFromPoint(pickerFrame.right - 5, pickerFrame.top + pickerFrame.height / 2) === stylePicker,
  '段落样式箭头区域无法点中');
if (!withOutline) {
  const controls = [...document.querySelectorAll('.vditor-toolbar button[data-type]')].filter(visible);
  const centers = controls.map(button => {
    const box = button.getBoundingClientRect();
    return box.top + box.height / 2;
  });
  check(controls.length > 1 && Math.max(...centers) - Math.min(...centers) < 1,
    '大纲收起时工具栏按钮应排在同一行');
}
const heading = root.querySelector('h1');
const edges = heading.getBoundingClientRect();
const area = root.getBoundingClientRect();
const gutter = [edges.left - area.left, area.right - edges.right];
const expectedGutter = Math.max(16, Math.min(36, width * .04 - 16));
check(gutter.every(x => near(x, expectedGutter)), '正文左右留白 ' + gutter);
const [shortTable, wideTable] = root.querySelectorAll('table');
const code = root.querySelector('[data-type=code-block]');
const blocks = {
  '段落': root.querySelector(':scope > p'), '引用': root.querySelector('blockquote'), '列表': root.querySelector('ul'),
  '二级标题': root.querySelector('h2'), '代码块': code, '短表': shortTable, '宽表': wideTable,
};
function extent(name, left, right) {
  check(near(left, edges.left) && near(right, edges.right),
    name + '左右边线 [' + left + ', ' + right + ']，标题 [' + edges.left + ', ' + edges.right + ']');
}
for (const [name, block] of Object.entries(blocks)) {
  const {left, right} = block.getBoundingClientRect();
  extent(name, left, right);
}
for (const row of shortTable.rows) {
  extent('短表网格', row.cells[0].getBoundingClientRect().left, row.cells[row.cells.length - 1].getBoundingClientRect().right);
}
check(shortTable.scrollWidth <= shortTable.clientWidth + 2, '短表不应需要滚动');

function checkScroller(node, boundary, name) {
  let scroller = node;
  while (scroller !== boundary && !(scroller.scrollWidth > scroller.clientWidth + 30 &&
                                    /scroll|auto/.test(getComputedStyle(scroller).overflowX))) {
    scroller = scroller.parentElement;
  }
  if (scroller === boundary) { failures.push(name + '缺少本地横向滚动'); return; }
  scroller.scrollLeft = scroller.scrollWidth;
  check(scroller.scrollLeft > 30, name + '横向滚动未生效');
  scroller.scrollLeft = 0;
}
checkScroller(wideTable.rows[0], root, '宽表');
const visibleCode = [...code.querySelectorAll('pre > code')].find(visible);
check(visibleCode.scrollWidth <= visibleCode.clientWidth + 2, '长代码应在代码块内自动折行');
for (let node = root; node; node = node.parentElement) {
  check(node.scrollWidth <= node.clientWidth + 2, node.tagName + '.' + node.className + '横向溢出');
}
return failures.join('\n');
