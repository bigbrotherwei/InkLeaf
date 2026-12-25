"use strict";

// WebKit knows where wrapped lines and inline elements sit. At a cell boundary
// its next visual position may be in a different column, so constrain that step.
function installTableNavigation(editor) {
  const body = editor.vditor.wysiwyg.element;
  let vertical = null;
  function cellAt(node) {
    return (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest("th,td");
  }

  function exitBelow(table, selection) {
    let next = table.nextElementSibling;
    while (next?.matches("blockquote,ol,ul")) next = next.firstElementChild;
    if (!next?.matches("p,h1,h2,h3,h4,h5,h6,li")) {
      // Between two tables (or at EOF) there is no text position to select.
      // The table serializer omits this paragraph until it contains an edit.
      next = document.createElement("p");
      next.dataset.block = "0";
      next.dataset.inkTableExit = "";
      next.append(document.createElement("br"));
      table.after(next);
    }
    selection.collapse(next, 0);
    next.scrollIntoView({block:"nearest", inline:"nearest"});
  }

  function pointOnLine(target, line, xOffset) {
    const frame = body.getBoundingClientRect(), box = target.getBoundingClientRect();
    // A cell can be far taller than its contents when the next column wraps.
    // Reveal the actual text line, including the insertion line in an empty cell.
    if (!line?.height) {
      const style = getComputedStyle(target);
      const top = box.top + parseFloat(style.paddingTop) + parseFloat(style.borderTopWidth);
      line = {top, bottom: top + parseFloat(style.lineHeight)};
    }
    const gap = 4, before = body.scrollTop;
    const frozen = window.ink.tableFreeze.insets(target.closest("table"));
    const pinned = target.parentElement.rowIndex < (frozen?.rows || 0);
    const edge = frame.top + (pinned ? 0 : frozen?.height || 0);
    const revealTop = frozen?.height && box.height + 2*gap <= frame.bottom - edge ? box.top : line.top;
    if (revealTop < edge + gap && !pinned) body.scrollTop += revealTop - edge - gap;
    else if (line.bottom > frame.bottom - gap) body.scrollTop += line.bottom - frame.bottom + gap;
    const y = (line.top + line.bottom) / 2 - (body.scrollTop - before);
    const x = Math.max(box.left + 1, Math.min(box.left + xOffset, box.right - 1));
    const hit = document.caretRangeFromPoint(x, y);
    return hit && target.contains(hit.startContainer) ? hit : null;
  }

  // As in a text view, a short line may clamp the caret without changing
  // the horizontal position requested by the next vertical keystroke.
  body.addEventListener("pointerdown", () => { vertical = null; }, true);
  body.addEventListener("beforeinput", () => { vertical = null; }, true);
  body.addEventListener("focusout", () => { vertical = null; });
  body.addEventListener("keydown", event => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") { vertical = null; return; }
    if (event.defaultPrevented || composing || event.isComposing) return;
    if (event.target.closest("input,textarea,select,button,[contenteditable=false]")) return;
    const selection = getSelection();
    const cell = cellAt(selection.focusNode);
    const table = cell?.closest("table[data-block]");
    if (!table || !body.contains(table)) return;

    // Vditor also consumes Shift+arrows as row jumps. Keep the platform's
    // selection extension and modified navigation for those keystrokes.
    event.stopPropagation();
    if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) { vertical = null; return; }
    const down = event.key === "ArrowDown";
    const previous = selection.getRangeAt(0).cloneRange();
    if (!cell.contains(previous.commonAncestorContainer)) return;
    event.preventDefault();
    const hadCaret = selection.isCollapsed;
    previous.collapse(!down);
    const caret = previous.getBoundingClientRect();
    const continuing = selection.isCollapsed && vertical?.node === selection.focusNode && vertical.offset === selection.focusOffset;
    const xOffset = continuing ? vertical.x : caret.height ? caret.left - cell.getBoundingClientRect().left : 0;
    selection.modify("move", down ? "forward" : "backward", "line");
    const landed = cellAt(selection.focusNode);
    let destination = previous, target = null, line = null;
    if (landed === cell) {
      // At the very end of a document WebKit may move horizontally to line end.
      const next = selection.getRangeAt(0).getBoundingClientRect();
      if (caret.height && next.height && Math.abs(caret.top - next.top) > Math.min(caret.height, next.height) / 2) {
        target = cell;
        line = next;
        destination = selection.getRangeAt(0);
      }
    }
    if (!target) {
      const rowIndex = cell.parentElement.rowIndex;
      if (down && hadCaret && rowIndex === table.rows.length - 1) {
        vertical = null;
        exitBelow(table, selection);
        return;
      }
      target = table.rows[rowIndex + (down ? 1 : -1)]?.cells[cell.cellIndex];
      if (target) {
        destination = document.createRange();
        destination.selectNodeContents(target);
        const lines = destination.getClientRects();
        line = lines[down ? 0 : lines.length - 1];
        destination.collapse(down);
      }
    }
    if (target) destination = pointOnLine(target, line, xOffset) || destination;
    if (!selection.isCollapsed || selection.focusNode !== destination.startContainer || selection.focusOffset !== destination.startOffset) {
      selection.collapse(destination.startContainer, destination.startOffset);
    }
    vertical = {node: selection.focusNode, offset: selection.focusOffset, x: xOffset};
  }, true);
}
