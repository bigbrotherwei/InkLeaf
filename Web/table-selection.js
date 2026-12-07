"use strict";

function installTableSelection(editor, publish) {
  const state = editor.vditor, body = state.wysiwyg.element, panel = state.wysiwyg.popover;
  const chrome = document.createElement("div");
  chrome.id = "table-edges";
  chrome.setAttribute("role", "group");
  chrome.setAttribute("aria-label", "表格行列操作");
  document.body.append(chrome);
  const paint = document.createElement("style");
  document.head.append(paint);
  const marks = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  marks.classList.add("table-edge-marks");
  marks.setAttribute("aria-hidden", "true");
  const corners = document.createElementNS(marks.namespaceURI, "path");
  marks.append(corners);
  chrome.append(marks);
  const menu = document.createElement("div");
  menu.className = "table-axis-menu";
  menu.setAttribute("role", "toolbar");
  menu.setAttribute("aria-label", "表格选区操作");
  chrome.append(menu);

  function button(action, label, parent) {
    const item = document.createElement("button");
    item.type = "button";
    item.dataset.tableAction = action;
    item.setAttribute("aria-label", label);
    item.title = label;
    parent.append(item);
    return item;
  }

  const cornerGrip = button("table-select", "选择整个表格", chrome);
  const rowGrip = button("row-select", "选择整行", chrome);
  const colGrip = button("col-select", "选择整列", chrome);
  const addRow = button("row-append", "在表格底部添加一行", chrome);
  const addCol = button("col-append", "在表格右侧添加一列", chrome);
  cornerGrip.innerHTML = contextIcon("table-select");
  rowGrip.innerHTML = contextIcon("row-select");
  colGrip.innerHTML = contextIcon("col-select");
  addRow.innerHTML = addCol.innerHTML = contextIcon("append");
  const heading = document.createElement("div");
  heading.className = "table-menu-heading";
  heading.innerHTML = inkIcon("table") + "<strong>单元格格式</strong>";
  const count = document.createElement("span");
  count.className = "table-axis-count";
  heading.append(count);
  const structure = document.createElement("div");
  structure.className = "table-menu-structure";
  const moveGrips = {};
  for (const [axis, name] of [["row","行"], ["col","列"]]) {
    const move = button(axis + "-move", "拖动移动所选" + name, structure);
    move.title += axis === "row" ? "（⌥↑ / ⌥↓）" : "（⌥← / ⌥→）";
    move.innerHTML = inkGlyph('<path d="M12 3v18m-4-4 4 4 4-4M8 7l4-4 4 4"/>');
    moveGrips[axis] = move;
  }
  for (const [action, label] of [
    ["row-before", "上方插入"], ["row-after", "下方插入"],
    ["col-before", "左侧插入"], ["col-after", "右侧插入"]
  ]) button(action, label, structure).innerHTML = contextIcon(action);
  rowGrip.title = "点击选行，上下拖动连选，Shift 扩展，⌘ 增减";
  colGrip.title = "点击选列，左右拖动连选，Shift 扩展，⌘ 增减";
  for (const [axis, label] of [["row", "删除行"], ["col", "删除列"]]) {
    button(axis + "-delete", label, structure).innerHTML = contextIcon("remove");
  }
  button("rect-clear", "清除所选单元格内容", structure).innerHTML = contextIcon("remove");

  const formatting = document.createElement("div");
  formatting.className = "table-menu-format";
  const alignments = document.createElement("div");
  alignments.className = "table-menu-alignment";
  alignments.setAttribute("role", "group");
  alignments.setAttribute("aria-label", "选区文字对齐");
  for (const [id, label] of [["left", "左对齐"], ["center", "居中"], ["right", "右对齐"]]) {
    const item = button("align-" + id, label, alignments);
    item.dataset.alignColumn = "";
    item.dataset.type = id;
    item.innerHTML = contextIcon(id);
  }
  const opsTitle = document.createElement("span");
  opsTitle.className = "table-menu-label";
  opsTitle.textContent = "行列操作";
  formatting.innerHTML = '<span class="table-menu-label">水平对齐</span>';
  formatting.append(alignments, opsTitle, structure);
  const sizes = document.createElement("div");
  sizes.className = "table-menu-dimensions";
  const dimensions = {};
  for (const [axis, name] of [["row", "行"], ["col", "列"]]) {
    const label = document.createElement("label"), input = document.createElement("input");
    label.textContent = name;
    input.type = "number";
    input.min = "1";
    input.setAttribute("aria-label", "表格" + name + "数");
    input.onchange = () => resizeTable(axis, input);
    input.onkeydown = event => {
      if (event.key === "Enter") { event.preventDefault(); input.blur(); }
    };
    label.append(input);
    sizes.append(label);
    dimensions[axis] = input;
  }
  const colors = document.createElement("div");
  colors.className = "table-menu-colors";
  const fillPalette = createInkColorPalette(colors, "fill", fillSelection, draw);
  const resetColor = colors.querySelector('[data-color=""]');
  const moreColors = colors.querySelector(".ink-color-more");
  colors.querySelector(".ink-color-head").append(moreColors);
  colors.append(resetColor);
  menu.append(heading, formatting, colors, sizes);

  let hover = null, selection = null, returnCaret = null, dragPreview = null;
  const formattingButton = '.vditor-toolbar button:is([data-type="bold"],[data-type="italic"],[data-type="strike"],[data-type="inline-code"],[data-type="text-color"])';
  // After an insert, keep the same controls available while the new cell accepts typing.
  let inserted = null;
  let modifiedCell = null;
  function editingCell() {
    const cell = tableCell();
    return cell && body.contains(cell) && cell.closest("table")?.matches("table[data-block]") ? cell : null;
  }
  function caretIn(cell) {
    if (selection?.cell === cell && returnCaret) return returnCaret;
    const sel = getSelection();
    return sel.rangeCount && sel.isCollapsed && cell.contains(sel.focusNode) ? sel.getRangeAt(0).cloneRange() : null;
  }
  function focusAt(el, caret = null) {
    body.focus({preventScroll: true});
    if (caret && el.contains(caret.startContainer)) getSelection().collapse(caret.startContainer, caret.startOffset);
    else getSelection().collapse(el, 0);
    state.wysiwyg.range = getSelection().getRangeAt(0).cloneRange();
  }
  function clear() {
    if (!selection && !inserted) return;
    fillPalette.collapse();
    selection = inserted = returnCaret = null;
    paint.textContent = "";
    delete panel.dataset.tableAxisSelected;
  }
  let nearbyGrip = null;
  function showGrip(grip) {
    if (nearbyGrip === grip) return;
    nearbyGrip?.removeAttribute("data-near");
    nearbyGrip = grip;
    grip?.setAttribute("data-near", "");
  }
  function reset() {
    for (const cancel of cancelDrags) cancel();
    clear();
    hover = null;
    showGrip(null);
    chrome.hidden = true;
  }
  function indexOf(cell, axis) {
    return axis === "row" ? cell.parentElement.rowIndex : cell.cellIndex;
  }
  function cellAt(cell, axis, index) {
    const table = cell.closest("table");
    return axis === "row" ? table.rows[index].cells[cell.cellIndex] : cell.parentElement.cells[index];
  }
  function selectedCells({cell, axis, indexes, firstRow, lastRow, firstCol, lastCol}) {
    const table = cell.closest("table");
    if (axis === "rect") {
      const result = [];
      for (let r = firstRow; r <= lastRow; r++) {
        for (let c = firstCol; c <= lastCol; c++) result.push(table.rows[r].cells[c]);
      }
      return result;
    }
    return [...table.rows].flatMap(row => [...row.cells].filter(td => axis === "table" || indexes.has(indexOf(td, axis))));
  }
  function rangeIndexes(anchor, index, base) {
    const indexes = new Set(base);
    for (let n = Math.min(anchor, index); n <= Math.max(anchor, index); n++) indexes.add(n);
    return indexes;
  }
  function sameAxis(cell, axis) {
    return selection?.axis === axis && selection.cell.closest("table") === cell.closest("table") ? selection : null;
  }
  function select(cell, axis, modifiers = {}) {
    const index = axis === "table" ? 0 : indexOf(cell, axis);
    const current = sameAxis(cell, axis);
    const multiple = axis !== "table" && (modifiers.metaKey || modifiers.ctrlKey);
    const anchor = current && modifiers.shiftKey ? current.anchor : index;
    let indexes = new Set([index]);
    if (current && modifiers.shiftKey) {
      indexes = rangeIndexes(anchor, index, multiple ? current.indexes : null);
    } else if (current && multiple) {
      indexes = new Set(current.indexes);
      if (indexes.has(index)) indexes.delete(index); else indexes.add(index);
    } else if (current?.indexes.size === 1 && current.indexes.has(index)) {
      indexes.clear();
    }
    if (indexes.size && !indexes.has(index)) cell = cellAt(cell, axis, [...indexes].pop());
    applySelection({cell, axis, anchor, indexes});
  }
  function applySelection(scope, release) {
    const {cell, indexes} = scope;
    if (release) scope.menuAnchor = captureMenuAnchor(cell, release);
    const caret = caretIn(cell);
    clear();
    focusAt(cell, caret);
    if (indexes && !indexes.size) { draw(); return; }
    selection = scope;
    returnCaret = caret;
    updateSelectionStyle(selection);
    refreshFormatting(selection);
    draw();
  }

  function updateSelectionStyle(scope) {
    const {cell, axis, indexes} = scope, table = cell.closest("table");
    panel.dataset.tableAxisSelected = "";
    const prefix = editorSelectorFor(table);
    const rows = prefix + " > :is(thead,tbody,tfoot) > tr";
    const bases = [];
    const edges = [];
    if (axis === "table") bases.push(rows + " > :is(th,td)");
    else if (axis === "rect") {
      const columns = " > :nth-child(n+" + (scope.firstCol+1) + "):nth-child(-n+" + (scope.lastCol+1) + ")";
      for (const section of table.children) {
        if (!section.rows?.length) continue;
        const start = section.rows[0].rowIndex;
        const lo = Math.max(0, scope.firstRow-start), hi = Math.min(section.rows.length-1, scope.lastRow-start);
        if (lo > hi) continue;
        const row = editorSelectorFor(section) + " > tr";
        const band = row + ":nth-child(n+" + (lo+1) + "):nth-child(-n+" + (hi+1) + ")";
        bases.push(band + columns);
        const edge = (selector, side) => edges.push(selector + "{--rect-" + side + ":var(--ink-cell-selection,var(--table-selection-edge))}");
        edge(band + " > :nth-child(" + (scope.firstCol+1) + ")", "left");
        edge(band + " > :nth-child(" + (scope.lastCol+1) + ")", "right");
        if (start + lo === scope.firstRow) edge(row + ":nth-child(" + (lo+1) + ")" + columns, "top");
        if (start + hi === scope.lastRow) edge(row + ":nth-child(" + (hi+1) + ")" + columns, "bottom");
      }
    }
    else {
      // A dragged range shares one CSS rule per table section, even when
      // the selection stretches across hundreds of rows.
      const sorted = [...indexes].sort((a, b) => a - b);
      for (let i = 0; i < sorted.length; i++) {
        const first = sorted[i], section = axis === "row" ? table.rows[first].parentElement : null;
        while (sorted[i+1] === sorted[i]+1 && (!section || table.rows[sorted[i+1]].parentElement === section)) i++;
        const start = (section ? table.rows[first].sectionRowIndex : first) + 1;
        const end = start + sorted[i] - first;
        const nth = start === end ? ":nth-child(" + start + ")" :
          ":nth-child(n+" + start + "):nth-child(-n+" + end + ")";
        bases.push(section ? editorSelectorFor(section) + " > tr" + nth + " > :is(th,td)" : rows + " > " + nth);
      }
    }
    // Mark each selected row or column inside its padding, leaving its grid lines visible.
    const inset = axis === "row" ? "0 2px" : axis === "col" ? "2px 0" : "0 0 0 2px";
    paint.textContent = bases.map(sel => sel + ":not([data-ink-fill])").join(",") + "{background-color:var(--table-selection-fill)!important}" +
      (axis === "rect" ? edges.join("") + bases.join(",") + "{box-shadow:inset 2px 0 var(--rect-left,transparent)," +
        "inset -2px 0 var(--rect-right,transparent),inset 0 2px var(--rect-top,transparent),inset 0 -2px var(--rect-bottom,transparent)}"
        : bases.map(sel => sel + "[data-ink-fill]").join(",") + "{box-shadow:inset " + inset + " var(--ink-cell-selection)}");
  }

  function cells() {
    return selection?.cell.isConnected ? selectedCells(selection) : [];
  }
  function focus() {
    if (selection?.cell.isConnected) focusAt(selection.cell, returnCaret);
  }

  function refreshFormatting(scope) {
    const table = scope.cell.closest("table");
    dimensions.row.value = table.rows.length;
    dimensions.col.value = table.rows[0].cells.length;
    refreshAlignment(menu, scope);
    const cells = selectedCells(scope);
    const color = cells[0]?.dataset.inkFill || "";
    fillPalette.setCurrent(cells.every(cell => (cell.dataset.inkFill || "") === color) ? color : "");
    resetColor.hidden = !cells.some(cell => cell.dataset.inkFill);
  }

  function fillSelection(color) {
    const scope = selection || inserted;
    if (!scope?.cell.isConnected) return;
    const cells = selectedCells(scope);
    if (cells.every(cell => (cell.dataset.inkFill || "") === color)) return;
    const control = document.activeElement;
    focusAt(scope.cell, returnCaret);
    state.undo.addToUndoStack(state);
    for (const cell of cells) setTableCellFill(cell, color);
    state.undo.addToUndoStack(state);
    fillPalette.setCurrent(color);
    resetColor.hidden = !color;
    draw();
    if (colors.contains(control)) control.focus({preventScroll:true});
    publish();
  }

  function insert(cell, axis, before) {
    const table = cell.closest("table"), row = cell.parentElement, col = cell.cellIndex;
    if (axis === "col") {
      const index = col + (before ? 0 : 1);
      for (const tr of table.rows) {
        const added = document.createElement(tr.cells[col].localName);
        tr.insertBefore(added, tr.cells[index] || null);
      }
      return row.cells[index];
    }
    const section = table.tBodies[0] || table.createTBody();
    const added = document.createElement("tr");
    for (const header of table.rows[0].cells) {
      const td = document.createElement("td");
      for (const name of ["align", "data-ink-width"]) {
        if (header.hasAttribute(name)) td.setAttribute(name, header.getAttribute(name));
      }
      if (header.dataset.inkWidth) td.style.setProperty("--ink-column-width", header.dataset.inkWidth + "px");
      added.append(td);
    }
    if (cell.tagName === "TH") {
      section.prepend(added);
      if (before) {
        for (const header of row.cells) {
          const td = added.cells[header.cellIndex];
          td.append(...header.childNodes);
          if (header.dataset.inkAlign) {
            td.dataset.inkAlign = header.dataset.inkAlign;
            delete header.dataset.inkAlign;
          }
          if (header.dataset.inkFill) {
            setTableCellFill(td, header.dataset.inkFill);
            setTableCellFill(header, "");
          }
        }
        return cell;
      }
    } else if (before) row.before(added);
    else row.after(added);
    return added.cells[col];
  }
  function remove(cell, axis) {
    const table = cell.closest("table"), row = cell.parentElement, col = cell.cellIndex;
    if ((axis === "row" && table.rows.length === 1) || (axis === "col" && row.cells.length === 1)) {
      const line = document.createElement("p");
      line.dataset.block = "0";
      table.replaceWith(line);
      return line;
    }
    if (axis === "col") {
      const next = row.cells[col+1] || row.cells[col-1];
      for (const tr of table.rows) tr.deleteCell(col);
      return next;
    }
    let next;
    if (cell.tagName === "TH") {
      const promoted = table.rows[1];
      for (const header of row.cells) {
        const td = promoted.cells[header.cellIndex];
        header.replaceChildren(...td.childNodes);
        if (td.dataset.inkAlign) header.dataset.inkAlign = td.dataset.inkAlign;
        else delete header.dataset.inkAlign;
        setTableCellFill(header, td.dataset.inkFill || "");
      }
      promoted.remove();
      next = cell;
    } else {
      next = (table.rows[row.rowIndex+1] || table.rows[row.rowIndex-1]).cells[col];
      row.remove();
    }
    for (const section of [...table.tBodies]) if (!section.rows.length) section.remove();
    return next;
  }
  function change(cell, axis, action) {
    const table = cell.closest("table");
    if (action === "append") {
      cell = axis === "row" ? table.rows[table.rows.length-1].cells[cell.cellIndex] :
        cell.parentElement.cells[cell.parentElement.cells.length-1];
    }
    const indexes = [...(selection?.axis === axis ? selection.indexes : [indexOf(cell, axis)])].sort((a, b) => b - a);
    if (action === "before" || action === "after") cell = cellAt(cell, axis, action === "before" ? indexes.at(-1) : indexes[0]);
    clear();
    focusAt(cell);
    state.undo.addToUndoStack(state);
    let next = cell;
    if (action === "delete") {
      for (const index of indexes) next = remove(cellAt(next, axis, index), axis);
    } else next = insert(cell, axis, action === "before");
    focusAt(next);
    next.scrollIntoView({block: "nearest", inline: "nearest"});
    hover = next.matches("td,th") ? next : null;
    next.dispatchEvent(new MouseEvent("click", {bubbles:true}));
    if ((action === "before" || action === "after") && hover) {
      inserted = {cell: next, axis, indexes: new Set([indexOf(next, axis)])};
      panel.dataset.tableAxisSelected = "";
      refreshFormatting(inserted);
    }
    state.undo.addToUndoStack(state);
    publish();
    draw();
  }

  const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
  function captureMenuAnchor(cell, release) {
    const table = cell.closest("table"), grid = table.getBoundingClientRect(), area = body.parentElement.getBoundingClientRect();
    const x = clamp(release.clientX, Math.max(area.left,grid.left-16), Math.min(area.right,grid.right+16)-1);
    const y = clamp(release.clientY, Math.max(area.top,grid.top-17), Math.min(area.bottom,grid.bottom+19)-1);
    // Axis handles can finish over a different column/row from the one where
    // the gesture began. Attach the point to the cell actually underneath.
    const hit = document.elementFromPoint(
      clamp(x, Math.max(grid.left, area.left)+1, Math.min(grid.right, area.right)-1),
      clamp(y, Math.max(grid.top, area.top)+1, Math.min(grid.bottom, area.bottom)-1)
    )?.closest("td,th");
    const target = hit?.closest("table") === table ? hit : cell;
    const box = target.getBoundingClientRect();
    return {cell:target, u:(x-box.left)/box.width, v:(y-box.top)/box.height};
  }
  function place(el, x, y) {
    el.style.transform = "translate(" + Math.round(x) + "px," + Math.round(y) + "px)";
  }
  function gripCell() {
    const anchor = selection?.cell || inserted?.cell || hover || editingCell();
    return selection && hover?.closest("table") === anchor?.closest("table") ? hover : anchor;
  }
  // The edge buttons live outside both scrollers. Only those buttons need to
  // route a wheel gesture; the grid and the scrollable format menu stay native.
  chrome.addEventListener("wheel", event => {
    if (event.ctrlKey || !event.cancelable || event.target.closest("button")?.parentElement !== chrome) return;
    const table = gripCell()?.closest("table");
    if (!table) return;
    let x = event.deltaX, y = event.deltaY;
    if (event.shiftKey && !x) { x = y; y = 0; }
    const line = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? parseFloat(getComputedStyle(body).lineHeight) : 1;
    const page = event.deltaMode === WheelEvent.DOM_DELTA_PAGE;
    event.preventDefault();
    table.scrollLeft += x * (page ? table.clientWidth : line);
    body.scrollTop += y * (page ? body.clientHeight : line);
  }, {passive: false});
  function drawCorners(table, grid, area, scope) {
    let squares = "";
    if (scope?.axis === "rect") {
      const first = table.rows[scope.firstRow].cells[scope.firstCol].getBoundingClientRect();
      const last = table.rows[scope.lastRow].cells[scope.lastCol].getBoundingClientRect();
      for (const [x,y] of [[first.left+1,first.top+1],[last.right-1,last.bottom-1]]) {
        if (x >= Math.max(grid.left,area.left) && x <= Math.min(grid.right,area.right) && y >= area.top && y <= area.bottom)
          squares += "M"+(x-3)+" "+(y-3)+"h6v6h-6z ";
      }
    }
    if (corners.getAttribute("d") !== squares) corners.setAttribute("d", squares);
  }
  function pressed(grip, active) {
    const value = String(active);
    if (grip.getAttribute("aria-pressed") !== value) grip.setAttribute("aria-pressed", value);
  }
  function hideControl(control, hidden) {
    if (control.hidden !== hidden) control.hidden = hidden;
  }
  let lastAnchor = null;
  function draw() {
    if (chrome.hasAttribute("data-reordering")) return;
    const scope = dragPreview || selection || inserted;
    const cell = dragPreview?.cell || gripCell(), anchor = scope?.cell || cell;
    lastAnchor = cell;
    if (!cell?.isConnected || composing) {
      if (!chrome.hidden) chrome.hidden = true;
      return;
    }
    const table = cell.closest("table"), grid = table.getBoundingClientRect(), box = cell.getBoundingClientRect();
    const area = body.parentElement.getBoundingClientRect();
    const top = Math.max(box.top, area.top), bottom = Math.min(box.bottom, area.bottom);
    const left = Math.max(box.left, grid.left, area.left), right = Math.min(box.right, grid.right, area.right);
    if (top >= bottom || left >= right) {
      if (!chrome.hidden) chrome.hidden = true;
      return;
    }
    if (chrome.hidden) chrome.hidden = false;
    const x = (left+right)/2, y = (top+bottom)/2;
    const cap = Math.max(grid.top, area.top + 17);
    const gutter = Math.max(area.left, grid.left - 16);
    drawCorners(table, grid, area, scope);
    place(cornerGrip, gutter, cap - 17);
    pressed(cornerGrip, selection?.axis === "table");
    place(rowGrip, gutter, clamp(y - 16, area.top, area.bottom - 32));
    place(colGrip, clamp(x - 16, grid.left, grid.right - 32), cap - 17);
    const highlighted = dragPreview || selection;
    pressed(rowGrip, highlighted?.axis === "row" && highlighted.indexes.has(indexOf(cell, "row")));
    pressed(colGrip, highlighted?.axis === "col" && highlighted.indexes.has(indexOf(cell, "col")));
    hideControl(addRow, !!scope || cell.parentElement.rowIndex !== table.rows.length-1 || grid.bottom + 19 > area.bottom);
    hideControl(addCol, !!scope || cell.cellIndex !== cell.parentElement.cells.length-1 || box.right > grid.right + 1);
    if (!addRow.hidden) place(addRow, x - 16, grid.bottom);
    if (!addCol.hidden) place(addCol, box.right, y - 16);
    hideControl(menu, !scope || !!dragPreview);
    if (!menu.hidden) {
      if (menu.dataset.axis !== scope.axis) menu.dataset.axis = scope.axis;
      const unit = scope.axis === "row" ? " 行" : " 列";
      const label = scope.axis === "rect" ? (scope.lastRow-scope.firstRow+1) + " 行 × " + (scope.lastCol-scope.firstCol+1) + " 列" :
        scope.axis === "table" ? "整张表格" : selection?.indexes.size > 1 ? selection.indexes.size + unit : "第 " + (indexOf(anchor, scope.axis) + 1) + unit;
      if (count.textContent !== label) count.textContent = label;
      for (const item of structure.querySelectorAll("button")) {
        const [axis, command] = item.dataset.tableAction.split("-");
        hideControl(item, scope.axis === "rect" || scope.axis === "table"
          ? !(command === "after" || (command === "clear" && axis === scope.axis))
          : axis !== scope.axis || (command === "move" && !selection));
      }
      menu.style.maxWidth = Math.max(1, area.width - 8) + "px";
      menu.style.maxHeight = Math.max(1, area.height - 8) + "px";
      placeMenu(anchor, scope, grid, area);
    }
  }

  function placeMenu(cell, scope, grid, area) {
    const axis = scope.axis;
    const box = cell.getBoundingClientRect(), w = menu.offsetWidth, h = menu.offsetHeight, gap = 4;
    if (scope.menuAnchor?.cell.isConnected) {
      const pin = scope.menuAnchor, hit = pin.cell.getBoundingClientRect();
      const x = hit.left + pin.u*hit.width, y = hit.top + pin.v*hit.height;
      if (x < Math.max(area.left, grid.left-16) || x > Math.min(area.right, grid.right+16) ||
          y < Math.max(area.top, grid.top-17) || y > Math.min(area.bottom, grid.bottom+19)) {
        menu.hidden = true;
        return;
      }
      const margin = 8;
      const maxX = area.right - w - gap, maxY = area.bottom - h - gap;
      const below = y + margin, above = y - margin - h;
      let left = x - 16, top = below;
      if (below > maxY && above >= area.top + gap) top = above;
      else if (below > maxY && (x-w-margin >= area.left+gap || x+margin <= maxX)) {
        left = x - area.left > area.right - x ? x - w - margin : x + margin;
        top = y - h/2;
      } else if (below > maxY) {
        // At minimum window size keep every action reachable by scrolling
        // the panel on the roomier side of the release point.
        const roomBelow = area.bottom-gap-below, roomAbove = y-margin-area.top-gap;
        menu.style.maxHeight = Math.max(1, roomBelow, roomAbove) + "px";
        place(menu, clamp(left, area.left+gap, maxX), roomBelow >= roomAbove ? below : y-margin-menu.offsetHeight);
        return;
      }
      place(menu, clamp(left, area.left+gap, maxX), clamp(top, area.top+gap, maxY));
      return;
    }
    const cellLeft = Math.max(box.left, grid.left, area.left);
    const cellRight = Math.min(box.right, grid.right, area.right);
    const top = Math.max(box.top, area.top), bottom = Math.min(box.bottom, area.bottom);
    const header = axis === "col" || axis === "table";
    const gripTop = Math.max(grid.top - 17, area.top);
    let x = axis === "row" || axis === "table" ? grid.left :
      axis === "col" ? (cellLeft + cellRight) / 2 - 16 : cellLeft;
    let y = (header ? gripTop : top) - h - gap;
    if (y < area.top + gap) {
      if (header && grid.top + h + gap <= top) {
        y = Math.max(area.top + 17, grid.top) + gap;
      } else if (bottom + h + gap <= area.bottom) {
        y = bottom + gap;
      } else if (cellRight + w + gap <= area.right || cellLeft - w - gap >= area.left) {
        x = cellRight + w + gap <= area.right ? cellRight + gap : cellLeft - w - gap;
        y = (top + bottom - h) / 2;
      } else {
        y = top - area.top >= area.bottom - bottom ? top - h - gap : bottom + gap;
      }
    }
    // An unusually tall row can span the viewport. Keep its compact toolbar
    // beside the visible row handle instead of pinning it to a distant edge.
    if (axis === "row" && bottom - top > 96) {
      x = grid.left + gap;
      y = (top + bottom - h) / 2;
    }
    place(menu, clamp(x, area.left + gap, area.right - w - gap),
                 clamp(y, area.top + gap, area.bottom - h - gap));
  }

  function alignmentCells(scope) {
    if (!scope?.cell.isConnected) return [];
    if (scope.indexes || scope.axis === "rect" || scope.axis === "table") return selectedCells(scope);
    return selectedCells({...scope, indexes: new Set([indexOf(scope.cell, scope.axis)])});
  }
  function refreshAlignment(container, scope) {
    const cells = alignmentCells(scope);
    for (const item of container.querySelectorAll("[data-align-column]")) {
      const current = cells.length > 0 && cells.every(cell =>
        (cell.dataset.inkAlign || cell.align || "left") === item.dataset.type);
      item.setAttribute("aria-pressed", String(current));
      item.disabled = current;
    }
  }
  function setAlignment(direction, scope) {
    const cells = alignmentCells(scope);
    if (!cells.length) return;
    focusAt(scope.cell, returnCaret);
    state.undo.addToUndoStack(state);
    for (const cell of cells) {
      // The native align attribute is the column's pipe-table setting. A row
      // may override it without changing that column's other cells.
      const custom = scope.axis === "row" || scope.axis === "rect";
      if (custom && direction !== (cell.align || "left")) {
        cell.dataset.inkAlign = direction;
      } else {
        delete cell.dataset.inkAlign;
        if (!custom) cell.align = direction;
      }
    }
    state.undo.addToUndoStack(state);
    refreshAlignment(menu, scope);
    publish();
  }
  function clearCellContents(scope) {
    focusAt(scope.cell);
    state.undo.addToUndoStack(state);
    for (const cell of selectedCells(scope)) cell.replaceChildren();
    focusAt(scope.cell);
    state.undo.addToUndoStack(state);
    publish();
  }
  function resizeTable(axis, input) {
    const scope = selection || inserted;
    if (!scope?.cell.isConnected) return;
    const table = scope.cell.closest("table"), rows = table.rows;
    const size = () => axis === "row" ? rows.length : rows[0].cells.length;
    const other = axis === "row" ? rows[0].cells.length : rows.length;
    const target = input.valueAsNumber;
    if (!Number.isSafeInteger(target) || target < 1 || target * other > 10000 || target === size()) {
      input.value = size();
      return;
    }
    const r = scope.cell.parentElement.rowIndex, c = scope.cell.cellIndex;
    focusAt(scope.cell, returnCaret);
    state.undo.addToUndoStack(state);
    while (size() !== target) {
      const last = axis === "row" ? rows[rows.length - 1].cells[0] : rows[0].cells[rows[0].cells.length - 1];
      if (size() < target) insert(last, axis, false);
      else remove(last, axis);
    }
    scope.cell = rows[Math.min(r, rows.length - 1)].cells[Math.min(c, rows[0].cells.length - 1)];
    if (axis === scope.axis) {
      scope.indexes = new Set([...scope.indexes].filter(index => index < target));
      if (!scope.indexes.size) scope.indexes.add(indexOf(scope.cell, axis));
      if (!scope.indexes.has(indexOf(scope.cell, axis))) scope.cell = cellAt(scope.cell, axis, [...scope.indexes][0]);
      scope.anchor = indexOf(scope.cell, axis);
    }
    hover = scope.cell;
    focusAt(scope.cell, returnCaret);
    if (selection) updateSelectionStyle(selection);
    refreshFormatting(scope);
    state.undo.addToUndoStack(state);
    publish();
    draw();
  }

  const cancelDrags = [[rowGrip, "row"], [colGrip, "col"]].map(([grip, axis]) => {
    let extend, additive;
    return installTableAxisDrag(grip, axis, body, {
      onStart(event) {
        const cell = gripCell();
        if (!cell?.isConnected || composing) return null;
        extend = event.shiftKey;
        additive = event.metaKey || event.ctrlKey;
        return cell;
      },
      onRange(start, end) {
        const current = sameAxis(start, axis);
        const anchor = extend && current ? current.anchor : indexOf(start, axis);
        const indexes = rangeIndexes(anchor, end, additive && current ? current.indexes : null);
        dragPreview = {cell: cellAt(start, axis, end), axis, anchor, indexes};
        updateSelectionStyle(dragPreview);
        draw();
      },
      onEnd(cancelled, release) {
        const scope = dragPreview;
        dragPreview = null;
        if (!cancelled && scope?.cell.isConnected) {
          hover = scope.cell;
          applySelection(scope, release);
        } else {
          if (selection?.cell.isConnected) updateSelectionStyle(selection);
          else {
            paint.textContent = "";
            panel.toggleAttribute("data-table-axis-selected", !!inserted?.cell.isConnected);
          }
          draw();
        }
      }
    });
  });
  cancelDrags.push(installTableRectangle(body, {
    preview(scope) {
      dragPreview = scope;
      updateSelectionStyle(scope);
      draw();
    },
    finish(cancelled, start, release) {
      const scope = dragPreview;
      dragPreview = null;
      if (scope?.cell.isConnected && !cancelled) { hover = scope.cell; applySelection(scope, release); }
      else {
        paint.textContent = "";
        delete panel.dataset.tableAxisSelected;
        if (start.isConnected) focusAt(start);
        draw();
      }
    }
  }));
  installTableClipboard(editor, {scope: () => selection, focusAt, insert, publish,
    afterPaste(cell) { clear(); hover = cell; draw(); }});
  for (const axis of ["row", "col"]) {
    cancelDrags.push(installTableReorder(moveGrips[axis], axis, body, chrome, {
      scope: () => selection, draw,
      move(scope, order) {
        focusAt(scope.cell, returnCaret);
        state.undo.addToUndoStack(state);
        const moved = reorderTableAxis(scope, order);
        hover = moved.cell;
        applySelection(moved);
        state.undo.addToUndoStack(state);
        publish();
      }
    }));
  }
  chrome.addEventListener("mousedown", event => {
    if (!event.target.closest("input,label")) event.preventDefault();
  });
  chrome.addEventListener("click", e => {
    const action = e.target.closest("button")?.dataset.tableAction;
    const scope = selection || inserted, cell = scope?.cell || hover || editingCell();
    if (!action || !cell?.isConnected || composing) return;
    if (action.startsWith("align-")) {
      if (scope) setAlignment(action.slice(6), scope);
      return;
    }
    const [axis, command] = action.split("-");
    if (command === "move") return;
    if (command === "select") {
      select(gripCell(), axis, e);
    }
    else if (command === "clear" && scope?.axis === "rect") clearCellContents(scope);
    else if (command === "after" && (scope?.axis === "rect" || scope?.axis === "table")) {
      const table = cell.closest("table");
      const last = axis === "row" ? scope.lastRow ?? table.rows.length-1 :
        scope.lastCol ?? cell.parentElement.cells.length-1;
      change(cellAt(cell, axis, last), axis, command);
    }
    else if (command === "append" || scope?.axis === axis) change(cell, axis, command);
  });
  document.addEventListener("pointermove", e => {
    if (e.buttons || dragPreview) return;
    if (chrome.contains(e.target) || panel.contains(e.target) || e.target.id === "table-column-resize") {
      showGrip(e.target.closest?.('#table-edges > button[data-table-action$="-select"]') || null);
      return;
    }
    const cell = e.target.closest?.("td,th");
    let candidate = cell && body.contains(cell) && cell.closest("table")?.matches("table[data-block]") ? cell : null;
    // Keep a continuous pointer path from the grid across the 16px gutter
    // to each handle, even before the user has clicked a cell.
    if (!candidate && hover?.isConnected) {
      const edge = hover.closest("table").getBoundingClientRect();
      if (e.clientX >= edge.left-16 && e.clientX <= edge.right+16 &&
          e.clientY >= edge.top-17 && e.clientY <= edge.bottom+19) {
        const x = clamp(e.clientX, edge.left + 7, edge.right - 7);
        const y = clamp(e.clientY, edge.top + 2, edge.bottom - 2);
        const inside = document.elementFromPoint(x, y)?.closest("td,th");
        candidate = inside?.closest("table") === hover.closest("table") ? inside : hover;
      }
    }
    // The pointer can enter a handle's gutter directly from outside the table.
    if (!candidate && body.parentElement.contains(e.target)) {
      const x = e.clientX, y = e.clientY;
      for (const [dx, dy] of [[16, 0], [0, 17], [16, 17]]) {
        const nearby = document.elementFromPoint(x + dx, y + dy)?.closest("td,th");
        const table = nearby?.closest("table[data-block]");
        if (!table || !body.contains(table)) continue;
        const grid = table.getBoundingClientRect();
        if (dx ? x < grid.left : y < grid.top) { candidate = nearby; break; }
      }
    }
    const grid = candidate?.closest("table")?.getBoundingClientRect();
    let near = null;
    if (grid && (!selection || selection.cell.closest("table") === candidate.closest("table"))) {
      const cap = Math.max(grid.top, body.parentElement.getBoundingClientRect().top + 17);
      const nearLeft = e.clientX >= grid.left - 16 && e.clientX <= grid.left + 6;
      const nearTop = e.clientY >= cap - 17 && e.clientY <= cap + 6;
      if (nearLeft && nearTop) near = cornerGrip;
      else if (nearLeft && e.clientY >= cap && e.clientY <= grid.bottom) near = rowGrip;
      else if (nearTop && e.clientX >= grid.left && e.clientX <= grid.right) near = colGrip;
    }
    showGrip(near);
    if (hover !== candidate) { hover = candidate; draw(); }
  }, true);
  document.addEventListener("pointerout", e => { if (!e.relatedTarget) showGrip(null); }, true);
  window.addEventListener("blur", () => showGrip(null));
  body.addEventListener("click", e => {
    const cell = e.target.closest?.("td,th");
    hover = cell?.closest("table")?.matches("table[data-block]") ? cell : null;
    draw();
  }, true);
  document.addEventListener("pointerdown", e => {
    modifiedCell = null;
    if (!chrome.contains(e.target)) showGrip(null);
    if ((selection && e.target.closest?.(formattingButton)) || chrome.contains(e.target) || e.target.closest?.("#ink-color-picker")) return;
    const cell = body.contains(e.target) ? e.target.closest?.("td,th") : null;
    if (e.button === 0 && ["row","col"].includes(selection?.axis) && (e.shiftKey || e.metaKey || e.ctrlKey) && cell &&
        cell.closest("table") === selection.cell.closest("table") && !e.target.closest("a[href]")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      modifiedCell = hover = cell;
      select(cell, selection.axis, e);
      return;
    }
    clear();
    hover = cell?.closest("table")?.matches("table[data-block]") ? cell : null;
    if (!hover) chrome.hidden = true;
  }, true);
  document.addEventListener("click", e => {
    if (modifiedCell && modifiedCell.contains(e.target)) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    modifiedCell = null;
  }, true);
  document.addEventListener("selectionchange", () => {
    if (dragPreview) return;
    if ((selection && document.activeElement.closest?.(formattingButton)) || document.activeElement.closest?.("#ink-color-picker") || chrome.contains(document.activeElement)) return;
    const scope = selection || inserted;
    if (scope && (editingCell() !== scope.cell || !getSelection().isCollapsed)) clear();
    draw();
  });
  document.addEventListener("focusin", e => {
    if (selection && e.target.closest?.(formattingButton)) return;
    if (!body.contains(e.target) && !panel.contains(e.target) && !chrome.contains(e.target) && !e.target.closest?.("#ink-color-picker")) reset();
  });
  body.addEventListener("beforeinput", () => { clear(); hover = null; }, true);
  document.addEventListener("keydown", e => {
    if ((dragPreview || chrome.hasAttribute("data-reordering")) && e.key === "Escape") {
      e.preventDefault(); e.stopImmediatePropagation();
      for (const cancel of cancelDrags) cancel();
      return;
    }
    if (composing || e.isComposing || e.target.closest?.("#ink-color-picker")) return;
    if (menu.contains(e.target) && e.key !== "Escape" &&
        (e.target.matches("input") || e.target.closest(".ink-color-swatches") && e.key.startsWith("Arrow"))) return;
    if (selection && ((e.metaKey || e.ctrlKey) && ["b", "i", "c", "v"].includes(e.key.toLowerCase()) ||
        e.target.closest?.(formattingButton) && ["Enter", " "].includes(e.key))) return;
    if (e.altKey && e.target.matches?.('[data-table-action$="-move"]') && e.key.startsWith("Arrow")) return;
    const cell = editingCell();
    if (cell && body.contains(e.target) && e.shiftKey && e.key === "F10") {
      e.preventDefault(); e.stopImmediatePropagation();
      hover = cell; select(cell, "row");
      showGrip(rowGrip);
      rowGrip.focus({preventScroll: true});
      return;
    }
    if (cell && body.contains(e.target) && e.altKey && !e.metaKey && e.key === "Enter") {
      e.preventDefault(); e.stopImmediatePropagation();
      if ((!selection && !inserted) || selection?.axis === "rect") select(cell, "col");
      dimensions.row.focus({preventScroll:true});
      dimensions.row.select();
      return;
    }
    if (e.key === "Tab" && selection && body.contains(e.target)) {
      e.preventDefault(); e.stopImmediatePropagation();
      (e.shiftKey ? colGrip : menu.querySelector("button:not([hidden],:disabled)")).focus({preventScroll: true});
      return;
    }
    if (menu.contains(e.target) && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault(); e.stopImmediatePropagation();
      const buttons = [...menu.querySelectorAll('button:not([hidden],:disabled,[tabindex="-1"])')]
        .filter(button => button.getClientRects().length);
      const step = e.key === "ArrowRight" ? 1 : -1;
      buttons[(buttons.indexOf(e.target) + step + buttons.length) % buttons.length].focus({preventScroll: true});
      return;
    }
    if (chrome.contains(e.target) && ["Tab", " ", "Enter"].includes(e.key)) return;
    if (e.key === "Escape" && (selection || inserted)) {
      e.preventDefault(); e.stopImmediatePropagation();
      showGrip(null);
      const cell = selection?.cell || inserted?.cell, caret = returnCaret || caretIn(cell);
      clear();
      if (cell?.isConnected) focusAt(cell, caret);
      draw();
    } else if (selection && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
               ["Backspace","Delete"].includes(e.key) && selection.cell === editingCell() &&
               (body.contains(e.target) || chrome.contains(e.target))) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (selection.axis === "rect") clearCellContents(selection);
      else if (selection.axis !== "table") change(selection.cell, selection.axis, "delete");
    } else if (!panel.contains(e.target) && !["Alt","Meta","Control","Shift"].includes(e.key)) {
      if (selection || inserted) { clear(); draw(); }
      hover = null;
    }
  }, true);
  function viewportChanged(event) {
    if (!lastAnchor?.isConnected || (event?.type === "scroll" && !event.target.contains(lastAnchor))) return;
    if (!dragPreview) showGrip(null);
    draw();
  }
  document.addEventListener("scroll", viewportChanged, true);
  window.addEventListener("resize", viewportChanged);
  new ResizeObserver(viewportChanged).observe(body.parentElement);
  chrome.hidden = true;
  return {controls: () => queueMicrotask(draw), reset, cells, focus};
}
