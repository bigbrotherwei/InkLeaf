"use strict";

function installTextColor(editor, publish) {
  const state = editor.vditor, body = state.wysiwyg.element, lute = state.lute;
  const colored = "span[data-ink-color]";
  const blocked = 'pre:not([contenteditable=true]),code,kbd,samp,svg,math,script,style,[contenteditable=false],.vditor-wysiwyg__block,[data-type="math-inline"],[data-type="html-inline"],[data-type="backslash"],[data-type="html-entity"],[data-type="footnotes-ref"],.katex';
  const hex = /^#[\da-f]{6}$/i;
  const opening = /^<span\s+style\s*=\s*(["'])\s*color\s*:\s*(#[\da-f]{6})\s*;?\s*\1\s*>$/i;

  function colorSpan(color) {
    const element = document.createElement("span");
    element.dataset.inkColor = color.toLowerCase();
    element.style.color = color;
    return element;
  }

  // Lute represents inline HTML tags as escaped code markers. Convert only
  // complete pairs with a single, validated color declaration into editable spans.
  function showColors(html) {
    if (!html.includes('data-type="html-inline"') || !/color\s*:/i.test(html)) return html;
    const fragment = document.createElement("template");
    fragment.innerHTML = html;
    const stacks = new Map();
    for (const marker of fragment.content.querySelectorAll('code[data-type="html-inline"]')) {
      const raw = marker.textContent.replace(/^\u200b/, "");
      const parent = marker.parentElement;
      if (!parent || marker.closest("pre")) continue;
      if (/^<span(?:\s[^>]*)?>$/i.test(raw)) {
        if (!stacks.has(parent)) stacks.set(parent, []);
        stacks.get(parent).push({marker, color: opening.exec(raw)?.[2]});
      } else if (/^<\/span\s*>$/i.test(raw)) {
        const start = stacks.get(parent)?.pop();
        if (!start?.color) continue;
        const span = colorSpan(start.color);
        while (start.marker.nextSibling !== marker) span.append(start.marker.nextSibling);
        start.marker.replaceWith(span);
        marker.remove();
      }
    }
    return fragment.innerHTML;
  }

  function sourceTag(value) {
    const tag = document.createElement("code");
    tag.dataset.type = "html-inline";
    tag.textContent = value;
    return tag;
  }
  function writeColors(html) {
    if (!html.includes("data-ink-color")) return html;
    const fragment = document.createElement("template");
    fragment.innerHTML = html;
    for (const span of fragment.content.querySelectorAll(colored)) {
      const color = span.dataset.inkColor;
      if (hex.test(color)) {
        span.replaceWith(sourceTag('<span style="color:' + color.toLowerCase() + '">'),
          ...span.childNodes, sourceTag("</span>"));
      }
    }
    return fragment.innerHTML;
  }
  const parse = lute.Md2VditorDOM.bind(lute), serialize = lute.VditorDOM2Md.bind(lute), spin = lute.SpinVditorDOM.bind(lute);
  lute.Md2VditorDOM = value => showColors(parse(value));
  lute.VditorDOM2Md = html => serialize(writeColors(html));
  lute.SpinVditorDOM = html => showColors(spin(writeColors(html)));

  const item = document.createElement("div");
  item.className = "vditor-toolbar__item";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "vditor-tooltipped vditor-tooltipped__s";
  button.dataset.type = "text-color";
  button.setAttribute("aria-label", "文字颜色");
  button.setAttribute("aria-haspopup", "dialog");
  button.innerHTML = inkIcon("text-color");
  item.append(button);
  state.toolbar.elements.strike.after(item);

  function eligible(node) {
    return node.data && !node.parentElement?.closest(blocked) && /[^\u200b]/.test(node.data);
  }
  function selectedText(range) {
    const result = [];
    const root = range.commonAncestorContainer;
    function include(node) {
      if (eligible(node) && range.intersectsNode(node) &&
          !(node === range.startContainer && range.startOffset === node.length) &&
          !(node === range.endContainer && range.endOffset === 0)) result.push(node);
    }
    if (root.nodeType === Node.TEXT_NODE) include(root);
    else {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) include(walker.currentNode);
    }
    return result;
  }
  const colorOf = node => node.parentElement.closest(colored)?.dataset.inkColor || "";
  function remember() {
    const sel = getSelection();
    if (!sel.rangeCount || !body.contains(sel.anchorNode) || !body.contains(sel.focusNode) || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0).cloneRange();
    const nodes = selectedText(range);
    if (!nodes.length) return null;
    const color = colorOf(nodes[0]);
    return {range, current: nodes.every(node => colorOf(node) === color) ? color : "",
      backwards: sel.anchorNode === range.endContainer && sel.anchorOffset === range.endOffset};
  }
  function restore(bookmark) {
    if (!bookmark || !body.contains(bookmark.range.commonAncestorContainer)) return;
    body.focus({preventScroll:true});
    const sel = getSelection(), range = bookmark.range;
    if (bookmark.backwards) sel.setBaseAndExtent(range.endContainer, range.endOffset, range.startContainer, range.startOffset);
    else { sel.removeAllRanges(); sel.addRange(range); }
  }

  function paintText(nodes, color) {
    const changes = new Map(nodes.map(node => [node, color]));
    // Preserve the original colors on both sides of a partial recolor. The
    // text nodes and their enclosing links, bold and italic elements stay live.
    const roots = new Set();
    for (const node of nodes) {
      let ancestor = node.parentElement.closest(colored);
      if (!ancestor) continue;
      while (ancestor.parentElement.closest(colored)) ancestor = ancestor.parentElement.closest(colored);
      roots.add(ancestor);
    }
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!changes.has(node) && node.length && !node.parentElement.closest(blocked)) changes.set(node, colorOf(node));
      }
      for (const span of [...root.querySelectorAll(colored), root]) span.replaceWith(...span.childNodes);
    }
    for (const [node, value] of changes) {
      if (!value) continue;
      const span = colorSpan(value);
      node.replaceWith(span);
      span.append(node);
    }
  }

  function apply(bookmark, color) {
    if (color && !hex.test(color) || !body.contains(bookmark.range.commonAncestorContainer)) return;
    restore(bookmark);
    if (selectedText(bookmark.range).every(node => colorOf(node) === color)) return;
    state.undo.addToUndoStack(state);
    const range = getSelection().getRangeAt(0).cloneRange();
    const start = document.createComment("start"), end = document.createComment("end");
    const edge = range.cloneRange();
    edge.collapse(false); edge.insertNode(end);
    range.collapse(true); range.insertNode(start);
    range.setStartAfter(start); range.setEndBefore(end);
    const nodes = selectedText(range);
    paintText(nodes, color);
    range.setStartAfter(start); range.setEndBefore(end);
    // For plain text endpoints, keep them inside their color spans so replacing
    // the selection by typing inherits the same color as the selected text.
    if (start.nextSibling?.contains(nodes[0])) range.setStart(nodes[0], 0);
    const last = nodes[nodes.length - 1];
    if (end.previousSibling?.contains(last)) range.setEnd(last, last.length);
    start.remove(); end.remove();
    bookmark.range = range;
    restore(bookmark);
    state.wysiwyg.range = range.cloneRange();
    state.undo.addToUndoStack(state);
    restore(bookmark);
    publish();
  }

  function tableColor(cells) {
    const nodes = cells.flatMap(cell => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return selectedText(range);
    });
    if (!nodes.length) { editor.tip("所选单元格中没有可改色的文字"); return; }
    const first = colorOf(nodes[0]);
    tableSelection.focus();
    openInkColorPicker(button, {kind: "text", current: nodes.every(node => colorOf(node) === first) ? first : "",
      onPick(color) {
        const current = tableSelection.cells();
        if (current.length !== cells.length || current.some((cell, index) => cell !== cells[index]) ||
            nodes.some(node => !body.contains(node)) || nodes.every(node => colorOf(node) === color)) return;
        tableSelection.focus();
        state.undo.addToUndoStack(state);
        paintText(nodes, color);
        tableSelection.focus();
        state.undo.addToUndoStack(state);
        publish();
      },
      onClose: () => tableSelection.focus()
    });
  }
  let saved = null;
  button.addEventListener("mousedown", e => { saved = remember(); e.preventDefault(); });
  button.addEventListener("click", () => {
    const cells = tableSelection?.cells() || [];
    const bookmark = saved || remember();
    saved = null;
    if (cells.length) { tableColor(cells); return; }
    if (!bookmark) { editor.tip("请先选中要改色的文字"); return; }
    state.wysiwyg.range = bookmark.range.cloneRange();
    openInkColorPicker(button, {kind: "text", current: bookmark.current,
      onPick: color => apply(bookmark, color), onClose: applied => { if (!applied) restore(bookmark); }});
  });
}
