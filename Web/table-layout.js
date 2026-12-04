"use strict";

// Target one editor element in a temporary stylesheet without marking up the document.
function editorSelectorFor(element) {
  const parts = [];
  for (let el = element; el.id !== "editor"; el = el.parentElement) {
    parts.unshift(":nth-child(" + (Array.prototype.indexOf.call(el.parentElement.children, el) + 1) + ")");
  }
  return "#editor > " + parts.join(" > ");
}

function setTableCellFill(cell, color) {
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    cell.dataset.inkFill = color.toLowerCase();
    const foreground = inkFillForeground(cell.dataset.inkFill);
    cell.style.setProperty("--ink-cell-fill", cell.dataset.inkFill);
    cell.style.setProperty("--ink-cell-foreground", foreground);
    // A translucent stroke contrasts with the actual fill, including custom colors.
    cell.style.setProperty("--ink-cell-grid", foreground + "52");
    cell.style.setProperty("--ink-cell-selection", foreground === "#ffffff" ? "#c5e2ff" : "#154884");
  } else {
    delete cell.dataset.inkFill;
    cell.style.removeProperty("--ink-cell-fill");
    cell.style.removeProperty("--ink-cell-foreground");
    cell.style.removeProperty("--ink-cell-grid");
    cell.style.removeProperty("--ink-cell-selection");
  }
}

// Store widths, fills, and alignment exceptions beside ordinary pipe tables.
function installTableLayout(editor, publish) {
  const state = editor.vditor;
  const body = state.wysiwyg.element;
  const property = "--ink-column-width";
  const widthMarker = /^<!-- inkleaf-table-widths: (\d{1,6}(?:,\d{1,6})*) -->$/;
  const fillMarker = /^<!-- inkleaf-table-fills: (.+) -->$/;
  const fillEntry = /^(\d{1,6})\.(\d{1,6})=(#[0-9a-f]{6})$/i;
  const alignMarker = /^<!-- inkleaf-table-align: (.+) -->$/;
  const alignEntry = /^(\d{1,6})\.(\d{1,6})=(left|center|right)$/;
  const minWidth = 72;

  function storedWidths(table) {
    const widths = Array(table.rows[0]?.cells.length || 0).fill(0);
    for (const row of table.rows) {
      for (const cell of row.cells) {
        if (!widths[cell.cellIndex]) widths[cell.cellIndex] = Number(cell.dataset.inkWidth) || 0;
      }
      if (widths.every(Boolean)) break;
    }
    return widths;
  }

  function applyWidths(table, widths) {
    for (const row of table.rows) {
      for (const cell of row.cells) {
        const width = widths[cell.cellIndex];
        if (width) {
          // Vditor clears every inline style before normalizing a typed edit.
          // Keep the model on the cell itself so it can restore the presentation.
          cell.dataset.inkWidth = String(width);
          cell.style.setProperty(property, width + "px");
        }
      }
    }
  }

  function showLayout(html) {
    if (!html.includes("inkleaf-table-")) return html;
    const fragment = document.createElement("template");
    fragment.innerHTML = html;
    let changed = false;
    for (const note of fragment.content.querySelectorAll('[data-type="html-block"]')) {
      const table = note.previousElementSibling;
      if (!table?.matches("table[data-block]")) continue;
      const text = note.querySelector(":scope > pre:first-child > code")?.textContent || "";
      const widths = widthMarker.exec(text), fills = fillMarker.exec(text), aligns = alignMarker.exec(text);
      if (widths) applyWidths(table, widths[1].split(",").map(Number));
      else if (fills || aligns) {
        const pattern = fills ? fillEntry : alignEntry;
        const entries = (fills || aligns)[1].split(",").map(entry => pattern.exec(entry));
        if (entries.some(entry => !entry)) continue;
        for (const [, row, col, value] of entries) {
          const cell = table.rows[Number(row)]?.cells[Number(col)];
          if (!cell) continue;
          if (fills) setTableCellFill(cell, value);
          else cell.dataset.inkAlign = value;
        }
      } else continue;
      note.remove();
      changed = true;
    }
    return changed ? fragment.innerHTML : html;
  }

  function layoutNote(text) {
    const note = document.createElement("div");
    note.dataset.type = "html-block";
    note.dataset.block = "0";
    const pre = document.createElement("pre"), code = document.createElement("code");
    code.textContent = "<!-- inkleaf-table-" + text + " -->";
    pre.append(code);
    note.append(pre);
    return note;
  }

  function writeLayout(html) {
    if (!/data-ink-(?:width|fill|align)=/.test(html)) return html;
    const fragment = document.createElement("template");
    fragment.innerHTML = html;
    let changed = false;
    for (const table of fragment.content.querySelectorAll("table[data-block]")) {
      const widths = storedWidths(table);
      const notes = [];
      if (widths.some(Boolean)) notes.push(layoutNote("widths: " + widths.join(",")));
      const fills = [], aligns = [];
      for (const row of table.rows) {
        for (const cell of row.cells) {
          const {inkFill, inkAlign} = cell.dataset;
          const address = row.rowIndex + "." + cell.cellIndex + "=";
          if (inkFill && /^#[0-9a-f]{6}$/i.test(inkFill)) fills.push(address + inkFill);
          if (inkAlign && /^(left|center|right)$/.test(inkAlign)) aligns.push(address + inkAlign);
        }
      }
      if (fills.length) notes.push(layoutNote("fills: " + fills.join(",")));
      if (aligns.length) notes.push(layoutNote("align: " + aligns.join(",")));
      if (notes.length) { table.after(...notes); changed = true; }
    }
    return changed ? fragment.innerHTML : html;
  }

  const lute = state.lute;
  const parse = lute.Md2VditorDOM.bind(lute);
  const serialize = lute.VditorDOM2Md.bind(lute);
  const normalize = lute.SpinVditorDOM.bind(lute);
  lute.Md2VditorDOM = value => showLayout(parse(value));
  lute.VditorDOM2Md = html => serialize(writeLayout(html));
  lute.SpinVditorDOM = html => showLayout(normalize(writeLayout(html)));

  // Vditor inserts and removes cells in place. Surviving cells retain their
  // own widths even when a middle column is added, deleted or shifted.
  new MutationObserver(records => {
    const tables = new Set();
    for (const {target} of records) {
      if (target.matches?.("tr,thead,tbody,table")) tables.add(target.closest("table[data-block]"));
    }
    for (const table of tables) {
      if (table?.isConnected && table.querySelector("[data-ink-width]")) {
        applyWidths(table, storedWidths(table));
      }
    }
  }).observe(body, {subtree: true, childList: true});

  const handle = document.createElement("div");
  handle.id = "table-column-resize";
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", "vertical");
  handle.hidden = true;
  document.body.append(handle);
  // Live feedback is outside the editable DOM, so cancelling, autosave and undo
  // never capture an intermediate drag position.
  const preview = document.createElement("style");
  document.head.append(preview);
  let target = null, drag = null;

  function hide() {
    target = null;
    handle.hidden = true;
  }

  function position() {
    if (!target?.cell.isConnected) { hide(); return; }
    const {cell, table} = target;
    const rect = table.getBoundingClientRect();
    const viewport = body.getBoundingClientRect();
    const x = cell.getBoundingClientRect().right;
    const top = Math.max(rect.top, viewport.top, 0);
    const bottom = Math.min(rect.bottom, viewport.bottom, innerHeight);
    if (top >= bottom || (!drag && (x < rect.left - 1 || x > rect.right + 1))) { handle.hidden = true; return; }
    handle.hidden = false;
    handle.style.left = Math.max(rect.left, Math.min(x, rect.right)) + "px";
    handle.style.top = top + "px";
    handle.style.height = (bottom - top) + "px";
  }

  function hit(event) {
    if (event.target === handle) return target;
    const cell = event.target.closest?.("td,th");
    const table = cell?.closest("table");
    if (!table?.matches("table[data-block]") || !body.contains(table)) return null;
    const box = cell.getBoundingClientRect();
    let edge = cell;
    if (Math.abs(event.clientX - box.right) > 6) {
      if (Math.abs(event.clientX - box.left) > 6 || !cell.previousElementSibling) return null;
      edge = cell.previousElementSibling;
    }
    return {cell: edge, table, index: edge.cellIndex};
  }

  function hover(event) {
    target = hit(event);
    if (!target) { hide(); return; }
    const last = target.index === target.cell.parentElement.cells.length - 1;
    const label = last ? "拖动调整整张表格宽度" : "拖动调整第 " + (target.index + 1) + " 列宽度";
    handle.title = label;
    handle.setAttribute("aria-label", label);
    position();
  }

  function move(x) {
    if (!drag.table.isConnected) { finish(false); return; }
    const delta = x - drag.startX + drag.table.scrollLeft - drag.startScroll;
    const widths = drag.original.slice();
    if (Math.abs(delta) >= 1) {
      if (drag.index === widths.length - 1) {
        const total = widths.reduce((sum, w) => sum + w, 0);
        for (let i = 0; i < widths.length; i++) {
          widths[i] = Math.max(Math.min(minWidth, widths[i]), Math.round(widths[i] * (1 + delta / total)));
        }
      } else {
        widths[drag.index] = Math.max(minWidth, Math.round(widths[drag.index] + delta));
      }
    }
    drag.widths = widths;
    const cells = drag.selector + " > :is(thead,tbody,tfoot) > tr > ";
    preview.textContent = drag.selector + "::before{display:none!important}\n" + widths.map((width, i) =>
      cells + ":nth-child(" + (i + 1) + "){width:" + width + "px!important;min-width:" + width +
      "px!important;max-width:" + width + "px!important}").join("\n");
    position();
  }

  function finish(commit) {
    if (!drag) return;
    const {table, cell, widths, original, pointerId} = drag;
    drag = null;
    preview.textContent = "";
    delete handle.dataset.dragging;
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    if (commit && table.isConnected && widths.some((v, i) => v !== original[i])) {
      // A gutter can be the first click in a freshly opened document. Vditor
      // needs an editor selection to bookmark and restore a layout-only undo.
      const selection = getSelection();
      if (!body.contains(selection.focusNode)) {
        body.focus({preventScroll:true});
        selection.collapse(table.contains(cell) ? cell : table, 0);
      }
      state.undo.addToUndoStack(state);
      applyWidths(table, widths);
      state.undo.addToUndoStack(state);
      publish();
    }
    hide();
  }

  document.addEventListener("pointermove", event => {
    if (!drag) { if (!event.buttons) hover(event); return; }
    if (event.pointerId === drag.pointerId) move(event.clientX);
  }, true);
  document.addEventListener("pointerdown", event => {
    if (drag || event.button !== 0) return;
    hover(event);
    if (!target || handle.hidden) return;
    const {table, cell, index} = target;
    const original = Array.from(table.rows[0].cells, cell => Math.round(cell.getBoundingClientRect().width));
    if (!original[index]) return;
    drag = {table, cell, index, original, widths: original, selector: editorSelectorFor(table),
      startX: event.clientX, startScroll: table.scrollLeft, pointerId: event.pointerId};
    event.preventDefault();
    event.stopPropagation();
    handle.dataset.dragging = "";
    handle.setPointerCapture(event.pointerId);
  }, true);
  document.addEventListener("pointerup", event => {
    if (drag?.pointerId !== event.pointerId) return;
    move(event.clientX);
    finish(true);
  }, true);
  for (const type of ["pointercancel", "lostpointercapture"]) {
    handle.addEventListener(type, event => { if (drag?.pointerId === event.pointerId) finish(false); });
  }
  document.addEventListener("keydown", event => {
    if (drag && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
  }, true);
  window.addEventListener("blur", () => { finish(false); hide(); });
  document.addEventListener("scroll", () => { if (target) position(); }, true);
  window.addEventListener("resize", () => { if (target) position(); });
  return {reset() { finish(false); hide(); }, flush() { finish(true); }};
}
