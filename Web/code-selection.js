"use strict";

function installCodeSelection(editor, publish) {
  const state = editor.vditor;
  const body = state.wysiwyg.element;
  const selector = '[data-type="code-block"] > .vditor-wysiwyg__pre > code';

  function activeCode() {
    const selection = getSelection();
    if (document.activeElement !== body || state.wysiwyg.composingLock || !selection.rangeCount) return null;
    const node = selection.getRangeAt(0).commonAncestorContainer;
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const code = element?.closest(selector);
    return code && body.contains(code) ? code : null;
  }

  function selectContents() {
    const code = activeCode();
    if (!code) return false;
    const range = document.createRange();
    range.selectNodeContents(code);
    // The editable source includes one layout newline after the actual code.
    const end = code.lastChild;
    if (end?.nodeType === Node.TEXT_NODE && end.data.endsWith("\n")) range.setEnd(end, end.length - 1);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    state.wysiwyg.range = range.cloneRange();
    return true;
  }

  function deleteContents(event) {
    const code = activeCode();
    if (!code) return;
    const range = getSelection().getRangeAt(0);
    if (/^\n?$/.test(code.textContent)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (range.collapsed) return;
    // Vditor's block shortcuts can move the selection before WebKit performs
    // an ordinary partial deletion. Leave its default text edit intact.
    if (event.type === "keydown") event.stopImmediatePropagation();
    const remaining = document.createRange();
    remaining.selectNodeContents(code);
    remaining.setEnd(range.startContainer, range.startOffset);
    if (remaining.toString()) return;
    remaining.selectNodeContents(code);
    remaining.setStart(range.endContainer, range.endOffset);
    if (!/^\n?$/.test(remaining.toString())) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    checkpointPendingEdits(editor);
    code.textContent = "\n";
    getSelection().collapse(code.firstChild, 0);
    // Let the editor normalize the fence, rebuild its preview, and restore
    // the caret through the same input path as ordinary typing.
    const inputType = event.inputType || (event.key === "Delete" ? "deleteContentForward" : "deleteContentBackward");
    code.dispatchEvent(new InputEvent("input", {bubbles: true, inputType}));
    state.wysiwyg.range = getSelection().getRangeAt(0).cloneRange();
    // Highlighting runs asynchronously. An empty source already has its final
    // highlighting, so record a stable checkpoint for an immediate Undo.
    const preview = activeCode()?.parentElement.nextElementSibling;
    const highlighted = preview?.querySelector(":scope > .vditor-copy + code");
    if (highlighted && state.options.preview.hljs.enable !== false) highlighted.classList.add("hljs");
    state.undo.addToUndoStack(state);
    publish();
  }

  body.addEventListener("keydown", event => {
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key.toLowerCase() === "a" && event.metaKey !== event.ctrlKey && !event.altKey && !event.shiftKey) {
      if (selectContents()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    } else if (event.key === "Backspace" || event.key === "Delete") {
      deleteContents(event);
    }
  }, true);
  body.addEventListener("beforeinput", event => {
    if (!event.isComposing && event.cancelable && /^deleteContent(Backward|Forward)$/.test(event.inputType)) {
      deleteContents(event);
    }
  }, true);
  return selectContents;
}
