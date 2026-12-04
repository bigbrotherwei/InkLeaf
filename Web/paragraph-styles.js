"use strict";

function installParagraphStyles(editor, publish) {
  const state = editor.vditor;
  const body = state.wysiwyg.element, panel = state.wysiwyg.popover;
  const picker = document.getElementById("paragraph-style-control").content.firstElementChild.cloneNode(true);
  state.toolbar.element.prepend(picker);
  const actions = picker.querySelector('[value="actions"]');
  const paragraphs = "p,h1,h2,h3,h4,h5,h6";
  let bookmark, menuBookmark;

  // Tight Markdown lists store their text directly in the li, alongside an
  // optional checkbox and nested blocks. Only wrap the inline part being edited.
  function listBoundary(node) {
    return node.nodeType === 1 && node.matches('[data-block],input,ul,ol,' + paragraphs);
  }
  function blocksIn(selection) {
    if (!body.firstChild) return [{element: body, tag: "p"}];
    const range = selection.cloneRange();
    if (!range.collapsed) {
      // A drag ending at offset zero of the following line excludes that line.
      while (range.endOffset === 0 && range.endContainer !== body) range.setEndBefore(range.endContainer);
      while (!range.collapsed && range.startContainer !== body) {
        const node = range.startContainer;
        if (range.startOffset !== (node.nodeType === 3 ? node.length : node.childNodes.length)) break;
        range.setStartAfter(node);
      }
    }
    const node = range.commonAncestorContainer;
    const scope = node.nodeType === 1 ? node : node.parentElement;
    const closest = scope.closest(paragraphs);
    const allowed = element => !element.closest('table,.vditor-wysiwyg__block,[contenteditable="false"],[data-type="toc-block"]');
    if (closest && allowed(closest)) return [{element: closest, tag: closest.localName}];
    const container = scope.closest("li") || scope;
    const candidates = [...container.querySelectorAll(paragraphs + ",li")];
    if (container.matches("li")) candidates.unshift(container);
    const targets = [];
    for (const element of candidates) {
      if (!range.intersectsNode(element) || !allowed(element)) continue;
      if (element.localName !== "li") {
        targets.push({element, tag: element.localName});
        continue;
      }
      let first = null, included = false;
      for (const child of element.childNodes) {
        if (listBoundary(child)) { first = null; included = false; continue; }
        first ??= child;
        if (!included && range.intersectsNode(child)) {
          targets.push({element, first, tag: "p"});
          included = true;
        }
      }
    }
    return targets;
  }

  function remember() {
    const sel = getSelection();
    if (!sel.rangeCount || !body.contains(sel.anchorNode) || !body.contains(sel.focusNode)) return;
    const range = sel.getRangeAt(0).cloneRange();
    bookmark = {range, backward: !range.collapsed && sel.focusNode === range.startContainer && sel.focusOffset === range.startOffset};
    const blocks = blocksIn(range);
    const tag = blocks[0]?.tag;
    picker.value = blocks.every(block => block.tag === tag) ? tag || "" : "";
    picker.disabled = !blocks.length;
    actions.hidden = blocks.length !== 1 || !tag?.startsWith("h");
  }
  function select(range, backward) {
    const sel = getSelection();
    if (backward) sel.setBaseAndExtent(range.endContainer, range.endOffset, range.startContainer, range.startOffset);
    else { sel.removeAllRanges(); sel.addRange(range); }
  }
  function transform({element, first}, tag) {
    const block = document.createElement(tag);
    block.dataset.block = "0";
    if (first) {
      while (first.previousSibling && !listBoundary(first.previousSibling)) first = first.previousSibling;
      element.insertBefore(block, first);
      while (block.nextSibling && !listBoundary(block.nextSibling)) block.append(block.nextSibling);
    } else if (element === body) {
      block.append(...body.childNodes, document.createElement("br"));
      body.append(block);
    } else if (tag === "p" && element.parentElement.matches("li") && element.parentElement.parentElement.dataset.tight === "true") {
      element.replaceWith(...element.childNodes);
    } else {
      if (tag !== "p") {
        if (element.id) block.id = element.id;
        if (element.hasAttribute("data-id")) block.dataset.id = element.dataset.id;
      }
      block.append(...element.childNodes);
      element.replaceWith(block);
    }
  }

  function apply(style, target = bookmark) {
    if (!target || composing) return;
    const {range, backward} = target;
    const caret = range.collapsed;
    if (!body.contains(range.commonAncestorContainer)) return;
    body.focus({preventScroll:true});
    select(range, backward);
    const blocks = blocksIn(range);
    if (style === "actions") {
      if (blocks.length === 1 && blocks[0].tag.startsWith("h")) {
        panel.dataset.showActions = "";
        blocks[0].element.dispatchEvent(new MouseEvent("click", {bubbles:true}));
      }
      remember();
      return;
    }
    if (!blocks.some(block => block.tag !== style)) { remember(); return; }
    state.undo.addToUndoStack(state);
    // Live DOM ranges collapse as their containing paragraph gets replaced.
    // Temporary endpoints keep the exact characters, including reverse drags.
    const selected = getSelection().getRangeAt(0).cloneRange();
    const targets = blocksIn(selected);
    const end = caret ? null : document.createComment("end"), start = document.createComment("start");
    if (end) {
      const endRange = selected.cloneRange();
      endRange.collapse(false);
      endRange.insertNode(end);
    }
    selected.collapse(true);
    selected.insertNode(start);
    for (const block of targets) if (block.tag !== style) transform(block, style);
    selected.setStartAfter(start);
    if (end) selected.setEndBefore(end);
    else selected.collapse(true);
    start.remove();
    end?.remove();
    select(selected, backward);
    delete panel.dataset.showActions;
    panel.style.display = "none";
    const toc = state.outline.render(state);
    for (const block of body.querySelectorAll('[data-type="toc-block"]')) block.innerHTML = toc || "[ToC]";
    state.undo.addToUndoStack(state);
    if (caret) selected.collapse(true);
    select(selected, backward);
    state.wysiwyg.range = selected.cloneRange();
    publish();
    remember();
  }

  // Opening the native menu can make WebKit briefly refocus the first paragraph.
  // Keep the range from before the focus transfer for this menu selection.
  picker.addEventListener("mousedown", () => { remember(); menuBookmark = bookmark; });
  picker.addEventListener("focus", () => { menuBookmark ??= bookmark; });
  document.addEventListener("selectionchange", () => { if (document.activeElement !== picker) remember(); });
  picker.addEventListener("change", () => {
    const target = menuBookmark || bookmark;
    menuBookmark = null;
    apply(picker.value, target);
  });
  body.addEventListener("pointerdown", () => { menuBookmark = null; delete panel.dataset.showActions; }, true);
  body.addEventListener("keydown", event => {
    menuBookmark = null;
    delete panel.dataset.showActions;
    if (event.key === "Enter" && event.altKey && !event.metaKey && !event.shiftKey && panel.dataset.context === "heading") {
      panel.dataset.showActions = "";
    }
    if (event.metaKey && event.altKey && !event.shiftKey && !event.isComposing && /^Digit[0-6]$/.test(event.code)) {
      remember();
      event.preventDefault();
      event.stopImmediatePropagation();
      if (picker.disabled) return;
      const level = Number(event.code.slice(-1));
      apply(level && picker.value !== "h" + level ? "h" + level : "p");
    }
  }, true);
  remember();
}
