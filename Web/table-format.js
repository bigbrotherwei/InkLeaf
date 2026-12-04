"use strict";

function installTableFormatting(editor, publish, tableSelection) {
  const state = editor.vditor, toolbar = state.toolbar.element;
  const formats = {
    bold: ["strong", "**"], italic: ["em", "*"], strike: ["s", "~~"], "inline-code": ["code", "`"]
  };
  const protectedContent = '[contenteditable=false], [data-type="math-inline"], [data-type="html-inline"], [data-type="backslash"], [data-type="html-entity"], [data-type="footnotes-ref"], svg, math, .katex';
  const plainCode = "code:not([data-type])";

  function textIn(cell) {
    const text = [], walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (/[^\s\u200b]/.test(node.data) && !node.parentElement.closest(protectedContent)) text.push(node);
    }
    return text;
  }
  function toggle(type, cells) {
    const [tag, marker] = formats[type];
    const selector = tag === "code" ? plainCode : tag;
    const groups = cells.map(cell => ({cell, text: textIn(cell)})).filter(group => group.text.length);
    if (!groups.length) return;
    const remove = groups.every(group => group.text.every(node => node.parentElement.closest(selector)));
    function mark() {
      const wrapper = document.createElement(tag);
      wrapper.dataset.marker = marker;
      return wrapper;
    }
    tableSelection.focus();
    state.undo.addToUndoStack(state);
    for (const {cell, text} of groups) {
      if (tag === "code" && !remove) {
        // Code spans hold literal text. Wrap runs inside links and other marks
        // independently so their Markdown delimiters never become literal code.
        for (const node of text) {
          if (node.parentElement.closest(selector)) continue;
          const wrapper = mark();
          node.replaceWith(wrapper);
          wrapper.append(node);
        }
      } else {
        if (!remove && text.every(node => node.parentElement.closest(selector))) continue;
        for (const existing of cell.querySelectorAll(selector)) {
          if (!existing.closest(protectedContent)) existing.replaceWith(...existing.childNodes);
        }
        if (!remove) {
          const wrapper = mark();
          wrapper.append(...cell.childNodes);
          cell.append(wrapper);
        }
      }
    }
    // Lute parses an asterisk delimiter next to ~~ and a code span as literal
    // text. Underscores disambiguate those nested marks. Preserve intraword
    // asterisks in partial marks such as a**b**c.
    for (const {cell} of groups) {
      for (const mark of cell.querySelectorAll("strong,em")) {
        if (!mark.closest("s") && !mark.querySelector("s")) continue;
        const before = mark.previousSibling?.textContent?.replace(/\u200b/g, "") || "";
        const after = mark.nextSibling?.textContent?.replace(/\u200b/g, "") || "";
        if (!/[\p{L}\p{N}]$/u.test(before) && !/^[\p{L}\p{N}]/u.test(after)) {
          mark.dataset.marker = mark.tagName === "STRONG" ? "__" : "_";
        }
      }
    }
    tableSelection.focus();
    state.undo.addToUndoStack(state);
    publish();
  }
  function toolbarAction(event) {
    const type = event.target.closest("button[data-type]")?.dataset.type;
    if (!Object.hasOwn(formats, type)) return;
    const cells = tableSelection.cells();
    if (!cells.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === "click") toggle(type, cells);
  }
  toolbar.addEventListener("mousedown", toolbarAction, true);
  toolbar.addEventListener("click", toolbarAction, true);
  document.addEventListener("keydown", event => {
    if (event.isComposing || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey) ||
        !state.wysiwyg.element.contains(event.target) && !event.target.closest("#table-edges")) return;
    const type = {b: "bold", i: "italic"}[event.key.toLowerCase()];
    const cells = type && tableSelection.cells();
    if (!cells?.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    toggle(type, cells);
  }, true);
}
