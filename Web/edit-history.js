"use strict";

// Vditor recreates the editable DOM on undo. Its snapshot may have no caret
// marker, or one from a different part of the document.
function installEditHistory(editor) {
  const state = editor.vditor, body = state.wysiwyg.element, history = state.undo;
  const bookmarks = new WeakMap();
  let pending, before, unsettledView, dirty = false;

  function blockAt(node) {
    if (!body.contains(node)) return null;
    if (node === body) return body;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const excluded = el.closest('.vditor-wysiwyg__block,[contenteditable="false"],pre');
    if (excluded && excluded !== body) return null;
    return el.closest("p,h1,h2,h3,h4,h5,h6,li,th,td,blockquote");
  }

  // A block's element path survives Vditor splitting or merging adjacent text
  // nodes. Within that block count UTF-16 units and inline breaks/images.
  function bookmarkPoint(node, offset) {
    const block = blockAt(node);
    if (!block) return null;
    const path = [];
    for (let el = block; el !== body; el = el.parentElement) {
      path.unshift(Array.prototype.indexOf.call(el.parentElement.children, el));
    }
    if (block === body) return {path, offset};
    const range = document.createRange();
    range.selectNodeContents(block);
    range.setEnd(node, offset);
    const prefix = range.cloneContents();
    return {path, offset: prefix.textContent.length + prefix.querySelectorAll("br,img").length,
            atTextStart: node.nodeType === Node.TEXT_NODE && offset === 0};
  }
  function resolvePoint(point) {
    const block = point.path.reduce((el, i) => el?.children[i], body);
    if (!block) return null;
    if (block === body) return [body, Math.min(point.offset, body.childNodes.length)];
    let offset = point.offset;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType === Node.TEXT_NODE) {
        if (offset < node.length || (offset === node.length && !point.atTextStart)) return [node, offset];
        offset -= node.length;
      } else if (node.matches("br,img")) {
        if (offset === 0) return [node.parentNode, Array.prototype.indexOf.call(node.parentNode.childNodes, node)];
        offset--;
      }
    }
    return [block, block.childNodes.length];
  }
  function capture() {
    const sel = getSelection();
    if (!sel.rangeCount) return null;
    const anchor = bookmarkPoint(sel.anchorNode, sel.anchorOffset);
    const focus = sel.isCollapsed ? anchor : bookmarkPoint(sel.focusNode, sel.focusOffset);
    if (!anchor || !focus) return null;
    return {anchor, focus, ...viewportAt(sel.focusNode)};
  }
  function viewportAt(node) {
    return {top: body.scrollTop, inTable: !!blockAt(node)?.closest("td,th")};
  }
  function sameCaret(a, b) {
    return a && b && a.offset === b.offset && a.path.length === b.path.length &&
      a.path.every((index, i) => b.path[i] === index);
  }
  // Multi-page deletion makes WebKit reveal the join after input returns.
  // Keep that settled viewport with the redo state, even if the history
  // checkpoint has already run or the next undo arrives immediately.
  function settleViewport() {
    const view = unsettledView;
    unsettledView = null;
    if (!view) return;
    const sel = getSelection();
    if (sel.isCollapsed && sameCaret(view.focus, bookmarkPoint(sel.focusNode, sel.focusOffset))) {
      Object.assign(view, viewportAt(sel.focusNode));
    }
  }
  function commit() {
    if (pending) history.addToUndoStack(state);
    else if (dirty) checkpointPendingEdits(editor);
  }

  // Inserting Vditor's history marker in the live DOM can collapse a range
  // during keydown or split the text nodes WebKit will delete at beforeinput.
  function snapshotWithCaret() {
    const copy = body.cloneNode(true), sel = getSelection();
    if (sel.rangeCount && body.contains(sel.getRangeAt(0).startContainer)) {
      const range = sel.getRangeAt(0), path = [];
      for (let node = range.startContainer; node !== body; node = node.parentNode) {
        path.unshift(Array.prototype.indexOf.call(node.parentNode.childNodes, node));
      }
      const marker = document.createRange();
      marker.setStart(path.reduce((node, index) => node.childNodes[index], copy), range.startOffset);
      marker.collapse(true);
      marker.insertNode(document.createElement("wbr"));
    }
    return {...state, wysiwyg: {element: copy}};
  }

  const recordFirst = history.recordFirstPosition.bind(history);
  history.recordFirstPosition = (context, event) => {
    const sel = getSelection();
    if (history.wysiwyg.undoStack.length === 1 && !event.isComposing &&
        (!sel.isCollapsed || event.key === "Backspace" || event.key === "Delete") &&
        blockAt(sel.anchorNode) && blockAt(sel.focusNode)) {
      return recordFirst(snapshotWithCaret(), event);
    }
    return recordFirst(context, event);
  };
  body.addEventListener("beforeinput", event => {
    settleViewport();
    before = null;
    const selection = !event.isComposing && /^delete/.test(event.inputType) && capture();
    if (!selection) {
      if (pending) history.addToUndoStack(snapshotWithCaret());
      return;
    }
    if (pending && selection.anchor === selection.focus && sameCaret(pending.redo?.focus, selection.focus)) {
      before = pending;
      return;
    }
    if (pending || dirty || !history.wysiwyg.undoStack.length) history.addToUndoStack(snapshotWithCaret());
    before = {undo: selection};
  }, true);
  body.addEventListener("input", () => {
    dirty = true;
    if (!before) return;
    const view = before.redo = capture();
    unsettledView = view;
    if (view) setTimeout(() => { if (view === unsettledView) settleViewport(); }, 0);
    pending = before;
    before = null;
  }, true);

  // Each Vditor diff stays the same object while it moves between the undo
  // and redo stacks. Store the selection on that exact editing step.
  const add = history.addToUndoStack.bind(history);
  history.addToUndoStack = state => {
    const previous = history.wysiwyg.undoStack.at(-1);
    add(state);
    dirty = false;
    const patch = history.wysiwyg.undoStack.at(-1);
    if (pending && patch && patch !== previous) bookmarks.set(patch, pending);
    pending = null;
  };
  const render = history.renderDiff.bind(history);
  history.renderDiff = (patch, state, redo) => {
    const mark = bookmarks.get(patch);
    const target = redo ? mark?.redo : mark?.undo;
    render(patch, state, redo);
    dirty = false;
    if (!target) return;
    const anchor = resolvePoint(target.anchor), focus = resolvePoint(target.focus);
    if (!anchor || !focus) return;
    body.focus({preventScroll:true});
    const sel = getSelection();
    sel.setBaseAndExtent(...anchor, ...focus);
    state.wysiwyg.range = sel.getRangeAt(0).cloneRange();
  };

  for (const action of ["undo", "redo"]) {
    const perform = history[action].bind(history);
    history[action] = context => {
      const view = captureReadingViewport(body);
      settleViewport();
      commit();
      const undoing = action === "undo";
      const mark = bookmarks.get(history.wysiwyg[undoing ? "undoStack" : "redoStack"].at(-1));
      const source = undoing ? mark?.redo : mark?.undo, target = undoing ? mark?.undo : mark?.redo;
      // Only a cross-page join needs to follow the old selection. Replaying
      // small caret-reveal scrolls here makes each undo move the page again.
      if (source && target && !source.inTable && !target.inTable &&
          mark.undo.anchor.path[0] !== mark.undo.focus.path[0] &&
          Math.abs(view.top - source.top) <= 1 && Math.abs(target.top - source.top) >= body.clientHeight) {
        view.top = target.top;
        view.anchor = null;
      }
      try { return perform(context); }
      finally { restoreReadingViewport(body, view); }
    };
  }

  // A click can precede the delayed checkpoint that enables the button.
  state.toolbar.element.addEventListener("click", event => {
    const button = event.target.closest('button:is([data-type="undo"],[data-type="redo"])');
    if (!button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.ink.history(button.dataset.type);
  }, true);
  body.addEventListener("keydown", event => {
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing &&
        event.key.toLowerCase() === "z" && !event.target.closest("input,textarea,select,[contenteditable=false]")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.ink.history(event.shiftKey ? "redo" : "undo");
    }
  }, true);
  return {reset() { before = pending = unsettledView = null; dirty = false; }};
}
