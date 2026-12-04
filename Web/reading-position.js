"use strict";

// History, Find and reopening a file all need the same reading location,
// independent of the editing caret. Store a short fingerprint instead of prose.
function readingFingerprint(element) {
  const text = element.textContent;
  const sample = text.slice(0, 64) + text.slice(-64);
  let hash = 2166136261;
  for (let i = 0; i < sample.length; i++) hash = Math.imul(hash ^ sample.charCodeAt(i), 16777619);
  return element.tagName + "." + text.length + "." + (hash >>> 0);
}

function captureReadingViewport(body) {
  const top = body.scrollTop, left = body.scrollLeft;
  const tables = Array.from(body.querySelectorAll("table[data-block]"), table => table.scrollLeft);
  const view = {top, left, tables};
  if (top <= 0) return view;
  const edge = body.getBoundingClientRect().top + body.clientTop;
  function firstVisible(list) {
    let low = 0, high = list.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (list[mid].getBoundingClientRect().bottom <= edge) low = mid + 1;
      else high = mid;
    }
    return list[low];
  }
  // Folded siblings have no layout boxes, so cannot participate in binary search.
  const blocks = window.ink?.folds?.hasFolds?.()
    ? Array.from(body.children).filter(el => el.getClientRects().length) : body.children;
  const block = firstVisible(blocks);
  if (!block) return view;
  const row = block.matches("table") ? firstVisible(block.rows) : null;
  const el = row || block, rect = el.getBoundingClientRect();
  view.anchor = {index:Array.prototype.indexOf.call(body.children, block), row:row?.rowIndex ?? -1,
    key:readingFingerprint(el), y:rect.top - edge, height:rect.height, width:rect.width};
  return view;
}

function restoreReadingViewport(body, view) {
  if (!view || !Number.isFinite(view.top)) return;
  const tables = body.querySelectorAll("table[data-block]");
  if (tables.length === view.tables?.length) {
    tables.forEach((table, i) => { table.scrollLeft = view.tables[i]; });
  }
  body.scrollLeft = view.left || 0;
  const anchor = view.anchor;
  if (!anchor) { body.scrollTop = view.top; return; }
  const block = body.children[anchor.index];
  let el = anchor.row < 0 ? block : block?.rows?.[anchor.row];
  if (!el || readingFingerprint(el) !== anchor.key) {
    const candidates = anchor.row < 0 ? body.children : body.querySelectorAll("table[data-block] tr");
    const found = Array.from(candidates).filter(node => readingFingerprint(node) === anchor.key);
    if (found.length === 1) el = found[0];
  }
  if (!el?.getClientRects().length) { body.scrollTop = view.top; return; }
  const rect = el.getBoundingClientRect(), edge = body.getBoundingClientRect().top + body.clientTop;
  // In a long wrapping paragraph, retain progress within the paragraph too.
  const y = anchor.y < 0 && anchor.height > 0 && Math.abs(rect.width - anchor.width) > 1
    ? anchor.y * rect.height / anchor.height : anchor.y;
  body.scrollTop = Math.round(body.scrollTop + rect.top - edge - y);
}

function installReadingPosition(editor) {
  const body = editor.vditor.wysiwyg.element;
  let session = 0, pending, restoring = null, settleTimer, restoredTop = 0;
  function settled() {
    restoring = null;
    clearTimeout(settleTimer);
  }
  function capture() { return restoring || captureReadingViewport(body); }
  function record() {
    clearTimeout(pending);
    if (session && !restoring) post("readingPosition", {session, view: capture()});
  }
  body.addEventListener("scroll", event => {
    if (restoring && event.target === body && Math.abs(body.scrollTop - restoredTop) > 1) settled();
    clearTimeout(pending);
    if (session && !restoring) pending = setTimeout(record, 180);
  }, true);
  // Images and diagrams can finish rendering after the initial Markdown layout.
  // Stop following the startup anchor as soon as the reader takes control.
  for (const type of ["pointerdown", "wheel", "touchstart", "keydown"]) {
    document.addEventListener(type, settled, {capture:true, passive:true});
  }
  function restore() {
    if (!restoring) return;
    restoreReadingViewport(body, restoring);
    restoredTop = body.scrollTop;
  }
  function finishLayout() {
    if (!restoring) return;
    restore();
    if (Array.from(body.querySelectorAll("img")).every(image => image.complete)) settled();
  }
  body.addEventListener("load", finishLayout, true);
  body.addEventListener("error", finishLayout, true);
  function load(view, token) {
    clearTimeout(pending);
    settled();
    session = token;
    if (!view || !Number.isFinite(view.top)) { body.scrollTop = body.scrollLeft = 0; return; }
    restoring = view;
    restore();
    requestAnimationFrame(restore);
    document.fonts.ready.then(restore);
    settleTimer = setTimeout(finishLayout, 500);
  }
  return {capture, load};
}
