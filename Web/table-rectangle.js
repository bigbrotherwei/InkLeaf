"use strict";

// Let WebKit select text inside the pressed cell. Take over the drag once
// it reaches another cell, and keep the rectangle until release.
function installTableRectangle(body, {preview, finish}) {
  let drag = null, frame = null, suppressClick = false;
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi,n));
  function indexAt(items, coordinate, edge) {
    let lo = 0, hi = items.length - 1;
    while (lo < hi) {
      const mid = Math.floor((lo+hi)/2);
      if (items[mid].getBoundingClientRect()[edge] <= coordinate) lo = mid+1;
      else hi = mid;
    }
    return lo;
  }
  function track(capture = false) {
    if (!drag?.start.isConnected) { stop(true); return; }
    const {start, table, x, y} = drag;
    const grid = table.getBoundingClientRect(), vp = body.getBoundingClientRect();
    const left = Math.max(grid.left,vp.left), right = Math.min(grid.right,vp.right);
    const top = Math.max(grid.top,vp.top), bottom = Math.min(grid.bottom,vp.bottom);
    if (right <= left || bottom <= top) return;
    const r = indexAt(table.rows, clamp(y,top,bottom-1), "bottom");
    const row = table.rows[r], c = indexAt(row.cells, clamp(x,left,right-1), "right");
    const end = row.cells[c];
    if (!drag.active && end === start) {
      // The next cell may be completely offscreen. Scroll past the clipped
      // starting cell only once the pointer has left the table's visible area.
      const moreRight = x >= right && c < row.cells.length - 1 && table.scrollLeft < table.scrollWidth - table.clientWidth;
      const moreLeft = x <= left && c > 0 && table.scrollLeft > 0;
      if (!moreRight && !moreLeft) {
        if (frame !== null) clearTimeout(frame);
        frame = null;
        return;
      }
    } else if (!drag.active) {
      drag.active = true;
      document.body.classList.add("ink-table-dragging");
      if (capture && drag.trusted && drag.pointerId !== null) body.setPointerCapture(drag.pointerId);
      getSelection().collapse(start, 0);
    }
    if (drag.active && end !== drag.end) {
      drag.end = end;
      preview({axis:"rect", cell:end, firstRow:Math.min(start.parentElement.rowIndex,r),
        lastRow:Math.max(start.parentElement.rowIndex,r), firstCol:Math.min(start.cellIndex,c), lastCol:Math.max(start.cellIndex,c)});
    }
    if (frame !== null) return;
    const speed = (p, near, far) => p < near+18 ? -Math.ceil(Math.min(18, near+18-p)/2) :
      p > far-18 ? Math.ceil(Math.min(18,p-far+18)/2) : 0;
    const dx = speed(x,left,right), dy = drag.active ? speed(y,top,bottom) : 0;
    if (!dx && !dy) return;
    // WKWebView can pause display frames while a pressed pointer stands still.
    frame = setTimeout(() => {
      frame = null;
      if (!drag) return;
      const oldY = body.scrollTop, oldX = table.scrollLeft;
      table.scrollLeft += dx;
      body.scrollTop += clamp(dy, Math.min(0,grid.top-top), Math.max(0,grid.bottom-bottom));
      if (body.scrollTop !== oldY || table.scrollLeft !== oldX) track(true);
    }, 16);
  }
  function stop(cancelled) {
    if (!drag) return;
    const {active, pointerId, start, x, y} = drag;
    drag = null;
    if (frame !== null) clearTimeout(frame);
    frame = null;
    if (!active) return;
    if (pointerId !== null && body.hasPointerCapture(pointerId)) body.releasePointerCapture(pointerId);
    document.body.classList.remove("ink-table-dragging");
    suppressClick = true;
    finish(cancelled, start, {clientX:x, clientY:y});
  }
  // Gutter and resize grips claim their pointer at document capture. Only
  // arm rectangular selection if that same press reaches the editable body.
  function begin(event) {
    const pointer = event.type === "pointerdown";
    // WKWebView can send a compatibility mousedown without the initial
    // pointerdown. In that case use its matching mousemove/mouseup stream.
    if (!pointer && drag) return;
    suppressClick = false;
    const cell = event.target.closest?.("td,th");
    if (event.defaultPrevented || event.button || pointer && (!event.isPrimary || event.pointerType !== "mouse") ||
        event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || composing ||
        !cell || !body.contains(cell) || event.target.closest("img,input,button,[contenteditable=false]")) return;
    const table = cell.closest("table[data-block]");
    if (!table) return;
    if (drag) stop(true);
    // A fresh press on an existing word selection otherwise starts WebKit's
    // native text drag-and-drop instead of selecting a new range.
    const selection = getSelection();
    if (event.detail < 2 && !selection.isCollapsed && cell.contains(selection.anchorNode)) {
      selection.collapseToStart();
    }
    drag = {table, start:cell, downX:event.clientX, downY:event.clientY, moved:false, pointerId:pointer ? event.pointerId : null,
      trusted:event.isTrusted, active:false};
  }
  body.addEventListener("pointerdown", begin, true);
  body.addEventListener("mousedown", begin, true);
  body.addEventListener("dragstart", event => { if (drag) event.preventDefault(); }, true);
  body.addEventListener("selectstart", event => { if (drag?.active) event.preventDefault(); }, true);
  function containTextSelection() {
    if (!drag) return;
    const selection = getSelection(), start = drag.start;
    if (selection.isCollapsed) return;
    if (drag.active) {
      // WebKit can extend its native selection after pointermove, even
      // after the editor has taken pointer capture.
      selection.collapse(start, 0);
    } else if (start.contains(selection.anchorNode) && !start.contains(selection.focusNode)) {
      // Dragging straight out of an edge cell into prose or another table
      // must not extend its text selection beyond the original cell.
      const edge = document.createRange();
      edge.selectNodeContents(start);
      const before = start.compareDocumentPosition(selection.focusNode) & Node.DOCUMENT_POSITION_PRECEDING;
      edge.collapse(!!before);
      selection.extend(edge.startContainer, edge.startOffset);
    }
  }
  document.addEventListener("selectionchange", containTextSelection);
  function update(event) {
    // A native mouse drag can have buttons == 0. Own the original press
    // through release/cancel, irrespective of that synthesized bitmask.
    if (!drag || (event.pointerId ?? null) !== drag.pointerId) return;
    const released = event.type.endsWith("up");
    // A row can slide under a stationary pointer during inertial scrolling.
    // A different hit cell on mouseup alone does not make a drag.
    if (!drag.moved) {
      drag.moved = Math.max(Math.abs(event.clientX - drag.downX), Math.abs(event.clientY - drag.downY)) >= 3;
      if (!drag.moved) {
        if (released) stop(false);
        return;
      }
    }
    drag.x = event.clientX; drag.y = event.clientY;
    track(!released);
    if (drag?.active) { event.preventDefault(); event.stopImmediatePropagation(); }
    if (released) {
      containTextSelection();
      stop(false);
    }
  }
  for (const type of ["pointermove", "pointerup", "mousemove", "mouseup"]) {
    document.addEventListener(type, update, true);
  }
  document.addEventListener("click", event => {
    if (!suppressClick || !event.detail || !body.contains(event.target)) return;
    suppressClick = false;
    event.preventDefault(); event.stopImmediatePropagation();
  }, true);
  for (const type of ["pointercancel","lostpointercapture"]) {
    document.addEventListener(type, event => { if (drag?.pointerId === event.pointerId) stop(true); }, true);
  }
  window.addEventListener("blur", () => stop(true));
  return () => stop(true);
}
