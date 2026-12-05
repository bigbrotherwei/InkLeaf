"use strict";

function installLinkPanel(editor, publish) {
  const state = editor.vditor;
  const {element: body, popover: panel} = state.wysiwyg;
  const button = state.toolbar.elements.link.querySelector("button");
  let anchor, frame = 0;

  function linkIn(range) {
    if (!range || !body.contains(range.startContainer)) return null;
    const node = range.startContainer;
    const element = node.nodeType === 1 ? node : node.parentElement;
    return element.closest("a") || node.childNodes[range.startOffset]?.closest?.("a");
  }

  function position() {
    frame = 0;
    if (panel.dataset.context !== "a" || panel.style.display === "none") return;
    const area = body.getBoundingClientRect();
    const rect = anchor?.isConnected ? anchor.getBoundingClientRect() : area;
    const gap = 8, top = Math.max(gap, area.top + gap), bottom = Math.min(innerHeight, area.bottom) - gap;
    panel.style.setProperty("--link-height", Math.max(1, bottom - top) + "px");
    const height = panel.offsetHeight, width = panel.offsetWidth;
    const below = rect.bottom + gap, roomBelow = bottom - below, roomAbove = rect.top - gap - top;
    const preferred = height <= roomBelow || roomBelow >= roomAbove ? below : rect.top - gap - height;
    const left = Math.max(gap, Math.min(rect.left, innerWidth - gap - width));
    panel.style.setProperty("--link-left", left + "px");
    panel.style.setProperty("--link-top", Math.max(top, Math.min(preferred, bottom - height)) + "px");
  }

  function schedulePosition() {
    if (!frame && panel.dataset.context === "a" && panel.style.display !== "none") {
      frame = requestAnimationFrame(position);
    }
  }

  function finish() {
    panel.style.display = "none";
    button.classList.remove("vditor-menu--current");
    if (!anchor?.isConnected) return;
    const range = document.createRange();
    range.setStartAfter(anchor);
    range.collapse(true);
    body.focus({preventScroll:true});
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    editor.vditor.wysiwyg.range = range.cloneRange();
  }

  panel.addEventListener("keydown", event => {
    if (panel.dataset.context !== "a" || event.isComposing) return;
    if (event.key === "Escape" || (event.key === "Enter" && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
      finish();
    } else if (event.key === "Tab") {
      // Vditor otherwise cycles among its three inputs, including on Shift+Tab.
      event.stopPropagation();
    }
  }, true);
  document.addEventListener("scroll", schedulePosition, {capture:true, passive:true});
  window.addEventListener("resize", schedulePosition);
  new ResizeObserver(schedulePosition).observe(body);

  // Vditor refreshes toolbar marks after a delay. A quick switch from a link
  // into a table cell must insert at the new selection, rather than unlink it.
  button.addEventListener("click", () => {
    const selection = getSelection();
    if (selection.rangeCount && body.contains(selection.anchorNode) && !linkIn(selection.getRangeAt(0))) {
      button.classList.remove("vditor-menu--current");
    }
  }, true);

  function render(fields) {
    const head = document.createElement("div");
    head.className = "link-panel-head";
    const title = document.createElement("h2");
    title.textContent = anchor?.getAttribute("href") ? "编辑链接" : "插入链接";
    const done = document.createElement("button");
    done.type = "button";
    done.dataset.linkDone = "";
    done.textContent = "完成";
    done.onclick = finish;
    head.append(title, done);
    panel.replaceChildren(head);
    const labels = ["显示文字", "链接地址", "悬停提示"];
    const hints = ["文档中显示的文字", "https://example.com", "鼠标停留时显示的文字"];
    fields.forEach((input, i) => {
      const label = document.createElement("label");
      label.className = "link-panel-field";
      const caption = document.createElement("span");
      caption.textContent = labels[i];
      if (i === 2) {
        const optional = document.createElement("small");
        optional.textContent = "选填";
        caption.append(optional);
      }
      label.append(caption, input);
      panel.append(label);
      input.placeholder = hints[i];
      if (i === 1) { input.spellcheck = false; input.inputMode = "url"; }
    });
    queueMicrotask(position); // Vditor shows the shared panel after this hook returns.
  }

  function showNative() {
    const selection = getSelection();
    anchor = linkIn(selection.rangeCount && selection.getRangeAt(0)) || linkIn(state.wysiwyg.range);
    const fields = panel.querySelectorAll("input");
    if (fields.length === 3) render(fields);
  }

  function edit(link) {
    const selection = getSelection();
    if (!body.contains(link) || link.closest('[contenteditable="false"]') ||
        (!selection.isCollapsed && body.contains(selection.anchorNode))) return;
    anchor = link;
    const fields = [link.textContent, link.getAttribute("href"), link.getAttribute("title")].map(value => {
      const input = document.createElement("input");
      input.className = "vditor-input";
      input.value = value || "";
      return input;
    });
    fields.forEach((input, i) => input.addEventListener("input", () => {
      if (i === 0 && input.value.trim()) link.textContent = input.value;
      if (i === 1) link.setAttribute("href", input.value);
      if (i === 2) link.setAttribute("title", input.value);
      state.undo.addToUndoStack(state);
      publish();
    }));
    panel.dataset.context = "a";
    panel.style.display = "block";
    render(fields);
    fields[1].focus({preventScroll:true});
  }

  return {showNative, edit};
}
