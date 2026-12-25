"use strict";

// Index the editable text once per search. Inline formatting is transparent;
// structural boundaries (including each cell) terminate a searchable run.
function documentFindMatches(body, query) {
  if (!query) return [];
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  const matches = [];
  let pieces = [], value = "", codeBlock = null;

  function append(node) {
    for (const part of node.data.matchAll(/[^\u200b]+/g)) {
      pieces.push({node, start:value.length, offset:part.index});
      value += part[0];
    }
  }
  function boundary() {
    if (!value) return;
    const plain = {value, pieces};
    // A closed code block shows syntax-highlighted spans. Its hidden editable
    // source owns replacements; its visible code owns the search highlight.
    let visual;
    if (codeBlock) {
      const preview = codeBlock.querySelector(":scope > pre.vditor-wysiwyg__preview > code");
      if (preview && !codeBlock.querySelector(".vditor-wysiwyg__pre").getClientRects().length) {
        pieces = []; value = "";
        const walker = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) append(walker.currentNode);
        if (value === plain.value) visual = pieces;
      }
    }
    for (const result of plain.value.matchAll(pattern)) {
      const start = result.index, end = start + result[0].length;
      const source = findRange(plain.pieces, start, end);
      matches.push({source, view:visual ? findRange(visual, start, end) : source, codeBlock});
    }
    pieces = []; value = "";
  }
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE) { append(node); return; }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.matches('[data-type="code-block"]')) {
      boundary(); codeBlock = node;
      const code = node.querySelector(":scope > pre.vditor-wysiwyg__pre > code");
      if (code) for (const child of code.childNodes) visit(child);
      boundary(); codeBlock = null;
      return;
    }
    // Lute stores the source for entities and escapes beside the displayed
    // character. Index its rendered spelling only, then replace the entire atom.
    if (node.matches('span[data-type="html-entity"],span[data-type="backslash"]')) {
      const visible = node.querySelector(":scope > .vditor-wysiwyg__preview");
      if (visible) {
        const walker = document.createTreeWalker(visible, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) append(walker.currentNode);
      } else for (const child of node.childNodes) { if (child !== node.firstElementChild) visit(child); }
      return;
    }
    if (node.matches('.vditor-wysiwyg__block,.vditor-wysiwyg__preview,.vditor-copy,[contenteditable="false"],[data-type="toc-block"],button,svg,script,style,textarea,br,hr,img,input')) {
      boundary(); return;
    }
    const block = node.matches("p,h1,h2,h3,h4,h5,h6,li,th,td,div,blockquote,pre");
    if (block) boundary();
    for (const child of node.childNodes) visit(child);
    if (block) boundary();
  }
  for (const child of body.childNodes) visit(child);
  boundary();
  return matches;
}

function findRange(pieces, start, end) {
  function at(index) {
    let low = 0, high = pieces.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (pieces[mid].start <= index) low = mid;
      else high = mid - 1;
    }
    return pieces[low];
  }
  const first = at(start), last = at(end - 1), range = document.createRange();
  range.setStart(first.node, first.offset + start - first.start);
  range.setEnd(last.node, last.offset + end - last.start);
  return range;
}

function installDocumentFind(editor, publish) {
  const state = editor.vditor, body = state.wysiwyg.element;
  const bar = document.createElement("section");
  bar.id = "document-find"; bar.hidden = true;
  bar.setAttribute("role", "search"); bar.setAttribute("aria-label", "文内查找与替换");
  const iconButton = (action, label, icon) => '<button type="button" data-find="' + action + '" aria-label="' +
    label + '" title="' + label + '">' + icon + '</button>';
  bar.innerHTML = '<div class="find-line">' +
    iconButton("expand", "展开或收起替换", inkIcon("disclosure")) +
    '<input name="query" type="text" aria-label="查找内容" placeholder="查找文档" autocomplete="off" spellcheck="false">' +
    '<output aria-live="polite"></output>' + iconButton("previous", "上一处（⇧↩）", contextIcon("up")) +
    iconButton("next", "下一处（↩）", contextIcon("down")) + iconButton("close", "关闭查找（Esc）", contextIcon("close")) +
    '</div><div class="find-line find-replace" hidden><input name="replacement" aria-label="替换为" placeholder="替换为" spellcheck="false">' +
    '<button type="button" data-find="replace">替换</button><button type="button" data-find="all">全部替换</button></div>';
  document.body.append(bar);
  const query = bar.querySelector('[name="query"]'), replacement = bar.querySelector('[name="replacement"]');
  const output = bar.querySelector("output"), replaceRow = bar.querySelector(".find-replace");
  const expand = bar.querySelector('[data-find="expand"]'), buttons = bar.querySelectorAll('[data-find="previous"],[data-find="next"],[data-find="replace"],[data-find="all"]');
  const native = window.Highlight && CSS.highlights && CSS.supports("selector(::highlight(ink-find-active))");
  const marker = document.createElement("div"), revealStyle = document.createElement("style");
  marker.id = "find-match-marker"; marker.hidden = true;
  document.body.append(marker); document.head.append(revealStyle);
  let results = [], index = 0, origin = null, previousSelection = null, returnFocus = null;

  function expandReplace(show) {
    replaceRow.hidden = !show;
    expand.setAttribute("aria-expanded", String(show));
  }
  function position() { bar.style.top = (body.parentElement.getBoundingClientRect().top + 5) + "px"; }
  function paint(scroll) {
    const current = results[index];
    revealStyle.textContent = "";
    if (current && scroll) window.ink.folds?.reveal(current.source.startContainer.parentElement);
    if (current?.codeBlock && current.view === current.source && !current.view.getBoundingClientRect().height) {
      // Diagrams and pending previews may have no visible text ranges.
      const selector = editorSelectorFor(current.codeBlock);
      revealStyle.textContent = selector + " > pre.vditor-wysiwyg__pre{display:block!important}" +
        selector + " > .vditor-wysiwyg__preview{display:none!important}";
    }
    if (current && scroll) {
      const area = body.getBoundingClientRect(), cell = current.view.startContainer.parentElement.closest("td,th");
      const table = cell?.closest("table[data-block]");
      const frozen = table && window.ink.tableFreeze.insets(table);
      if (table) {
        const grid = table.getBoundingClientRect(), rect = current.view.getBoundingClientRect();
        const left = grid.left + (frozen && cell.cellIndex >= frozen.cols ? frozen.width : 0);
        if (rect.right > grid.right || rect.left < left) {
          const box = cell.getBoundingClientRect();
          const reveal = frozen && box.width <= grid.right - left ? box.left : rect.left - 12;
          table.scrollLeft += reveal - left;
        }
      }
      const rect = current.view.getBoundingClientRect();
      const inset = frozen && cell.parentElement.rowIndex >= frozen.rows ? frozen.height : 0;
      if (rect.height && (rect.top < Math.max(area.top + inset, bar.getBoundingClientRect().bottom) + 4 || rect.bottom > area.bottom - 4)) {
        body.scrollTop += rect.top - area.top - (area.height + inset) / 2;
      }
    }
    if (native) {
      const all = new Highlight();
      for (const match of results) all.add(match.view);
      CSS.highlights.set("ink-find-results", all);
      CSS.highlights.set("ink-find-active", current ? new Highlight(current.view) : new Highlight());
    } else fallbackMarker();
    output.textContent = query.value ? (current ? (index + 1) + " / " + results.length : "无匹配") : "";
    for (const button of buttons) button.disabled = !current;
  }
  function fallbackMarker() {
    const rect = results[index]?.view.getBoundingClientRect(), frame = body.getBoundingClientRect();
    marker.hidden = bar.hidden || !rect?.height || rect.bottom <= frame.top || rect.top >= frame.bottom;
    if (!marker.hidden) {
      Object.assign(marker.style, {left:rect.left + "px", top:Math.max(frame.top, rect.top) + "px", width:rect.width + "px",
        height:(Math.min(frame.bottom, rect.bottom) - Math.max(frame.top, rect.top)) + "px"});
    }
  }
  function refresh(scroll = false) {
    results = documentFindMatches(body, query.value);
    index = Math.max(0, Math.min(index, results.length - 1));
    paint(scroll);
  }
  function move(step) {
    if (!results.length) return;
    index = (index + step + results.length) % results.length;
    paint(true);
  }
  function replace(all) {
    // Pending input and syntax highlighting can split or replace indexed nodes.
    // Resolve positions after taking the checkpoint and before each transaction.
    checkpointPendingEdits(editor);
    results = documentFindMatches(body, query.value);
    let picked = all ? results : results.slice(index, index + 1);
    if (!picked.length) { refresh(); return; }
    // One HTML entity can display several characters. Split only the affected
    // atoms, before building the live Ranges used for reverse-order replacement.
    const composite = new Map();
    for (const {source} of picked) {
      for (const node of [source.startContainer, source.endContainer]) {
        const atom = node.parentElement.closest('span[data-type="html-entity"]');
        const text = atom?.querySelector(":scope > .vditor-wysiwyg__preview")?.textContent;
        if (text && [...text].length > 1) composite.set(atom, text);
      }
    }
    if (composite.size) {
      for (const [atom, text] of composite) {
        const fragment = document.createDocumentFragment();
        for (const char of text) fragment.append(markdownLiteralFragment(char, !atom.closest("td,th")));
        atom.replaceWith(fragment);
      }
      results = documentFindMatches(body, query.value);
      picked = all ? results : results.slice(index, index + 1);
    }
    const codeBlocks = new Set();
    let end;
    for (const match of [...picked].reverse()) {
      const range = match.source;
      const atom = 'span[data-type="html-entity"],span[data-type="backslash"]';
      const start = range.startContainer.parentElement.closest(atom), finish = range.endContainer.parentElement.closest(atom);
      if (start) range.setStartBefore(start);
      if (finish) range.setEndAfter(finish);
      range.deleteContents();
      if (replacement.value) {
        const context = range.startContainer.nodeType === Node.ELEMENT_NODE ?
          range.startContainer : range.startContainer.parentElement;
        const insert = match.codeBlock || context.closest("code") ? document.createTextNode(replacement.value) :
          markdownLiteralFragment(replacement.value, !context.closest("td,th"));
        const last = insert.lastChild || insert;
        range.insertNode(insert);
        range.setStartAfter(last);
      }
      range.collapse(true);
      end = range;
      if (match.codeBlock) codeBlocks.add(match.codeBlock);
    }
    const previews = [...codeBlocks].map(prepareCodePreview);
    const toc = state.outline.render(state);
    for (const block of body.querySelectorAll('[data-type="toc-block"]')) block.innerHTML = toc || "[ToC]";
    state.undo.addToUndoStack(state);
    for (const preview of previews) renderPreparedCodePreview(state, preview);
    publish();
    results = documentFindMatches(body, query.value);
    index = all ? 0 : Math.max(0, results.findIndex(m => m.source.compareBoundaryPoints(Range.START_TO_START, end) >= 0));
    paint(true);
  }
  function reset(restore = false) {
    if (bar.hidden) return;
    observer.disconnect();
    bar.hidden = marker.hidden = true;
    revealStyle.textContent = "";
    if (native) { CSS.highlights.delete("ink-find-results"); CSS.highlights.delete("ink-find-active"); }
    results = []; index = 0;
    if (restore) {
      const sel = getSelection();
      (returnFocus?.isConnected ? returnFocus : body).focus({preventScroll:true});
      if (previousSelection?.anchor.startContainer.isConnected && previousSelection.focus.startContainer.isConnected) {
        const {anchor, focus} = previousSelection;
        sel.setBaseAndExtent(anchor.startContainer, anchor.startOffset, focus.startContainer, focus.startOffset);
        state.wysiwyg.range = sel.getRangeAt(0).cloneRange();
      }
      if (origin) restoreReadingViewport(body, origin);
    }
    origin = previousSelection = returnFocus = null;
  }
  function open(withReplace = false) {
    if (document.querySelector("dialog[open]")) return;
    if (bar.hidden) {
      origin = captureReadingViewport(body);
      returnFocus = document.activeElement === document.body ? body : document.activeElement;
      const sel = getSelection();
      if (sel.rangeCount && body.contains(sel.anchorNode) && body.contains(sel.focusNode)) {
        const anchor = document.createRange(), focus = document.createRange();
        anchor.setStart(sel.anchorNode, sel.anchorOffset); anchor.collapse(true);
        focus.setStart(sel.focusNode, sel.focusOffset); focus.collapse(true);
        previousSelection = {anchor, focus};
        const text = sel.toString();
        if (text && text.length < 250 && !text.includes("\n")) query.value = text;
      }
      index = 0;
      bar.hidden = false;
      observer.observe(body, {subtree:true, childList:true, characterData:true});
    }
    expandReplace(withReplace); position(); query.focus({preventScroll:true}); query.select(); refresh(true);
  }
  const observer = new MutationObserver(() => { if (!bar.hidden) refresh(); });
  const layoutObserver = new ResizeObserver(() => { if (!bar.hidden) position(); });
  layoutObserver.observe(state.toolbar.element);
  layoutObserver.observe(body.parentElement);
  query.addEventListener("input", () => { index = 0; refresh(true); });
  bar.addEventListener("click", event => {
    const action = event.target.closest("button")?.dataset.find;
    if (action === "close") reset(true);
    else if (action === "expand") { expandReplace(replaceRow.hidden); (replaceRow.hidden ? query : replacement).focus(); }
    else if (action === "next" || action === "previous") move(action === "next" ? 1 : -1);
    else if (action === "replace" || action === "all") replace(action === "all");
  });
  document.addEventListener("keydown", event => {
    if (event.isComposing || event.defaultPrevented || document.querySelector("dialog[open]")) return;
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "f") {
      event.preventDefault(); event.stopImmediatePropagation(); open(event.altKey);
    } else if (!bar.hidden && event.key === "Escape") {
      event.preventDefault(); event.stopImmediatePropagation(); reset(true);
    } else if (bar.contains(event.target) && event.key === "Enter" && event.target.tagName === "INPUT") {
      event.preventDefault();
      if (event.target === replacement) replace(false);
      else move(event.shiftKey ? -1 : 1);
    }
  }, true);
  if (!native) document.addEventListener("scroll", () => { if (!bar.hidden) fallbackMarker(); }, true);
  return {open, reset};
}
