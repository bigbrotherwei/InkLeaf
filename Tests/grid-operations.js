const body = editor.vditor.wysiwyg.element;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (ok, label) => { if (!ok) throw Error(label); };
const table = () => body.querySelector("table");
const cell = (r,c) => table().rows[r].cells[c];
const button = id => document.querySelector('#table-edges [data-table-action="' + id + '"]');
function select(r,c,axis, modifiers = {}) {
  const td = cell(r,c), box = td.getBoundingClientRect();
  td.dispatchEvent(new PointerEvent("pointermove", {bubbles:true,clientX:box.left+10,clientY:box.top+10}));
  button(axis+"-select").dispatchEvent(new MouseEvent("click",{bubbles:true,...modifiers}));
}
function clip(type, plain, html) {
  const data = new DataTransfer();
  if (plain !== undefined) data.setData("text/plain", plain);
  if (html !== undefined) data.setData("text/html", html);
  const event = new Event(type, {bubbles:true,cancelable:true});
  Object.defineProperty(event, "clipboardData", {value:data});
  body.dispatchEvent(event);
  return data;
}
async function history(action) {
  window.ink.history(action);
  await pause(50);
}
const original = '| A | B | C |\n| :--- | :---: | ---: |\n| A1 | **B1** | C1 |\n| A2 | B2 | C2 |\n| A3 | B3 | C3 |\n\n<!-- inkleaf-table-widths: 150,155,160 -->\n\n<!-- inkleaf-table-fills: 1.1=#e2f1ff -->\n';
window.ink.load(original);
await pause(60);
body.focus(); getSelection().collapse(cell(1,1),0);
clip("paste",'甲\t"引号""A""和\n换行"\t尾\r\n2\t\t3\r\n4\t5\t6\r\n7\t8\t9\r\n');
check(table().rows.length === 5 && table().rows[0].cells.length === 4 && cell(4,3).textContent === "9", "粘贴没有扩展原表");
check(cell(1,2).innerText === '引号"A"和\n换行' && !cell(2,2).textContent && cell(1,1).dataset.inkFill === "#e2f1ff", "引号、空格、软换行或底色丢失");
const pasted = await window.ink.flush();
await history("undo");
check(cell(1,1).querySelector("strong")?.textContent === "B1" && table().rows.length === 4, "整块粘贴未能一次撤销");
await history("redo");
check(cell(4,3).textContent === "9", "粘贴无法重做");
window.ink.load(pasted); await pause(60);
check(cell(1,2).innerText === '引号"A"和\n换行' && cell(4,3).textContent === "9", "粘贴保存重开后内容有误");
select(1,1,"row");
const copied = clip("copy");
check(copied.getData("text/plain") === 'A1\t甲\t"引号""A""和\n换行"\t尾' && copied.getData("text/html").includes("<table>"), "选中行没有按 TSV 格式复制");

window.ink.load(original); await pause(60);
body.focus(); getSelection().collapse(cell(2,1),0);
clip("paste", "", "<table><tr><td>图</td><td>表<br>格</td></tr></table>");
check(cell(2,1).textContent === "图" && cell(2,2).innerText === "表\n格", "HTML 表格粘贴错误");
window.ink.load(original); await pause(60);
async function drag(axis, targetRow, targetCol, after, cancel = false) {
  const handle = button(axis+"-move"), start = handle.getBoundingClientRect(), end = cell(targetRow,targetCol).getBoundingClientRect();
  check(start.width > 0 && start.height > 0, "选择后没有移动手柄");
  function pointer(node,type,x,y) {
    node.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,isPrimary:true,pointerId:7,button:0,
      buttons:type === "pointerup" ? 0 : 1,clientX:x,clientY:y}));
  }
  const x = axis === "row" ? end.x+end.width/2 : after ? end.right-2 : end.left+2;
  const y = axis === "row" ? after ? end.bottom-2 : end.top+2 : end.y+end.height/2;
  const native = window.webkit.messageHandlers.tableTestInput;
  if (native) {
    await native.postMessage({down:[start.x+start.width/2,start.y+start.height/2]});
    await native.postMessage({move:[x,y]}); await pause(60);
    if (cancel) await native.postMessage("Escape");
    await native.postMessage({up:[x,y]}); await pause(50);
    return;
  }
  pointer(handle,"pointerdown",start.x+start.width/2,start.y+start.height/2);
  pointer(document,"pointermove",x,y);
  if (cancel) document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));
  pointer(document,"pointerup",x,y);
}
select(1,1,"row"); select(2,1,"row",{shiftKey:true});
await drag("row",3,1,true,true);
check(cell(1,0).textContent === "A1","取消移动时修改了内容");
await drag("row",3,1,true);
check([...table().rows].map(r=>r.cells[0].textContent).join() === "A,A3,A1,A2" &&
  !!cell(2,1).querySelector("strong") && cell(2,1).dataset.inkFill === "#e2f1ff","批量换序后行、格式或背景错误");
await history("undo"); check(cell(1,0).textContent === "A1","行移动未能一次撤销");
await history("redo"); check(cell(2,0).textContent === "A1","行移动未能重做");
select(2,1,"row"); await drag("row",0,1,false);
check(cell(0,0).tagName === "TH" && cell(0,0).textContent === "A1" && cell(1,0).tagName === "TD" && cell(1,0).textContent === "A", "跨越表头没有正确转换首行");
select(1,1,"col"); await drag("col",1,2,true);
const moved = await window.ink.flush();
window.ink.load(moved); await pause(60);
check(cell(0,2).textContent === "B1" && !!cell(0,2).querySelector("strong") &&
  cell(0,2).dataset.inkFill === "#e2f1ff" && cell(0,2).dataset.inkWidth === "155" && cell(0,2).align === "center", "换列后保存重开时丢失内容、格式、宽度或对齐");
window.ink.load(original); await pause(60); body.focus(); getSelection().collapse(cell(1,0),0);
const literal = [' x|y ','**foo**','<x>','a\\b','\t b\t','\nA\n','&amp;'];
const quoted = values => values.map(v => '"' + v.replaceAll('"','""') + '"').join("\t");
clip("paste",quoted(literal));
window.ink.load(await window.ink.flush()); await pause(60);
select(1,0,"row"); const saved = clip("copy").getData("text/plain");
check(JSON.stringify(parseTableTSV(saved)[0]) === JSON.stringify(literal), "粘贴字段的竖线、空白、换行或 Markdown 字面符号保存后改变");
return true;
