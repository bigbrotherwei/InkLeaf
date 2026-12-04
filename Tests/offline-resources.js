// Exercise the package's lazy-loaded assets through the document editor.
const body = editor.vditor.wysiwyg.element;
window.ink.load([
  '$$\n\\mathbb{R} = \\frac{x^2}{2}\n$$',
  ':vditor: :huaji:',
  '~~~solidity\ncontract Vault { function value() public pure returns (uint) { return 1; } }\n~~~'
].join('\n\n'));
const math = () => body.querySelector('.katex .katex-html');
const token = () => body.querySelector('.vditor-wysiwyg__preview .language-solidity .hljs-keyword');
const emojis = () => ['vditor.png', 'huaji.gif'].map(file =>
  [...body.querySelectorAll('img')].find(img => img.src.startsWith('inkui://bundle/') && new URL(img.src).pathname.endsWith('/'+file)));
for (let n = 0; n < 120; n++) {
  if (math() && token() && emojis().every(img => img?.naturalWidth)) break;
  await new Promise(resolve => setTimeout(resolve, 50));
}
if (!math()) throw Error('离线 KaTeX 公式未生成');
if (!token() || !window.hljs?.getLanguage('solidity')) throw Error('扩展语法 Solidity 未着色');
if (!emojis().every(img => img?.naturalWidth && img.naturalHeight)) throw Error('包内 PNG/GIF 表情未解码');

// Reading font faces through WebKit catches absent or corrupt resources even
// when the formula itself would silently paint with a system fallback font.
const faces = [...document.fonts].filter(face => face.family.includes('KaTeX_'));
for (const family of ['KaTeX_Main', 'KaTeX_Math', 'KaTeX_AMS', 'KaTeX_Size4']) {
  if (!faces.some(face => face.family.replace(/["']/g,'') === family)) throw Error('缺少数学字体 ' + family);
}
await Promise.all(faces.map(async face => {
  try { await face.load(); }
  catch { throw Error('离线数学字体无法解码 ' + [face.family, face.style, face.weight].join(' ')); }
}));
return true;
