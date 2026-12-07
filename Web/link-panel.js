"use strict";

function installLinkPanel(editor, publish) {
  const state = editor.vditor, body = state.wysiwyg.element;
  const button = state.toolbar.elements.link.querySelector("button");
  const panel = document.createElement("form");
  panel.id = "link-panel";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-labelledby", "link-panel-title");
  panel.innerHTML = `
    <div class="link-panel-head">
      <h2 id="link-panel-title">插入链接</h2>
      <button type="button" data-link-cancel>取消</button><button type="submit" data-link-done>完成</button>
    </div>
    <label class="link-panel-field"><span>显示文字</span><input name="label" placeholder="留空时显示链接地址"></label>
    <label class="link-panel-field"><span>链接地址</span><input name="url" inputmode="url" spellcheck="false" placeholder="https://example.com"></label>
    <label class="link-panel-field"><span>悬停提示<small>选填</small></span><input name="title" placeholder="鼠标停留时显示的文字"></label>`;
  panel.autocomplete = "off";
  state.element.append(panel);
  button.setAttribute("aria-controls", panel.id);
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");
  const fields = panel.elements;
  let draft, frame = 0;

  const elementOf = node => node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const clean = value => value.replace(/^[\s\u200b-\u200d\u2060\ufeff]+|[\s\u200b-\u200d\u2060\ufeff]+$/gu, "");
  function currentRange() {
    const selection = getSelection(), live = selection.rangeCount && selection.getRangeAt(0);
    for (const range of [live, state.wysiwyg.range]) {
      if (range && body.contains(range.commonAncestorContainer)) return range.cloneRange();
    }
    const end = document.createRange();
    end.selectNodeContents(body.lastElementChild || body);
    end.collapse(false);
    return end;
  }

  function position() {
    frame = 0;
    if (!draft) return;
    const area = body.getBoundingClientRect();
    let rect = (draft.link || draft.range).getBoundingClientRect();
    if (!rect.height) {
      const block = elementOf(draft.range.startContainer);
      const box = block.getBoundingClientRect(), css = getComputedStyle(block);
      const left = box.left + parseFloat(css.paddingLeft);
      const top = box.top + parseFloat(css.paddingTop);
      rect = {left, top, bottom:top + (parseFloat(css.lineHeight) || 22)};
    }
    const gap = 8, top = Math.max(gap, area.top + gap), bottom = Math.min(innerHeight, area.bottom) - gap;
    panel.style.setProperty("--link-height", Math.max(1, bottom - top) + "px");
    const height = panel.offsetHeight, width = panel.offsetWidth;
    const below = rect.bottom + gap, roomBelow = bottom - below, roomAbove = rect.top - gap - top;
    const preferred = height <= roomBelow || roomBelow >= roomAbove ? below : rect.top - gap - height;
    panel.style.setProperty("--link-left", Math.max(gap, Math.min(rect.left, innerWidth - gap - width)) + "px");
    panel.style.setProperty("--link-top", Math.max(top, Math.min(preferred, bottom - height)) + "px");
  }
  function schedulePosition() { if (draft && !frame) frame = requestAnimationFrame(position); }
  document.addEventListener("scroll", schedulePosition, {capture:true, passive:true});
  window.addEventListener("resize", schedulePosition);
  new ResizeObserver(schedulePosition).observe(body);

  function restore(range, backward = false) {
    if (!body.contains(range.commonAncestorContainer)) return;
    body.focus({preventScroll:true});
    const selection = getSelection();
    if (backward) selection.setBaseAndExtent(range.endContainer, range.endOffset, range.startContainer, range.startOffset);
    else { selection.removeAllRanges(); selection.addRange(range); }
    state.wysiwyg.range = range.cloneRange();
  }
  function close(restoreSelection = false) {
    if (!draft) return;
    const {range, backward} = draft;
    draft = null;
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (restoreSelection) restore(range, backward);
  }

  function open(link, range) {
    const start = elementOf(range.startContainer), end = elementOf(range.endContainer);
    const excluded = '.vditor-wysiwyg__block,[contenteditable=false],pre:not([contenteditable=true])';
    if (start.closest(excluded) || end.closest(excluded)) return;
    // A single Markdown link can only cover inline content of one block.
    if (start.closest("p,h1,h2,h3,h4,h5,h6,li,th,td") !== end.closest("p,h1,h2,h3,h4,h5,h6,li,th,td")) {
      editor.tip("请选择同一段落或单元格中的文字插入链接。");
      return;
    }
    const selection = getSelection();
    const backward = !range.collapsed && selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
    const label = link ? link.textContent : range.toString();
    draft = {link, range, backward, label};
    fields.label.value = label;
    fields.url.value = link?.getAttribute("href") || "";
    fields.title.value = link?.getAttribute("title") || "";
    panel.querySelector("h2").textContent = link ? "编辑链接" : "插入链接";
    panel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    position();
    (clean(label) || link ? fields.url : fields.label).focus({preventScroll:true});
  }
  function edit(link) {
    const selection = getSelection();
    if (!body.contains(link) || (!selection.isCollapsed && body.contains(selection.anchorNode))) return;
    if (!clean(link.getAttribute("href") || "") || (!clean(link.textContent) && !link.querySelector("img"))) return;
    const range = currentRange();
    if (!link.contains(range.commonAncestorContainer)) { range.selectNodeContents(link); range.collapse(false); }
    open(link, range);
  }

  button.addEventListener("mousedown", event => event.preventDefault());
  button.addEventListener("click", event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    const range = currentRange();
    open(elementOf(range.commonAncestorContainer).closest("a"), range);
  }, true);

  function apply() {
    if (!draft) return;
    const {link, range, label:original} = draft;
    const url = clean(fields.url.value), title = clean(fields.title.value);
    const label = clean(fields.label.value) ? fields.label.value : "";
    close(true);
    if (!body.contains(range.commonAncestorContainer) || (link && !body.contains(link))) return;
    const content = link || range.cloneContents();
    const keepContents = label === original && (!!label || !!content.querySelector("img")) ||
      !url && !label && !!clean(original);
    const text = label || url;
    if ((!link && !url && (!text || keepContents)) || (link && url && keepContents &&
        link.getAttribute("href") === url && (link.getAttribute("title") || "") === title)) return;

    checkpointPendingEdits(editor);
    let node;
    if (link) {
      if (!keepContents) {
        let target = link;
        while (target.childNodes.length === 1 && target.firstElementChild?.matches("strong,em,del,code,mark,u,span"))
          target = target.firstElementChild;
        target.textContent = text;
      }
      if (url) node = link;
      else {
        node = link.lastChild;
        range.setStartBefore(link);
        range.collapse(true);
        link.replaceWith(...link.childNodes);
      }
    } else {
      node = url ? document.createElement("a") : document.createTextNode(text);
      if (url && keepContents) {
        const inline = range.extractContents();
        for (const nested of inline.querySelectorAll("a")) nested.replaceWith(...nested.childNodes);
        node.append(inline);
      } else {
        range.deleteContents();
        if (url) node.textContent = text;
      }
      if (range.startContainer === body) {
        const p = document.createElement("p");
        p.dataset.block = "0";
        range.insertNode(p);
        range.selectNodeContents(p);
      }
      range.insertNode(node);
    }
    if (url) {
      node.setAttribute("href", url);
      if (title) node.setAttribute("title", title); else node.removeAttribute("title");
    }
    if (node) range.setStartAfter(node);
    range.collapse(true);
    restore(range);
    clearTimeout(state.wysiwyg.afterRenderTimeoutId);
    state.undo.addToUndoStack(state);
    publish();
  }

  panel.addEventListener("submit", event => { event.preventDefault(); apply(); });
  panel.querySelector("[data-link-cancel]").onclick = () => close(true);
  panel.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" || (event.key === "Enter" && event.target.matches("input") &&
        !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") close(true); else apply();
    }
  });
  document.addEventListener("pointerdown", event => {
    if (!panel.contains(event.target) && !button.contains(event.target)) close();
  }, true);
  document.addEventListener("visibilitychange", () => { if (document.hidden) close(); });
  return {edit, close};
}
