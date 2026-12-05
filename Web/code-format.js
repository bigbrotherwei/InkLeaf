"use strict";

// Quote literal code on Lute's private serializer copy, so the live editor
// always displays the actual characters rather than Markdown's escapes.
function preserveCodeLiterals(lute) {
  // Backticks mixed with a literal backslash-pipe can make Lute split a
  // pipe-table cell even with a longer delimiter. HTML code is unambiguous
  // in other Markdown readers too. Only this exceptional span uses it.
  const opening = '<code data-inkleaf-literal="1">';
  function htmlMarker(text) {
    const mark = document.createElement("code");
    mark.dataset.type = "html-inline";
    mark.textContent = "\u200b" + text;
    return mark;
  }
  function encodeTableCode(code) {
    const nodes = document.createDocumentFragment();
    nodes.append(htmlMarker(opening));
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType === Node.TEXT_NODE) {
        nodes.append(node.data.replace(/\u200b/g, "").replace(/[!-\/:-@\[-`{-~]/g,
          char => "&#" + char.charCodeAt(0) + ";"));
      } else if (node.matches("wbr")) nodes.append(node.cloneNode());
    }
    nodes.append(htmlMarker("</code>"));
    code.replaceWith(nodes);
  }
  function decodeTableCode(html) {
    if (!html.includes("data-inkleaf-literal")) return html;
    const fragment = document.createElement("template");
    fragment.innerHTML = html;
    for (const mark of fragment.content.querySelectorAll(':is(td,th) code[data-type="html-inline"]')) {
      if (mark.textContent.replace(/\u200b/g, "") !== opening) continue;
      const code = document.createElement("code");
      code.dataset.marker = "`";
      let end = mark.nextSibling;
      while (end && !(end.nodeType === 1 && end.matches('code[data-type="html-inline"]') &&
                     end.textContent.replace(/\u200b/g, "") === "</code>")) {
        if (end.nodeName === "WBR") code.append(end.cloneNode());
        else {
          const preview = end.querySelector?.(":scope > .vditor-wysiwyg__preview");
          code.append((preview || end).textContent.replace(/\u200b/g, ""));
        }
        end = end.nextSibling;
      }
      if (end) {
        while (mark.nextSibling !== end) mark.nextSibling.remove();
        end.remove(); mark.replaceWith(code);
      }
    }
    return fragment.innerHTML;
  }
  function forLute(html) {
    const fenced = html.includes('data-type="code-block"') && /&amp;[a-z#<]/i.test(html);
    const inline = html.includes('data-marker="`') && (html.includes("\\|") || />[^<]*`/.test(html));
    if (!fenced && !inline) return html;
    const fragment = document.createElement("template");
    fragment.innerHTML = html;
    let changed = false;
    if (inline) for (const code of fragment.content.querySelectorAll('code[data-marker]:not([data-type])')) {
      const text = code.textContent, ticks = text.match(/`+/g) || [];
      const protectedPipe = code.closest("td,th") && text.includes("\\|");
      if (protectedPipe && ticks.length) { encodeTableCode(code); changed = true; continue; }
      let width = ticks.reduce((max, run) => Math.max(max, run.length + 1), code.dataset.marker.length);
      if (protectedPipe && width % 2 === 0) width++;
      if (width > code.dataset.marker.length) { code.dataset.marker = "`".repeat(width); changed = true; }
      if (protectedPipe) {
        // The table parser consumes a backslash before every pipe. Lute
        // supplies it only when the code does not already end in a backslash.
        const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
        let previous = "";
        while (walker.nextNode()) {
          const node = walker.currentNode, raw = node.data;
          node.data = raw.replace(/\|/g, (pipe, i) => (i ? raw[i - 1] : previous) === "\\" ? "\\|" : pipe);
          if (raw.length) previous = raw.at(-1);
        }
        changed = true;
      }
    }
    if (fenced) for (const code of fragment.content.querySelectorAll('[data-type="code-block"] > pre:first-child > code')) {
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.data.includes("&")) continue;
        node.data = node.data.replaceAll("&", "&amp;");
        changed = true;
      }
    }
    return changed ? fragment.innerHTML : html;
  }
  const serialize = lute.VditorDOM2Md.bind(lute);
  const normalize = lute.SpinVditorDOM.bind(lute);
  lute.VditorDOM2Md = html => serialize(forLute(html));
  lute.SpinVditorDOM = html => decodeTableCode(normalize(forLute(html)));
  const parse = lute.Md2VditorDOM.bind(lute);
  lute.Md2VditorDOM = markdown => decodeTableCode(parse(markdown));
}

function installCodeFormatting(editor, publish) {
  const state = editor.vditor;
  preserveCodeLiterals(state.lute);
  const body = state.wysiwyg.element;
  const button = state.toolbar.elements.code.querySelector('button[data-type="code"]');
  const diagramButton = state.toolbar.elements.diagram.querySelector("button");
  const atomic = 'table,img,hr,svg,video,audio,iframe,input,[contenteditable="false"],div.vditor-wysiwyg__block';
  const elementOf = node => node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;

  function edgeChild(container, node, offset, start) {
    if (container === node) return container.childNodes[offset - (start ? 0 : 1)];
    while (node.parentNode !== container) node = node.parentNode;
    return node;
  }

  // An HTML entity keeps its spelling in a hidden sibling of the visible
  // character. A Markdown escape likewise has a hidden backslash. Splitting at
  // the character boundary must take its hidden source along with it.
  function alignInlineEdge(range, start) {
    const node = start ? range.startContainer : range.endContainer;
    const offset = start ? range.startOffset : range.endOffset;
    const wrapper = elementOf(node).closest('span[data-type="html-entity"],span[data-type="backslash"]');
    if (!wrapper) return;
    const visible = wrapper.querySelector(".vditor-wysiwyg__preview") || wrapper;
    if (!visible.contains(node)) return;
    const part = document.createRange();
    part.selectNodeContents(visible);
    if (visible === wrapper && wrapper.firstElementChild) part.setStartAfter(wrapper.firstElementChild);
    part.setEnd(node, offset);
    if (!part.toString()) {
      if (start) range.setStartBefore(wrapper); else range.setEndBefore(wrapper);
      return;
    }
    part.selectNodeContents(visible);
    part.setStart(node, offset);
    if (!part.toString()) {
      if (start) range.setStartAfter(wrapper); else range.setEndAfter(wrapper);
    }
  }

  // A partial Range clone may end in an empty <strong>, paragraph or list
  // item. Remove only such shells along the cut, keeping actual line breaks.
  function trimCut(parent, atEnd) {
    while (parent.hasChildNodes()) {
      const child = atEnd ? parent.lastChild : parent.firstChild;
      if (child.nodeType === Node.TEXT_NODE && child.data.replace(/\u200b/g, "")) return;
      if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.matches("br," + atomic)) return;
        trimCut(child, atEnd);
        if (child.hasChildNodes()) return;
      }
      child.remove();
    }
  }

  // A suffix cloned from the middle of an ordered list retains its old start
  // attribute. Follow the cut edge, matching surviving children from the end.
  function keepListNumbers(original, copy) {
    while (copy && original?.tagName === copy.tagName) {
      const skipped = original.childElementCount - copy.childElementCount;
      if (copy.tagName === "OL" && skipped && copy.firstElementChild) {
        copy.start = original.start + skipped;
        const marker = String(copy.start) + (copy.dataset.marker?.endsWith(")") ? ")" : ".");
        copy.dataset.marker = copy.dataset.style = marker;
        copy.firstElementChild.dataset.marker = marker;
      }
      original = original.children[skipped];
      copy = copy.firstElementChild;
    }
  }

  function codeBlock(text, language) {
    const runs = text.match(/`+/g) || [];
    const length = runs.reduce((n, run) => Math.max(n, run.length + 1), 3);
    const fence = "`".repeat(length);
    const template = document.createElement("template");
    template.innerHTML = state.lute.Md2VditorDOM(fence + language + "\n" + text + "\n" + fence);
    return template.content.firstElementChild;
  }

  // Keep the real WebKit selection (including backwards drags) while pressing
  // the toolbar button. Vditor dispatches its keyboard shortcut to this button.
  button.addEventListener("mousedown", event => {
    if (!getSelection().isCollapsed && body.contains(getSelection().anchorNode)) event.preventDefault();
  });
  diagramButton.addEventListener("mousedown", event => event.preventDefault());
  button.addEventListener("click", insertBlock, true);
  diagramButton.addEventListener("click", insertBlock, true);
  function insertBlock(event) {
    const diagram = event.currentTarget === diagramButton;
    const selection = getSelection();
    if (!diagram && (selection.isCollapsed || !body.contains(selection.anchorNode))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (composing) return;
    if (diagram && (!selection.rangeCount || !body.contains(selection.anchorNode))) {
      const saved = state.wysiwyg.range;
      body.focus({preventScroll:true});
      if (saved && body.contains(saved.commonAncestorContainer)) {
        selection.removeAllRanges();
        selection.addRange(saved);
      } else selection.collapse(body, body.childNodes.length);
    }
    if (!selection.rangeCount || !body.contains(selection.focusNode)) return;
    const range = selection.getRangeAt(0).cloneRange();
    if (elementOf(range.startContainer).closest(atomic) || elementOf(range.endContainer).closest(atomic) ||
        range.cloneContents().querySelector(atomic)) {
      editor.tip(diagram ? "请在段落、标题、列表或引用中插入流程图。" : "请从段落、标题、列表或引用中选取文字，再转为代码块。");
      return;
    }

    // Range.toString() concatenates paragraphs and includes hidden preview
    // source. WebKit's visible selection preserves hard breaks and paragraph gaps.
    const text = diagram && selection.isCollapsed ? "flowchart LR\n    A[开始] --> B[结束]" :
      selection.toString().replace(/\u200b/g, "");
    if (!text) return;
    const block = codeBlock(text, diagram ? "mermaid" : "");
    // The undo checkpoint temporarily inserts a caret marker and can split
    // a direct text node of a tight list. Resolve the live endpoints afterwards.
    state.undo.addToUndoStack(state);
    const edit = selection.getRangeAt(0).cloneRange();
    alignInlineEdge(edit, true);
    alignInlineEdge(edit, false);
    const container = elementOf(edit.commonAncestorContainer).closest("li,blockquote") || body;
    if (edit.collapsed && edit.startContainer === container) edit.insertNode(block);
    else replaceRange(edit, container, block);

    const preview = block.querySelector(".vditor-wysiwyg__preview");
    if (diagram) {
      setDiagramEditing(editor, preview, true);
    } else {
      const hljs = state.options.preview.hljs;
      // New code blocks have no language. Their plaintext preview is already
      // rendered; avoid a later highlighter mutation becoming a second undo.
      if (hljs.enable !== false) preview.querySelector("code").classList.add("hljs");
      Vditor.codeRender(preview, hljs);
      preview.dataset.render = "1";
      const source = block.querySelector(".vditor-wysiwyg__pre");
      source.style.display = "block";
      const code = source.querySelector("code").firstChild;
      body.focus({preventScroll: true});
      selection.collapse(code, Math.max(0, code.length - 1));
      state.wysiwyg.range = selection.getRangeAt(0).cloneRange();
      block.dispatchEvent(new MouseEvent("click", {bubbles: true}));
    }
    const toc = state.outline.render(state);
    for (const item of body.querySelectorAll('[data-type="toc-block"]')) item.innerHTML = toc || "[ToC]";
    // We own this edit's checkpoint. A queued Vditor checkpoint would record
    // a second change when the asynchronous renderer replaces the preview with SVG.
    clearTimeout(state.wysiwyg.afterRenderTimeoutId);
    state.undo.addToUndoStack(state);
    if (diagram) renderPreparedCodePreview(state, preview);
    publish();
  }

  function replaceRange(edit, container, block) {
    const first = edgeChild(container, edit.startContainer, edit.startOffset, true);
    const last = edgeChild(container, edit.endContainer, edit.endOffset, false);
    const prefix = edit.cloneRange(), suffix = edit.cloneRange();
    prefix.collapse(true);
    prefix.setStartBefore(first);
    suffix.collapse(false);
    suffix.setEndAfter(last);
    const before = prefix.cloneContents(), after = suffix.cloneContents();
    trimCut(before, true);
    trimCut(after, false);
    if (last.nodeType === Node.ELEMENT_NODE) keepListNumbers(last, after.firstElementChild);
    if (first === last && first.nodeType === Node.ELEMENT_NODE && /^H[1-6]$/.test(first.tagName) &&
        before.firstElementChild && after.firstElementChild) {
      after.firstElementChild.removeAttribute("id");
      after.firstElementChild.removeAttribute("data-id");
    }

    const affected = document.createRange();
    affected.setStartBefore(first);
    affected.setEndAfter(last);
    affected.deleteContents();
    const replacement = document.createDocumentFragment();
    replacement.append(before, block, after);
    affected.insertNode(replacement);

  }
}
