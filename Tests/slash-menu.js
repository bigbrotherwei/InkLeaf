const body = editor.vditor.wysiwyg.element;
const menu = document.getElementById("slash-menu");
const check = (ok, message) => { if (!ok) throw new Error(message); };
const wait = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
function caret(node, offset) {
  body.focus();
  getSelection().collapse(node, offset);
}
async function type(text) {
  for (const ch of text) { document.execCommand("insertText", false, ch); await wait(8); }
  await wait();
}
function key(name) {
  body.dispatchEvent(new KeyboardEvent("keydown", {key:name, bubbles:true, cancelable:true}));
}
// Replace a document while Vditor still has a code-only toolbar context.
window.ink.load("~~~js\nconst n = 1;\n~~~");
const oldBlock = body.querySelector('[data-type="code-block"]');
oldBlock.querySelector('.vditor-wysiwyg__preview').click();
const toolbarButton = id => editor.vditor.toolbar.elements[id].querySelector('button');
const disabled = id => toolbarButton(id).classList.contains('vditor-menu--disabled');
for (let i = 0; i < 35 && !disabled('link'); i++) await wait();
check(disabled('link'), '代码内应保持链接操作禁用');
window.ink.load("前文后文");
check(!disabled('link') && disabled('undo') && disabled('redo') &&
  !editor.vditor.wysiwyg.popover.querySelector('input'), '新文档沿用了旧代码块的工具栏或编辑菜单');
caret(body.querySelector("p").firstChild, 2);
await type("/");
check(menu && !menu.hidden && menu.querySelector('[data-command="local-image"]'), "正文内输入 / 没有显示插入菜单");
key("ArrowDown");
check(menu.querySelector('[aria-selected=true]').dataset.command === "link", "方向键没有切换插入项");
key("Escape");
check(menu.hidden && body.textContent.includes("前文/后文"), "取消后字面斜杠或原文丢失");

window.ink.load("前文后文");
caret(body.querySelector("p").firstChild, 2);
await type("/link");
check(!menu.hidden && menu.querySelectorAll("[role=option]").length === 1, "英文未筛选到链接");
key("Enter");
await wait();
const panel = editor.vditor.wysiwyg.popover;
const link = body.querySelector("a");
const fields = panel.querySelectorAll("input");
check(link && fields.length >= 2 && !body.textContent.includes("/link"), "回车未在光标处打开链接编辑");
fields[0].value = "资料";
fields[0].dispatchEvent(new Event("input", {bubbles:true}));
fields[1].value = "https://example.org/reference";
fields[1].dispatchEvent(new Event("input", {bubbles:true}));
check((await window.ink.flush()).includes("前文[资料](https://example.org/reference)后文"), "链接未插入在原始光标处");

window.ink.load("甲乙");
caret(body.querySelector("p").firstChild, 1);
await type("/图片");
check(!menu.hidden && menu.querySelectorAll("[role=option]").length === 1, "中文未筛选到图片");
const imageButton = editor.vditor.toolbar.elements["local-image"].querySelector("button");
imageButton.addEventListener("click", e => {
  e.stopImmediatePropagation();
  rememberSelection();
  window.ink.insertImage("sample.png", "样图");
}, {once:true,capture:true});
menu.querySelector("[role=option]").click();
check((await window.ink.flush()).includes("甲![样图](sample.png)乙"), "图片命令未使用原来的插入位置");

window.ink.load("开始\n\n结束");
caret(body.querySelector("p").firstChild, 2);
await type("/table");
key("Enter");
check(document.getElementById("table-picker").open, "斜杠菜单没有打开表格尺寸选择");
document.querySelector('#table-grid [data-rows="2"][data-cols="3"]').click();
check(body.querySelector("table")?.rows.length === 2 && !body.textContent.includes("/table"), "插入表格失败");

window.ink.load("visit https:\n\n\u0060code\u0060");
let p = body.querySelector("p");
caret(p.firstChild, p.firstChild.length);
await type("//server/path");
check(menu.hidden && body.querySelector("p").textContent.includes("https://server/path"), "网址中的 / 打开了插入菜单");
const code = body.querySelector("code").firstChild;
caret(code, 2);
await type("/");
check(menu.hidden, "行内代码中的 / 打开了插入菜单");
window.ink.load("");
body.focus();
await type("/");
check(!menu.hidden, "空白新文档内无法使用快捷插入");
await type("code");
key("Enter");
await wait(260);
check(body.querySelector('[data-type="code-block"]') && !(await window.ink.flush()).includes("/code"),
  "空白文档内不能插入代码块");
window.ink.load("");
body.focus();
await type("/");
await type("流程图");
check(!menu.hidden && menu.querySelector('[aria-selected=true]')?.textContent === "流程图", "斜杠菜单没有独立流程图入口");
key("Enter");
await wait();
const inserted = await window.ink.flush();
check(inserted.includes("```mermaid") && !inserted.includes("/流程图"), "斜杠菜单未插入流程图或保留了命令文字");
return true;
