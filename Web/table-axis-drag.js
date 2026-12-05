"use strict";

function installTableAxisDrag(grip, axis, body, {onStart, onRange, onPosition, onEnd}) {
  const vertical = axis === "row";
  const near = vertical ? "top" : "left", far = vertical ? "bottom" : "right";
  let drag = null, frame = 0, usesTimer = false, suppressClick = false;

  function updateRange(event) {
    const {cell, table} = drag;
    if (!cell.isConnected) { finish(true); return; }
    const position = vertical ? event.clientY : event.clientX;
    const list = vertical ? table.rows : cell.parentElement.cells;
    const viewport = body.getBoundingClientRect(), grid = table.getBoundingClientRect();
    const first = Math.max(viewport[near], grid[near]);
    const last = Math.min(viewport[far], grid[far]);
    // While the pointer is outside the viewport, extend only as far as the
    // revealed cells. The next scroll frame will reveal the following ones.
    const hit = Math.max(first, Math.min(position, last - 1));
    let low = 0, high = list.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (list[mid].getBoundingClientRect()[far] <= hit) low = mid + 1;
      else high = mid;
    }
    if (drag.index !== low) {
      drag.index = low;
      onRange?.(cell, low, event);
    }
    onPosition?.(cell, low, event);
  }

  function requestStep() {
    // WKWebView may suspend display frames even while it owns the pointer.
    usesTimer = document.hidden;
    frame = usesTimer ? setTimeout(() => scrollStep(performance.now()), 16) : requestAnimationFrame(scrollStep);
  }

  function scrollStep(time) {
    frame = 0;
    if (!drag?.active) return;
    const {table, event} = drag;
    const viewport = body.getBoundingClientRect(), grid = table.getBoundingClientRect();
    const first = Math.max(viewport[near], grid[near]), last = Math.min(viewport[far], grid[far]);
    const margin = Math.min(32, (last - first) / 3);
    if (margin <= 0) return;
    const p = vertical ? event.clientY : event.clientX;
    const proximity = p < first + margin ? p - first - margin : Math.max(0, p - last + margin);
    if (!proximity) return;
    const direction = Math.sign(proximity);
    const scroller = vertical ? body : table, property = vertical ? "scrollTop" : "scrollLeft";
    const before = scroller[property];
    // End vertical scrolling at this table's last row, even if the document
    // continues below it. Horizontal scrolling is already bounded by the table.
    const room = vertical ? (direction < 0 ? first - grid.top : grid.bottom - last) :
      (direction < 0 ? before : table.scrollWidth - table.clientWidth - before);
    if (room <= 0) return;
    const elapsed = Math.min(32, time - drag.frameTime || 16);
    const speed = 0.15 + Math.min(1, Math.abs(proximity) / margin) * 0.95;
    scroller[property] = before + direction * Math.min(room, Math.max(1, elapsed * speed));
    if (scroller[property] === before) return;
    drag.frameTime = time;
    updateRange(event);
    if (drag) requestStep();
  }

  function track(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return;
    drag.active = true;
    drag.event = event;
    updateRange(event);
    if (drag && !frame) {
      drag.frameTime = performance.now();
      requestStep();
    }
  }

  function finish(cancelled) {
    if (!drag) return;
    const {pointerId, active, event} = drag;
    drag = null;
    if (usesTimer) clearTimeout(frame);
    else cancelAnimationFrame(frame);
    frame = 0;
    if (grip.hasPointerCapture(pointerId)) grip.releasePointerCapture(pointerId);
    suppressClick = active || cancelled;
    if (active) onEnd(cancelled, event);
  }

  grip.addEventListener("pointerdown", event => {
    if (drag || event.button !== 0 || !event.isPrimary) return;
    suppressClick = false;
    const cell = onStart(event);
    if (!cell?.isConnected) return;
    drag = {cell, table: cell.closest("table"), pointerId: event.pointerId,
            x: event.clientX, y: event.clientY, active: false};
    if (event.isTrusted) grip.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  document.addEventListener("pointermove", track, true);
  document.addEventListener("pointerup", event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    track(event);
    finish(false);
  }, true);
  for (const type of ["lostpointercapture", "pointercancel"]) {
    document.addEventListener(type, event => {
      if (drag?.pointerId === event.pointerId) finish(true);
    }, true);
  }
  grip.addEventListener("click", event => {
    if (suppressClick && event.detail > 0) {
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  window.addEventListener("blur", () => finish(true));
  return () => finish(true);
}
