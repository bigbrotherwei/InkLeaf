"use strict";

// Excel and Numbers quote fields containing tabs, line breaks, or a quote.
function parseTableTSV(source) {
  const text = source.replace(/\r\n?/g, "\n");
  const rows = [];
  let row = [], value = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (text[i + 1] === '"') { value += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !value) {
      quoted = true;
    } else if (c === "\t" || c === "\n") {
      row.push(value);
      value = "";
      if (c === "\n") { rows.push(row); row = []; }
    } else value += c;
  }
  if (quoted) return null;
  if (!text.endsWith("\n") || value || row.length) { row.push(value); rows.push(row); }
  return rows;
}

function tableClipboardText(cell) {
  const copy = cell.cloneNode(true);
  for (const source of copy.querySelectorAll('[data-type="backslash"] > span:first-child, span[data-type="html-entity"] > code')) {
    source.remove();
  }
  for (const br of copy.querySelectorAll("br")) br.replaceWith("\n");
  for (const image of copy.querySelectorAll("img")) image.replaceWith(image.alt);
  return copy.textContent.replace(/\u200b/g, "");
}

function clipboardGrid(data) {
  const plain = data.getData("text/plain");
  const html = data.getData("text/html");
  if (/[\t\r\n]/.test(plain)) {
    const rows = parseTableTSV(plain);
    if (rows && (rows.length > 1 || rows[0]?.length > 1)) return rows;
  }
  if (!/<table[\s>]/i.test(html)) return null;
  const template = document.createElement("template");
  template.innerHTML = html;
  const table = template.content.querySelector("table");
  if (!table?.rows.length) return null;
  return Array.from(table.rows, row => Array.from(row.cells, tableClipboardText));
}

// Vditor serializes punctuation in ordinary text nodes verbatim. Use its
// own inline representations when spreadsheet text must stay literal in MD.
function markdownLiteralFragment(text, prose = false) {
  const fragment = document.createDocumentFragment();
  let previous = 0;
  for (const match of text.matchAll(/\n|\t|^ +| +$|[\\|*_`~\[\]<>&$^=#.+)\-]/gm)) {
    if (match.index > previous) fragment.append(text.slice(previous,match.index));
    const part = match[0];
    if (part === "\n") fragment.append(document.createElement("br"));
    else if (part[0] === " " || part === "\t") {
      const entity = document.createElement("span"), source = document.createElement("code");
      const preview = document.createElement("span"), glyph = document.createElement("code");
      entity.className = "vditor-wysiwyg__block";
      entity.dataset.type = source.dataset.type = "html-entity";
      source.style.display = "none";
      source.textContent = "\u200b" + (part === "\t" ? "&#9;" : "&#32;".repeat(part.length));
      preview.className = "vditor-wysiwyg__preview";
      preview.dataset.render = "2";
      glyph.textContent = part;
      preview.append(glyph);
      entity.append(source, preview);
      fragment.append(entity);
    } else if ("#.+-)".includes(part) && (!prose || match.index > 12 ||
        !/^ {0,3}\d{0,9}$/.test(text.slice(0, match.index)))) {
      fragment.append(part);
    } else {
      const literal = document.createElement("span"), slash = document.createElement("span");
      literal.dataset.type = "backslash";
      slash.textContent = "\\";
      literal.append(slash, part);
      fragment.append(literal);
    }
    previous = match.index + part.length;
  }
  if (previous < text.length) fragment.append(text.slice(previous));
  // Otherwise Lute treats the last BR as WebKit's empty ending placeholder.
  if (text.endsWith("\n")) fragment.append(document.createElement("span"));
  return fragment;
}

function installTableClipboard(editor, {scope, focusAt, insert, afterPaste, publish}) {
  const state = editor.vditor, body = state.wysiwyg.element;
  const cellFor = node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest("td,th");
  function region() {
    const selected = scope(), sel = getSelection();
    const first = selected?.cell || cellFor(sel.anchorNode), last = selected?.cell || cellFor(sel.focusNode);
    const table = first?.closest("table[data-block]");
    if (!table || !body.contains(table) || last?.closest("table") !== table) return null;
    const rows = [...table.rows], cols = Array.from(rows[0].cells, (_, i) => i);
    if (selected) {
      if (selected.axis === "rect") return {table, selected:true,
        rows:rows.slice(selected.firstRow,selected.lastRow+1), cols:cols.slice(selected.firstCol,selected.lastCol+1)};
      return {table, rows: selected.axis === "row" ? rows.filter(r => selected.indexes.has(r.rowIndex)) : rows,
        cols: selected.axis === "col" ? cols.filter(i => selected.indexes.has(i)) : cols, selected:true};
    }
    const r = first.parentElement.rowIndex, s = last.parentElement.rowIndex;
    const c = first.cellIndex, d = last.cellIndex;
    return {table, rows:rows.slice(Math.min(r,s), Math.max(r,s)+1),
      cols:cols.slice(Math.min(c,d), Math.max(c,d)+1), selected:first !== last};
  }
  function inEditor(event) {
    return !event.target.closest?.("input,textarea,select") && (body.contains(event.target) ||
      (scope() && event.target.closest?.("#table-edges")));
  }
  // A row/column selection keeps a collapsed editing caret. WebKit otherwise
  // disables the native Copy command before it ever dispatches a copy event.
  document.addEventListener("beforecopy", event => {
    if (scope() && inEditor(event)) event.preventDefault();
  }, true);
  document.addEventListener("copy", event => {
    if (!inEditor(event) || !event.clipboardData) return;
    const grid = region();
    if (!grid?.selected) return;
    const table = document.createElement("table"), tsv = [];
    for (const row of grid.rows) {
      const tr = table.insertRow(), fields = [];
      for (const i of grid.cols) {
        const value = tableClipboardText(row.cells[i]);
        const td = tr.insertCell();
        for (const [line, text] of value.split("\n").entries()) {
          if (line) td.append(document.createElement("br"));
          td.append(text);
        }
        fields.push(/[\t\n\r"]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value);
      }
      tsv.push(fields.join("\t"));
    }
    event.clipboardData.setData("text/plain", tsv.join("\n"));
    event.clipboardData.setData("text/html", table.outerHTML);
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  document.addEventListener("paste", event => {
    if (!inEditor(event) || !event.clipboardData) return;
    const grid = region();
    if (!grid) return;
    let fields = clipboardGrid(event.clipboardData);
    if (scope()?.axis === "rect" && !fields && event.clipboardData.types.includes("text/plain") &&
        !event.clipboardData.files.length) {
      const value = event.clipboardData.getData("text/plain");
      fields = grid.rows.map(() => grid.cols.map(() => value));
    }
    if (!fields?.length || !fields.some(row => row.length)) return;
    const {table} = grid;
    const y = grid.rows[0].rowIndex, x = grid.cols[0];
    const height = y + fields.length;
    const width = x + fields.reduce((widest,row) => Math.max(widest, row.length), 0);
    event.preventDefault();
    event.stopImmediatePropagation();
    const first = table.rows[y].cells[x];
    focusAt(first);
    state.undo.addToUndoStack(state);
    while (table.rows[0].cells.length < width) insert(table.rows[0].lastElementChild, "col", false);
    while (table.rows.length < height) insert(table.rows[table.rows.length-1].cells[0], "row", false);
    for (const [r, values] of fields.entries()) {
      for (let c = 0; x + c < width; c++) table.rows[y+r].cells[x+c].replaceChildren(markdownLiteralFragment(values[c] || ""));
    }
    focusAt(first);
    state.undo.addToUndoStack(state);
    afterPaste(first);
    publish();
  }, true);
}
