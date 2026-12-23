const body = editor.vditor.wysiwyg.element;
const panel = document.getElementById("link-panel"), fields = panel.elements;
const open = () => editor.vditor.toolbar.elements.link.querySelector("button").click();
const done = () => panel.querySelector("[data-link-done]").click();
const cancel = () => panel.querySelector("[data-link-cancel]").click();
const check = (ok, message) => { if (!ok) throw new Error(message); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function select(markdown, selector, start, end = start) {
  window.ink.load(markdown);
  body.focus();
  const node = body.querySelector(selector).firstChild;
  getSelection().setBaseAndExtent(node, start, node, end);
}
const plain = "甲乙丙丁";
select(plain, "p", 1);
open();
check(!panel.hidden && !body.querySelector("a"), "打开链接面板时修改了正文");
fields.url.value = " \u200b ";
fields.label.value = "\ufeff";
done();
check(panel.hidden && !body.querySelector("a") && await window.ink.flush() === plain, "纯空白链接留下了文字或锚点");

select(plain, "p", 3, 1);
open();
check(fields.label.value === "乙丙", "反向选中的正文未用作初始显示文字");
fields.url.value = "draft.md";
fields.label.dispatchEvent(new CompositionEvent("compositionstart", {bubbles:true}));
check(await window.ink.flush() === plain && !panel.hidden, "输入法编辑链接草稿时自动保存受阻");
fields.label.dispatchEvent(new CompositionEvent("compositionend", {bubbles:true}));
cancel();
check(getSelection().anchorOffset === 3 && getSelection().focusOffset === 1 && await window.ink.flush() === plain,
  "取消链接后没有恢复原文和反向选区");

select(plain, "p", 1);
open();
fields.url.value = "chapter.md";
await wait(editor.vditor.options.undoDelay + 30);
check(await window.ink.flush() === plain, "保存时把链接草稿写入了正文");
done();
const inserted = await window.ink.flush();
check(inserted.trimEnd() === "甲[chapter.md](chapter.md)乙丙丁", "只有网址时应当用网址作为可见的链接文字");
window.ink.history("undo");
check(await window.ink.flush() === plain, "链接未能一次撤销");
window.ink.history("redo");
check(await window.ink.flush() === inserted, "重做链接没有恢复确认时的数据");
window.ink.load(inserted);
check(body.querySelector("a")?.getAttribute("href") === "chapter.md" && panel.hidden, "保存重开后链接或面板状态错误");

const table = "| 标题 |\n| --- |\n| [**资料**](chapter.md) |";
select(table, "td strong", 1);
body.querySelector("a").click();
fields.url.value = "";
done();
const unlinked = await window.ink.flush();
check(!body.querySelector("a") && body.querySelector("td strong")?.textContent === "资料" && unlinked.includes("**资料**"),
  "清除网址没有保留单元格中的粗体文字");
window.ink.history("undo");
check(await window.ink.flush() === table, "无法撤销移除链接");
window.ink.history("redo");
check(await window.ink.flush() === unlinked, "无法重做移除链接");

const legacy = "甲[资料]()乙\n\n旧语法 []()";
select(legacy, "a", 1);
body.dispatchEvent(new KeyboardEvent("keyup", {key:"ArrowLeft", bubbles:true}));
await wait(240);
check(panel.hidden && getComputedStyle(editor.vditor.wysiwyg.popover).display === "none" && await window.ink.flush() === legacy,
  "光标经过旧空网址时自动弹出了链接面板或改写了文档");
body.querySelector("a").click();
check(panel.hidden, "普通单击旧空地址时不应弹出链接面板");
open();
check(!panel.hidden, "无法显式修复原文中的空地址");
fields.url.value = "draft.md";
check(await window.ink.flush() === legacy, "编辑旧链接时自动保存了尚未确认的网址");
window.ink.load("下一份文档");
check(panel.hidden && await window.ink.flush() === "下一份文档", "切换文档复用了上一份文档的链接草稿");
const linked = "[阅读末尾](#destination)\n\n" + "段落\n\n".repeat(80) + "# destination";
window.ink.load(linked);
await wait(160);
const anchor = body.querySelector("a");
for (const shortcut of [{ctrlKey:true}, ...(/Mac/.test(navigator.platform) ? [{metaKey:true}] : [])]) {
  body.scrollTop = 0;
  anchor.dispatchEvent(new MouseEvent("click", {...shortcut, bubbles:true, cancelable:true}));
  await wait(90);
  check(panel.hidden && body.scrollTop > 100, "按住快捷键单击没有跳到标题，或打开了链接设置");
}
check(await window.ink.flush() === linked, "跳转修改了正文");
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1sAAAAASUVORK5CYII=";
const imageLink = "![星图](" + pixel + ")";
window.ink.load(imageLink);
const picture = body.querySelector("img");
const settings = document.getElementById("image-settings"), zoom = document.getElementById("diagram-viewer");
const pressImage = detail => picture.dispatchEvent(new MouseEvent("click", {bubbles:true,cancelable:true,detail}));
await wait(140);
pressImage(1);
pressImage(2);
picture.dispatchEvent(new MouseEvent("dblclick", {bubbles:true,cancelable:true,detail:2}));
await wait(400);
check(!settings.open && zoom.open && zoom.querySelector('[data-view=edit]').hidden, "图片双击被设置窗口遮挡");
const ratio = () => parseInt(zoom.querySelector("output").value,10);
const initial = ratio();
zoom.querySelector('[data-view=in]').click();
check(ratio() > initial, "图片无法继续放大");
zoom.querySelector('[data-view=close]').click();
await wait(120);
pressImage(1);
await wait(480);
check(!settings.open && !zoom.open, "单击图片意外打开设置或预览");
picture.dispatchEvent(new MouseEvent("dblclick", {bubbles:true,detail:2}));
zoom.querySelector('[data-view=settings]').click();
check(settings.open && !zoom.open && document.getElementById("image-alt").value==="星图", "图片设置未指向原图");
settings.close();
check(await window.ink.flush() === imageLink,"预览或取消修改图片后文档被改写");
return true;
