"use strict";

function tableAxisOrder(length, indexes, boundary) {
  const original = Array.from({length}, (_, i) => i);
  const selected = original.filter(i => indexes.has(i)), rest = original.filter(i => !indexes.has(i));
  const before = rest.filter(i => i < boundary).length;
  const order = [...rest.slice(0,before), ...selected, ...rest.slice(before)];
  return order.some((n,i) => n !== i) ? order : null;
}

function reorderTableAxis(scope, order) {
  const {cell, axis, indexes} = scope, table = cell.closest("table");
  const oldRow = cell.parentElement.rowIndex, oldColumn = cell.cellIndex;
  if (axis === "col") {
    for (const row of table.rows) {
      const cells = [...row.cells];
      for (const i of order) row.append(cells[i]);
    }
  } else {
    const rows = [...table.rows], header = table.tHead || table.createTHead();
    const data = table.tBodies[0] || table.createTBody();
    for (const [position, source] of order.entries()) {
      const row = rows[source], tag = position === 0 ? "th" : "td";
      // Pipe tables always have a header. Its contents and formatting travel
      // with the row, but only cells in the new first row are header elements.
      for (const previous of [...row.cells]) {
        if (previous.localName === tag) continue;
        const next = document.createElement(tag);
        for (const attr of previous.attributes) next.setAttribute(attr.name, attr.value);
        next.append(...previous.childNodes);
        previous.replaceWith(next);
      }
      (position === 0 ? header : data).append(row);
    }
  }
  const moved = order.flatMap((source, i) => indexes.has(source) ? [i] : []);
  const target = table.rows[axis === "row" ? order.indexOf(oldRow) : oldRow]
    .cells[axis === "col" ? order.indexOf(oldColumn) : oldColumn];
  return {axis, cell:target, indexes:new Set(moved), anchor:order.indexOf(scope.anchor)};
}

function installTableReorder(grip, axis, body, chrome, {scope, move, draw}) {
  const row = axis === "row", marker = document.createElement("div");
  marker.className = "table-drop-line";
  marker.setAttribute("aria-hidden", "true");
  marker.hidden = true;
  document.body.append(marker);
  let boundary = null, current;
  function commit(at) {
    if (current !== scope() || !current?.cell.isConnected) return;
    const table = current.cell.closest("table");
    const order = tableAxisOrder(row ? table.rows.length : table.rows[0].cells.length, current.indexes, at);
    if (order) move(current, order);
  }
  grip.addEventListener("keydown", event => {
    if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const previous = event.key === (row ? "ArrowUp" : "ArrowLeft");
    if (!previous && event.key !== (row ? "ArrowDown" : "ArrowRight")) return;
    current = scope();
    if (current?.axis !== axis) return;
    event.preventDefault();
    const selected = [...current.indexes].sort((a,b) => a-b);
    commit(previous ? selected[0] - 1 : selected.at(-1) + 2);
    current = null;
    grip.focus({preventScroll:true});
  });
  return installTableAxisDrag(grip, axis, body, {
    onStart() {
      current = scope();
      boundary = null;
      return current?.axis === axis ? current.cell : null;
    },
    onPosition(cell, index, event) {
      if (current !== scope()) { boundary = null; marker.hidden = true; return; }
      chrome.dataset.reordering = "";
      const table = cell.closest("table"), grid = table.getBoundingClientRect();
      const vp = body.getBoundingClientRect();
      const top = Math.max(grid.top,vp.top), bottom = Math.min(grid.bottom,vp.bottom);
      const left = Math.max(grid.left,vp.left), right = Math.min(grid.right,vp.right);
      if (event.clientX < left - 18 || event.clientX > right + 18 ||
          event.clientY < top - 18 || event.clientY > bottom + 18) {
        boundary = null; marker.hidden = true; return;
      }
      const item = row ? table.rows[index].cells[0] : cell.parentElement.cells[index];
      const box = item.getBoundingClientRect();
      const after = row ? event.clientY > (box.top + box.bottom)/2 : event.clientX > (box.left + box.right)/2;
      boundary = index + Number(after);
      marker.style.left = (row ? left : Math.min(right, Math.max(left, after ? box.right : box.left))-1) + "px";
      marker.style.top = (row ? Math.min(bottom, Math.max(top, after ? box.bottom : box.top))-1 : top) + "px";
      marker.style.width = (row ? right-left : 2) + "px";
      marker.style.height = (row ? 2 : bottom-top) + "px";
      marker.hidden = false;
    },
    onEnd(cancelled) {
      marker.hidden = true;
      delete chrome.dataset.reordering;
      if (!cancelled && boundary !== null) commit(boundary);
      boundary = current = null;
      draw();
    }
  });
}
