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
check(fields.length === 3 && [...fields].every(field => field.labels?.[0]?.textContent.trim()),
  "链接面板应始终显示三个输入框的标签");
const bounds = panel.getBoundingClientRect();
check(bounds.top >= link.getBoundingClientRect().bottom && bounds.right <= innerWidth && bounds.left >= 0 &&
  fields[1].getBoundingClientRect().width >= Math.min(200, innerWidth - 68), "首行链接面板的输入框尺寸或定位不正确");
fields[0].value = "资料";
fields[0].dispatchEvent(new Event("input", {bubbles:true}));
fields[1].value = "https://example.org/reference";
fields[1].dispatchEvent(new Event("input", {bubbles:true}));
check((await window.ink.flush()).includes("前文[资料](https://example.org/reference)后文"), "链接未插入在原始光标处");
fields[2].value = "参考文档";
fields[2].dispatchEvent(new Event("input", {bubbles:true}));
panel.querySelector("[data-link-done]").click();
check((await window.ink.flush()).includes('前文[资料](https://example.org/reference "参考文档")后文') &&
  panel.style.display === "none" && body.contains(getSelection().anchorNode), "链接标题或编辑完成后的光标错误");

window.ink.load('| 资料 |\n| --- |\n| [**接口说明**](https://example.org/before) |');
const cellLink = body.querySelector("td a"), labelText = cellLink.querySelector("strong").firstChild;
body.focus();
getSelection().setBaseAndExtent(labelText, 0, labelText, 2);
cellLink.click();
check(getSelection().toString() === "接口" && !panel.contains(document.activeElement), "选取链接文字时不应抢走焦点");
caret(labelText, 1);
cellLink.dispatchEvent(new MouseEvent("click", {bubbles:true, cancelable:true, metaKey:true, ctrlKey:true}));
check(panel.style.display === "none", "组合键打开链接时显示了编辑面板");
cellLink.click();
const urlField = [...panel.querySelectorAll("input")].find(input => input.labels?.[0]?.textContent === "链接地址");
check(urlField && urlField.value === "https://example.org/before", "无法重新编辑表格里的链接");
urlField.value = "https://example.org/after";
urlField.dispatchEvent(new Event("input", {bubbles:true}));
urlField.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true, cancelable:true}));
check(cellLink.querySelector("strong")?.textContent === "接口说明" &&
  (await window.ink.flush()).includes("[**接口说明**](https://example.org/after)"),
  "修改网址时丢失链接文字中的粗体");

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
const withImage = await window.ink.flush();
check(withImage.includes("甲![样图](sample.png)乙"), "图片命令未使用原来的插入位置");
window.ink.history("undo");
check(await window.ink.flush() === "甲乙", "插入图片后立即撤销未能还原段落");
window.ink.history("redo");
check(await window.ink.flush() === withImage, "重做图片没有恢复原来的插入位置");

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
window.ink.load("前文后文");
caret(body.querySelector("p").firstChild, 2);
body.dispatchEvent(new CompositionEvent("compositionstart", {bubbles:true}));
await type("／");
check(menu.hidden, "输入法仍在选词时出现了快捷菜单");
body.dispatchEvent(new CompositionEvent("compositionend", {data:"／", bubbles:true}));
await wait();
check(!menu.hidden, "输入法确认全角斜杠后没有出现快捷菜单");
const shortcut = new KeyboardEvent("keydown", {key:"k", ctrlKey:true, bubbles:true, cancelable:true});
body.dispatchEvent(shortcut);
check(menu.hidden && !body.querySelector("img"), "快捷键误选了当前菜单项");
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
