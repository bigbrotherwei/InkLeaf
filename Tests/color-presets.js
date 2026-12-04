const body = editor.vditor.wysiwyg.element;
const textPicker = document.getElementById("ink-color-picker");
const textButton = document.querySelector('[data-type="text-color"]');
const edgeButton = action => document.querySelector('#table-edges [data-table-action="' + action + '"]');
function check(ok, reason) { if (!ok) throw Error(reason); }
const visible = el => !!el?.getClientRects().length;
const swatches = picker => [...picker.querySelectorAll('button[data-color^="#"]')].filter(visible);

function checkSwatches(kind, picker) {
  check(!picker.hidden, kind + "调色盘未打开");
  const rect = picker.getBoundingClientRect();
  check(rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight, kind + "调色盘越出窗口");
  const buttons = swatches(picker);
  const values = buttons.map(button => button.dataset.color);
  check(new Set(values).size >= 36, kind + "完整色板缺少预设颜色");
  const matches = buttons.filter(button => {
    const rgb = button.dataset.color.slice(1).match(/../g).map(n => parseInt(n, 16));
    const high = Math.max(...rgb), low = Math.min(...rgb);
    return kind === "文字" ? high >= 215 && high - low >= 92 : low >= 221 && high >= 245 && high - low >= 8;
  });
  check(matches.length >= 5, kind + "调色盘缺少多种" + (kind === "文字" ? "明亮字色" : "浅色底纹"));
  checkArrows(buttons, kind);
  return matches[0];
}

function checkArrows(buttons, kind) {
  const first = buttons[0], origin = first.getBoundingClientRect();
  const below = buttons.find(button => {
    const r = button.getBoundingClientRect();
    return Math.abs(r.x - origin.x) < 2 && r.top >= origin.bottom;
  });
  function arrow(key) {
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles:true, cancelable:true}));
  }
  first.focus();
  arrow("ArrowDown");
  check(below && document.activeElement === below, kind + "色板按 ↓ 没有移到视觉上同一列");
  arrow("ArrowUp");
  check(document.activeElement === first, kind + "色板按 ↑ 没有回到同一列");
}

window.ink.load("进度更新\n\n| 模块 | 状态 |\n| --- | --- |\n| 编辑 | 完成 |\n");
body.focus();
const word = body.querySelector("p").firstChild;
getSelection().setBaseAndExtent(word, 2, word, 4);
textButton.dispatchEvent(new MouseEvent("mousedown", {bubbles:true, cancelable:true}));
textButton.click();
const textSwatch = checkSwatches("文字", textPicker), ink = textSwatch.dataset.color;
textSwatch.click();
const cell = body.querySelector("tbody td"), rect = cell.getBoundingClientRect();
cell.dispatchEvent(new PointerEvent("pointermove", {bubbles:true, clientX:rect.left + 8, clientY:rect.top + 8}));
edgeButton("row-select").click();
check(textPicker.hidden, "表格背景不应打开独立调色弹窗");
const menu = document.querySelector(".table-axis-menu");
const more = menu.querySelector(".ink-color-more"), hex = menu.querySelector(".ink-color-hex");
const simple = swatches(menu);
check(simple.length === 12 && new Set(simple.map(b => b.dataset.color)).size === 12, "表格默认应显示 12 个不同的背景色");
check(visible(more) && more.getAttribute("aria-expanded") === "false" && !visible(hex), "默认选区面板应提供折叠的更多颜色");
const luminance = button => button.dataset.color.slice(1).match(/../g).reduce((sum, pair, i) => {
  const v = parseInt(pair, 16) / 255;
  return sum + [.2126, .7152, .0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
}, 0);
const rows = new Map();
for (const button of simple) {
  const y = Math.round(button.getBoundingClientRect().top);
  if (!rows.has(y)) rows.set(y, []);
  rows.get(y).push(button);
}
check(rows.size === 3, "默认表格色板应有三行");
for (const row of rows.values()) {
  row.sort((a,b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
  check(row.length === 4 && row.every((button,i) => i === 0 || luminance(row[i-1]) > luminance(button)),
    "表格每行应有四种颜色，按从左到右由浅至深排列");
}
checkArrows(simple, "表格常用");
const selectedCells = [...body.querySelectorAll("tbody td")];
simple[5].click();
check(selectedCells.every(td => td.dataset.inkFill === simple[5].dataset.color), "常用色没有应用到整行");
menu.querySelector('[data-color=""]').click();
check(selectedCells.every(td => !td.dataset.inkFill), "默认面板无法清除整行填色");
more.click();
check(more.getAttribute("aria-expanded") === "true" && visible(hex) && visible(menu.querySelector('input[type="color"]')),
  "更多颜色未展开自定义颜色控件");
checkSwatches("表格", menu);
more.click();
check(swatches(menu).length === 12 && !visible(hex) && selectedCells.every(td => !td.dataset.inkFill),
  "收起更多颜色后应返回常用色板并保留原有填色");
more.click();
const basicColors = new Set(simple.map(button => button.dataset.color));
const extra = swatches(menu).find(button => !basicColors.has(button.dataset.color)), fill = extra.dataset.color;
extra.click();
check(selectedCells.every(td => td.dataset.inkFill === fill), "扩展预设没有应用到整行");
menu.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true, cancelable:true}));
check(!visible(menu), "按 Esc 后选区面板仍然显示");
cell.dispatchEvent(new PointerEvent("pointermove", {bubbles:true, clientX:rect.left + 8, clientY:rect.top + 8}));
edgeButton("row-select").click();
check(visible(more) && more.getAttribute("aria-expanded") === "false" && swatches(menu).length === 12,
  "重新打开表格选区时应恢复默认色板");
const markdown = await window.ink.flush();
check(markdown.includes('<span style="color:' + ink + '">更新</span>') &&
  markdown.includes("1.0=" + fill) && markdown.includes("1.1=" + fill), "新增字色或底色没有写入 Markdown");
window.ink.load(markdown);
check(body.querySelector("p [data-ink-color]")?.dataset.inkColor === ink &&
  [...body.querySelectorAll("tbody td")].every(td => td.dataset.inkFill === fill), "回读后新增预设颜色丢失");
return true;
