"use strict";

const get = id => document.getElementById(id);
const root = get("editor");
if (window.inkNativeTabHeader === true) root.dataset.nativeTabHeader = "";
const cdn = "inkui://bundle/Vendor/vditor";
const post = (type, payload = {}) => window.webkit.messageHandlers.leaf.postMessage({type, ...payload});
const markdown = {footnotes: true, toc: true, mark: true, sub: true, sup: true, sanitize: true, listStyle: true};
let original = "";
let baseline = "";
let lastPublished = "";
let cachedMarkdown;
let contentChanges;
let composing = false;
let imageRange = null;
let mediaTools;
let tableLayout;
let editHistory;
let tableSelection;
let outlineController;
let countTimer = 0;
let codeLanguagePicker;
let slashMenu;
let linkPanel;
let exportPanel;
let savedNoticeTimer;

// Vditor consumes Escape in the editable body. Its esc callback runs only
// after its own handlers (suggestions, diagrams) have had a chance to close.
let windowEscape = null;
window.addEventListener("keydown", event => {
  windowEscape = event.isTrusted && event.key === "Escape" && !event.repeat &&
    !event.isComposing && !composing && event.keyCode !== 229 &&
    !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
    !document.querySelector("dialog[open]") ? event : null;
}, true);

function exitFullscreenForEscape(event) {
  if (!event || event !== windowEscape || event.defaultPrevented) return;
  windowEscape = null;
  post("exitFullscreen");
}
// Covers focus outside Vditor, after the focused control's keyboard handler.
window.addEventListener("keydown", exitFullscreenForEscape);

function hideSavedNotice() {
  clearTimeout(savedNoticeTimer);
  get("saved-notice").hidden = true;
}

function showSavedNotice() {
  showDocumentNotice("已保存");
}

function showDocumentNotice(message) {
  const notice = get("saved-notice");
  clearTimeout(savedNoticeTimer);
  notice.style.top = (editor.vditor.wysiwyg.element.parentElement.getBoundingClientRect().top + 8) + "px";
  notice.hidden = false;
  notice.innerHTML = inkIcon("tick");
  notice.append(message);
  savedNoticeTimer = setTimeout(hideSavedNotice, 1500);
}

// Syntax highlighting and caret movement can change Vditor's history HTML
// while the Markdown is identical. Checkpoint only pending text edits.
function checkpointPendingEdits(editor) {
  const state = editor.vditor, history = state.undo.wysiwyg;
  if (!history.undoStack.length || state.lute.VditorDOM2Md(history.lastText.replace("<wbr>", "")) !== editor.getValue()) {
    state.undo.addToUndoStack(state);
  }
}

function invalidateMarkdown(records) {
  if (cachedMarkdown === undefined) return;
  const body = editor.vditor.wysiwyg.element;
  for (const record of records) {
    // getValue serializes the body's children. Within a fenced block the
    // editable source owns the Markdown, independently of preview repainting.
    if (record.target === body && record.type === "attributes") continue;
    const element = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
    if (element?.closest('[data-type="code-block"] > .vditor-wysiwyg__preview')) continue;
    cachedMarkdown = undefined;
    break;
  }
}

function currentMarkdown() {
  // A toolbar command, undo, or IME may edit the DOM before the next input
  // callback. Drain pending records before serving any cached document.
  if (contentChanges) invalidateMarkdown(contentChanges.takeRecords());
  if (!contentChanges || cachedMarkdown === undefined) {
    cachedMarkdown = editor.getValue();
  }
  return cachedMarkdown;
}

function snapshot() {
  const rendered = currentMarkdown();
  return rendered === baseline ? original : rendered;
}

function setDocumentSelectionFeedback(surface, active) {
  if (surface.classList.contains("ink-document-selected") === active) return;
  surface.classList.toggle("ink-document-selected", active);
  post("documentSelection", {active});
}

function installDocumentCopy(body) {
  contentChanges = new MutationObserver(invalidateMarkdown);
  contentChanges.observe(body, {subtree: true, childList: true, characterData: true, attributes: true});
  const surface = body.parentElement;
  const mac = /Mac/.test(navigator.platform);
  let fullRange = null;
  let nativePress = null;
  let dismissImage = null;
  let claimedPress = null;

  function selectDocument() {
    if (document.activeElement !== body || composing) return false;
    const selection = getSelection();
    // Keep the actual DOM selection for copy, editing and accessibility. On
    // long Mac documents WebKit can leave unpainted tiles when it tints every
    // selected line and illustration while scrolling.
    nativePress = null;
    mediaTools?.clearImageSelection();
    setDocumentSelectionFeedback(surface, mac && body.scrollHeight > body.clientHeight);
    selection.selectAllChildren(body);
    fullRange = selection.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).cloneRange() : null;
    if (!fullRange) setDocumentSelectionFeedback(surface, false);
    return true;
  }

  function sameTextBoundary(node, offset, saved, savedOffset, start) {
    if (node === saved) return offset === savedOffset;
    // WebKit can split the first text at offset zero during a delayed edit,
    // leaving the saved Range on an empty sibling. Require the current edge
    // of the same parent so a partial selection still uses normal Copy.
    if (node.nodeType !== Node.TEXT_NODE || saved.nodeType !== Node.TEXT_NODE || saved.length ||
        savedOffset !== 0 || node.parentNode !== saved.parentNode || offset !== (start ? 0 : node.length)) return false;
    const side = start ? "previousSibling" : "nextSibling";
    for (let other = node[side]; other; other = other[side]) {
      if (other.nodeType !== Node.TEXT_NODE || other.length) return false;
    }
    return true;
  }

  function wholeDocumentSelected() {
    const selection = getSelection();
    if (!selection.rangeCount || selection.isCollapsed) return false;
    const range = selection.getRangeAt(0);
    if (range.startContainer === body && range.startOffset === 0 &&
        range.endContainer === body && range.endOffset === body.childNodes.length) return true;
    // WebKitGTK 2.38 normalizes selectAllChildren to the first and last
    // text nodes. Match the range it actually selected, including offsets.
    return fullRange && sameTextBoundary(range.startContainer, range.startOffset, fullRange.startContainer, fullRange.startOffset, true) &&
      sameTextBoundary(range.endContainer, range.endOffset, fullRange.endContainer, fullRange.endOffset, false);
  }

  document.addEventListener("selectionchange", () => {
    if (surface.classList.contains("ink-document-selected") && !wholeDocumentSelected()) {
      setDocumentSelectionFeedback(surface, false);
    }
  });
  if (mac) new ResizeObserver(() => {
    if (fullRange && wholeDocumentSelected()) {
      setDocumentSelectionFeedback(surface, body.scrollHeight > body.clientHeight);
    }
  }).observe(body);
  body.addEventListener("keydown", event => {
    const modifier = event.ctrlKey !== event.metaKey && (mac || event.ctrlKey);
    if (!event.defaultPrevented && !event.isComposing && modifier && !event.shiftKey && !event.altKey &&
        event.key.toLowerCase() === "a" && selectDocument()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  body.addEventListener("copy", event => {
    if (!event.clipboardData || !wholeDocumentSelected()) return;
    event.clipboardData.setData("text/plain", snapshot());
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  function whitespaceCaretAt(target, caret, x, y) {
    const headings = "h1,h2,h3,h4,h5,h6";
    if (target !== body && !target.matches(headings)) return null;
    let block = caret?.startContainer;
    if (block === body) block = body.childNodes[caret.startOffset] || body.lastChild;
    while (block && block.parentNode !== body) block = block.parentNode;
    const candidates = new Set([target, block, block?.previousElementSibling, block?.nextElementSibling]);
    let closest = null, distance = Infinity;
    for (const line of candidates) {
      if (!line?.matches?.(headings + ",p")) continue;
      const box = line.getBoundingClientRect();
      if (!box.height || x < box.left || x > box.right) continue;
      const next = line.nextElementSibling;
      // A gap after an illustration belongs to its paragraph, even when the
      // browser hit-tests the first table cell directly below it.
      const beforeTable = target === body && line.localName === "p" && next?.matches("table") &&
        y >= box.bottom && y < next.getBoundingClientRect().top;
      if (line.localName === "p" && !beforeTable) continue;
      const gap = Math.max(box.top - y, y - box.bottom, 0);
      if (gap >= distance || (y < box.top && y < (line.previousElementSibling?.getBoundingClientRect().bottom ?? box.top)) ||
          (y > box.bottom && y > (next?.getBoundingClientRect().top ?? box.bottom))) continue;
      const range = document.createRange();
      range.selectNodeContents(line);
      if (!beforeTable && x <= range.getBoundingClientRect().right) continue;
      range.collapse(false);
      closest = range;
      distance = gap;
    }
    return closest;
  }

  function canPlaceCaret(target) {
    return target && body.contains(target) && !target.closest("button,input,select,textarea,[role=button]");
  }

  function collapseAt(target, x, y) {
    fullRange = null;
    setDocumentSelectionFeedback(surface, false);
    const selection = getSelection();
    // Even if WebKit consumes the first click after a drag, the image is
    // already the target of Copy. It must never leave the entire file selected.
    if (target.matches("img") && !target.closest('[contenteditable=false],.vditor-wysiwyg__preview')) {
      mediaTools?.selectImage(target);
      body.focus({preventScroll:true});
      const after = document.createRange();
      after.setStartAfter(target);
      selection.collapse(after.startContainer, after.startOffset);
      return "image";
    }
    const caret = document.caretRangeFromPoint?.(x, y);
    // Between block margins WebKit can choose offset zero of the next table
    // header. Anchor the blank area to the closest heading's actual text end.
    const lineEnd = whitespaceCaretAt(target, caret, x, y);
    if (lineEnd) {
      selection.collapse(lineEnd.startContainer, lineEnd.startOffset);
      return "line-end";
    }
    if (caret && body.contains(caret.startContainer)) selection.collapse(caret.startContainer, caret.startOffset);
    else selection.removeAllRanges();
    return "caret";
  }

  // Outline links are outside the editable body. Release before WebKit's
  // focus/drag handling, including the native preflight and keyboard activation.
  function releaseForOutline(target) {
    const link = target?.closest?.("#document-outline [data-target-id]");
    if (!link || target.closest(".vditor-outline__action")) return false;
    if (!composing && wholeDocumentSelected()) {
      const heading = document.getElementById(link.dataset.targetId);
      if (!body.contains(heading)) return false;
      // On blur Vditor refocuses the first paragraph when both the selection
      // and its saved range are empty. Keep the destination as its fallback.
      const caret = document.createRange();
      caret.setStart(heading, 0);
      caret.collapse(true);
      editor.vditor.wysiwyg.range = caret;
      fullRange = null;
      setDocumentSelectionFeedback(surface, false);
      getSelection().removeAllRanges();
      // WebKit may deliver mouseup before mousedown during a large Copy.
      // Finish this navigation on the press even if no click follows.
      outlineController.navigate(link, heading);
    }
    return true;
  }

  if (mac) window.ink.prepareDocumentPress = (x, y, collapse) => {
    nativePress = null;
    claimedPress = null;
    dismissImage = null;
    if (!collapse) return;
    const target = document.elementFromPoint(x, y);
    if (composing || releaseForOutline(target) || !canPlaceCaret(target) || !wholeDocumentSelected()) return;
    nativePress = {target, x, y, mode:collapseAt(target, x, y)};
  };

  function releaseDocumentSelection(event) {
    const target = event.target;
    if (event.type === "pointerdown") { dismissImage = null; claimedPress = null; }
    if (event.type === "mousedown" && claimedPress && target === claimedPress) {
      claimedPress = null;
      event.preventDefault();
      return;
    }
    const prior = nativePress;
    nativePress = null;
    if (event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey ||
        releaseForOutline(target) || !canPlaceCaret(target)) return;
    const {clientX:x, clientY:y} = event;
    const prepared = prior && Math.abs(prior.x - x) < 2 && Math.abs(prior.y - y) < 2;
    if (!prepared && !wholeDocumentSelected()) return;
    const mode = prepared && prior.target === target ? prior.mode : collapseAt(target, x, y);
    if (mode === "caret") return; // Keep native text dragging and table gestures.
    if (event.type === "pointerdown") claimedPress = target;
    event.preventDefault();
    if (mode === "image") {
      dismissImage = target;
      event.stopImmediatePropagation();
    }
  }
  // Resize grips can consume the press at document capture. WebKit can also
  // send only the compatibility mouse event following native scrolling.
  for (const type of ["pointerdown", "mousedown"]) window.addEventListener(type, releaseDocumentSelection, true);
  window.addEventListener("pointerup", () => { claimedPress = null; }, true);
  window.addEventListener("click", event => {
    nativePress = null;
    releaseForOutline(event.target);
    if (dismissImage && dismissImage === event.target) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    dismissImage = null;
  }, true);
  return selectDocument;
}

function updateCount() {
  clearTimeout(countTimer);
  countTimer = setTimeout(() => {
    const value = editor.vditor.wysiwyg.element.innerText;
    get("count").textContent = Array.from(value.replace(/\s/g, "")).length.toLocaleString("zh-CN") + " 字符";
  }, 120);
}

function publish() {
  if (!window.ink?.ready || composing) return;
  const value = snapshot();
  if (value !== lastPublished) {
    lastPublished = value;
    post("edit", {value});
  }
  updateCount();
}

function codeHighlightOptions() {
  return {
    style: "github",
    renderMenu: renderCodeHeader
  };
}

function installCodeCopy(area) {
  const selector = "pre > .vditor-copy > .code-copy";
  let feedbackTimer;
  let lastButton;
  area.addEventListener("mousedown", event => {
    if (event.target.closest?.(selector)) event.preventDefault();
  }, true);
  for (const type of ["keydown", "keyup"]) {
    area.addEventListener(type, event => {
      if (event.target.matches?.(selector)) event.stopPropagation();
    }, true);
  }
  // Delegate because undo and edits can recreate the entire code block.
  area.addEventListener("click", async event => {
    const button = event.target.closest?.(selector);
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    // While typing, the highlighted preview can lag behind the editable source.
    const block = button.closest('[data-type="code-block"]');
    const code = block?.querySelector(":scope > .vditor-wysiwyg__pre > code") ?? button.parentElement.nextElementSibling;
    if (!event.isTrusted || code?.tagName !== "CODE") return;
    // The renderer adds a final line break before the closing Markdown fence.
    const content = code.getClientRects().length && code.querySelector("br, div, p") ? code.innerText : code.textContent;
    const text = content.replace(/\n$/, "");
    let copied = false;
    try {
      copied = window.inkLeafClipboard
        ? await window.inkLeafClipboard.writeText(text)
        : await window.webkit.messageHandlers.copyCode.postMessage(text);
    }
    catch { /* Show the same retry hint if the native clipboard is unavailable. */ }
    clearTimeout(feedbackTimer);
    lastButton?.setAttribute("aria-label", "复制");
    lastButton = button;
    button.setAttribute("aria-label", copied ? "已复制" : "复制失败，请重试");
    feedbackTimer = setTimeout(() => {
      button.setAttribute("aria-label", "复制");
      lastButton = null;
    }, 1500);
  }, true);
}

async function flush() {
  tableLayout?.flush();
  window.ink.tableFreeze?.save();
  await mediaTools?.flush();
  if (composing) {
    document.activeElement?.blur();
    await new Promise(resolve => setTimeout(resolve, 0));
    if (composing) throw new Error("请先完成输入法选词，再保存文档。");
  }
  publish();
  return snapshot();
}

function rememberSelection() {
  const selection = getSelection();
  imageRange = selection.rangeCount && root.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null;
}
function imagePathURL(path) {
  return path.split("/").map(part => encodeURIComponent(part).replace(/[()']/g, char =>
    "%" + char.charCodeAt(0).toString(16))).join("/");
}
function insertImage(path, alt) {
  const embedded = /^data:image\/(?:png|jpeg|gif|webp|bmp|avif);base64,[A-Za-z0-9+/]+=*$/i.test(path);
  const safePath = embedded ? path : imagePathURL(path);
  if (mediaTools?.replacedFile(safePath)) return;
  const label = alt.replace(/[\\[\]]/g, c => "\\" + c).replace(/[\r\n]/g, " ");
  editor.focus();
  if (imageRange && imageRange.startContainer.isConnected) {
    getSelection().removeAllRanges();
    getSelection().addRange(imageRange);
  }
  imageRange = null;
  checkpointPendingEdits(editor);
  editor.insertMD("![" + label + "](" + safePath + ")");
  clearTimeout(editor.vditor.wysiwyg.afterRenderTimeoutId);
  editor.vditor.undo.addToUndoStack(editor.vditor);
  publish();
}

const pictureButton = {
  name: "local-image", tip: "插入本地图片",
  click() { rememberSelection(); post("image"); }
};
// The toolbar sits directly below the macOS title bar. Open tips into the document.
const toolbar = [
  {name: "outline", tip: "显示或收起文档大纲", tipPosition: "se"}, "|", "bold", "italic", "strike", "|",
  "list", {name: "ordered-list", hotkey: ""}, "check", "quote", "|",
  "link", pictureButton, {name: "table", hotkey: ""}, "code", {name:"diagram", tip:"插入流程图"}, "inline-code", "line", "undo", {name: "redo", hotkey: "⇧⌘Z", tipPosition: "sw"},
  {name:"ink-export", tip:"导出文档", tipPosition:"sw", click: () => exportPanel?.open()}
].map(item => {
  if (item === "|") return item;
  const button = typeof item === "string" ? {name: item} : item;
  return {tipPosition: "s", ...button, icon: inkIcon(button.name === "outline" ? "sidebar" : button.name)};
});
const editor = new Vditor("editor", {
  cdn, mode: "wysiwyg", lang: "zh_CN", icon: "ant", theme: "classic",
  outline: {enable: false, position: "left"},
  height: "100%", cache: {enable: false}, undoDelay: 180,
  placeholder: "开始写作，或按 ⌘O 打开 Markdown 文件…",
  toolbar,
  customWysiwygToolbar(type, panel) {
    panel.dataset.context = type;
    if (type === "code-block") panel.querySelector("input")?.setAttribute("disabled", "");
    for (const command of panel.querySelectorAll('button:is([data-type="up"],[data-type="down"],[data-type="remove"])')) {
      command.remove();
    }
    tableSelection?.controls();
  },
  toolbarConfig: {pin: false}, link: {isOpen: false, click: anchor => linkPanel?.edit(anchor)},
  preview: {maxWidth: 760, markdown, render: {media: {enable: false}},
    hljs: codeHighlightOptions(),
    theme: {current: "light", path: cdn + "/dist/css/content-theme"}},
  input: publish, esc: () => exitFullscreenForEscape(windowEscape),
  after() {
    editor.vditor.lute.SetHeadingID(true);
    editor.vditor.wysiwyg.element.setAttribute("aria-label", "Markdown 正文");
    exportPanel = installExportPanel(editor);
    linkPanel = installLinkPanel(editor, publish);
    codeLanguagePicker = installCodeLanguages(editor, publish);
    installCodeHighlighting(editor);
    installDiagramLayout(editor);
    installCodeFormatting(editor, publish);
    window.ink.selectCodeContents = installCodeSelection(editor, publish);
    installParagraphStyles(editor, publish);
    installTextColor(editor, publish);
    const outlineItem = editor.vditor.toolbar.elements.outline;
    editor.vditor.toolbar.element.prepend(outlineItem);
    outlineItem.classList.add("outline-control");
    if (window.inkNativeTabHeader !== true) {
      const brand = document.createElement("span");
      brand.className = "outline-brand";
      brand.innerHTML = '<img src="inkui://bundle/Web/icons/lightpage.png" alt="">轻页';
      outlineItem.append(brand);
    }
    outlineController = installDocumentOutline(editor);
    window.ink.toggleOutline = outlineController.toggle;
    tableSelection = installTableSelection(editor, publish);
    installTableFormatting(editor, publish, tableSelection);
    mediaTools = installMediaTools(editor, publish, () => post("image"));
    tableLayout = installTableLayout(editor, publish);
    window.ink.tableFreeze = installTableFreeze(editor, post);
    window.ink.selectDocumentContents = installDocumentCopy(editor.vditor.wysiwyg.element);
    installTableNavigation(editor);
    editHistory = installEditHistory(editor);
    slashMenu = installSlashMenu(editor, publish);
    window.ink.readingPosition = installReadingPosition(editor);
    window.ink.folds = installReadingTools(editor);
    window.ink.find = installDocumentFind(editor, publish);
    window.ink.workspace = installWorkspace();
    window.ink.settings = installSettings(post, outlineController.toggle, () => window.ink.find.open(false));
    post("boot");
    post("settingsGet");
  }
});

window.ink = {
  tabTip: installTabTip(),
  ready: false, snapshot, flush, exportHTML: createExportHTML, insertImage, showSavedNotice,
  hasFile: false, exportDocument: createDocumentExport,
  openExport: format => exportPanel?.open(format),
  imageDocumentReady: (id, ready) => mediaTools?.imageDocumentReady(id, ready),
  imageStored: (id, path, error) => mediaTools?.imageStored(id, path, error),
  setDocumentInfo(name, saved, zoomPercent, hasFile) {
    this.hasFile = hasFile === undefined ? saved === true || (saved === false && this.hasFile) : hasFile;
    get("document-name").textContent = name;
    get("document-name").title = name;
    get("document-state").dataset.state = saved === true ? "saved" : "pending";
    get("status").textContent = saved === null ? "新文档" : saved ? "已保存" : "未保存";
    const zoom = get("view-zoom");
    zoom.querySelector('[data-zoom="zoomReset"]').textContent = zoomPercent + "%";
    zoom.querySelector('[data-zoom="zoomOut"]').disabled = zoomPercent <= 50;
    zoom.querySelector('[data-zoom="zoomIn"]').disabled = zoomPercent >= 200;
  },
  reloadFromDisk(value, expected, session = 0) {
    // A native read or a discard prompt may finish after another keystroke.
    if (!this.ready || composing || snapshot() !== expected) return false;
    this.workspace.changed(null);
    if (value !== expected) {
      this.load(value, this.readingPosition.capture(), session, this.tableFreeze.snapshot());
    }
    const refreshed = mediaTools.refreshImages();
    showDocumentNotice(value !== expected ? "已重新加载" : refreshed ? "已刷新" : "文件已是最新");
    return true;
  },
  load(value, position = null, session = 0, freezes = "") {
    this.tabTip();
    this.session = session;
    this.workspace.reset();
    this.ready = false;
    this.find.reset();
    this.folds.reset();
    hideSavedNotice();
    codeLanguagePicker.close();
    slashMenu.close();
    linkPanel.close();
    exportPanel.close();
    mediaTools.reset();
    editHistory.reset();
    tableLayout.reset();
    tableSelection.reset();
    original = lastPublished = value;
    const {wysiwyg, toolbar} = editor.vditor;
    // setValue replaces the page but retains the previous selection toolbar
    // and its popover. The new document starts with a fresh editing context.
    clearTimeout(wysiwyg.hlToolbarTimeoutId);
    setDocumentSelectionFeedback(wysiwyg.element.parentElement, false);
    wysiwyg.range = null;
    wysiwyg.popover.style.display = "none";
    wysiwyg.popover.replaceChildren();
    delete wysiwyg.popover.dataset.context;
    editor.setValue(value, true);
    toolbar.element.querySelectorAll('.vditor-menu--current:not([data-type="outline"])')
      .forEach(button => button.classList.remove("vditor-menu--current"));
    editor.enable(); // Vditor derives Undo/Redo availability from the new stack.
    baseline = currentMarkdown();
    this.tableFreeze.load(freezes);
    this.ready = true;
    outlineController.refresh();
    if (!value) editor.focus();
    this.readingPosition.load(position, session);
    updateCount();
  },
  history(action) {
    tableSelection.reset();
    editor.vditor.undo[action](editor.vditor);
    publish();
  }
};

get("document-state").querySelector(".status-symbol").innerHTML = inkIcon("tick");
get("document-location").insertAdjacentHTML("afterbegin", inkIcon("outline"));
get("view-zoom").querySelector('[data-zoom="zoomIn"]').innerHTML = contextIcon("append");
get("view-zoom").querySelector('[data-zoom="zoomOut"]').innerHTML = inkIcon("minus");
get("view-zoom").addEventListener("mousedown", event => event.preventDefault());
get("view-zoom").addEventListener("click", event => {
  const control = event.target.closest("button[data-zoom]");
  if (event.isTrusted && control) post(control.dataset.zoom);
});
installCodeCopy(root);
document.addEventListener("keydown", event => {
  const key = event.key.toLowerCase();
  if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && (key === "s" || key === "r")) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.isTrusted && !event.repeat) post(key === "s" ? "save" : "reload");
  }
}, true);
root.addEventListener("input", () => queueMicrotask(publish));
// Vditor also registers its own shortcuts for its alternate editor panes.
root.addEventListener("keydown", event => {
  if (event.metaKey && event.altKey && !event.shiftKey && /^Digit[7-9]$/.test(event.code)) {
    event.preventDefault();
    event.stopPropagation();
  }
}, true);
document.addEventListener("compositionstart", event => {
  if (editor.vditor.wysiwyg.element.contains(event.target)) composing = true;
}, true);
document.addEventListener("compositionend", () => {
  if (composing) { composing = false; setTimeout(publish, 0); }
}, true);

function documentAnchor(body, id) {
  if (!id) return null;
  const direct = body.querySelector("#" + CSS.escape(id));
  if (direct) return direct;

  const headings = [...body.querySelectorAll(":is(h1,h2,h3,h4,h5,h6)[data-block]")];
  const explicit = heading => heading.dataset.id?.replace(/^#/, "");
  const named = headings.find(heading => explicit(heading) === id);
  if (named) return named;
  // The outline adds "_<block index>" to Lute's ID. The preceding slug still
  // distinguishes repeated headings ("标题", "标题-", "标题--").
  const slug = heading => explicit(heading)?.replace(/_/g, "-") ??
    heading.id.replace(/^wysiwyg-/, "").replace(/_\d+$/, "");
  const normalized = id.replace(/\s/g, "-");
  const exact = headings.find(heading => slug(heading) === normalized);
  if (exact) return exact;
  const matches = headings.filter(heading => !explicit(heading) && slug(heading).toLowerCase() === normalized.toLowerCase());
  return matches.length === 1 ? matches[0] : null;
}

// WebKit on macOS may turn Control-click into a context menu. Handle both
// delivery paths, but never follow the same physical press twice.
let followedContextLink = null;
document.addEventListener("pointerdown", () => { followedContextLink = null; }, true);
function activateDocumentLink(event) {
  const body = editor.vditor.wysiwyg.element;
  if (!body.contains(event.target)) return;
  const anchor = event.target.closest?.("a[href]");
  const followLink = event.ctrlKey || (event.metaKey && /Mac/.test(navigator.platform));
  if (event.type === "contextmenu" && (!event.ctrlKey || !anchor)) return;
  if (!anchor) {
    const ref = event.target.closest?.('sup[data-type="footnotes-ref"]');
    if (ref && followLink) {
      const label = CSS.escape(ref.dataset.footnotesLabel);
      const definition = body.querySelector('li[data-type="footnotes-li"][data-marker="' + label + '"]');
      if (definition) {
        event.preventDefault();
        event.stopPropagation();
        window.ink.folds.reveal(definition);
        definition.scrollIntoView({block: "center"});
      }
    }
    return;
  }
  event.preventDefault();
  if (!followLink) return;
  event.stopImmediatePropagation();
  if (event.type === "click" && followedContextLink === anchor) {
    followedContextLink = null;
    return;
  }
  if (event.type === "contextmenu") followedContextLink = anchor;
  const href = anchor.getAttribute("href");
  if (!href.trim()) return;
  if (href.startsWith("#")) {
    let id = href.slice(1);
    try { id = decodeURIComponent(id); } catch {}
    const target = documentAnchor(body, id);
    if (target) {
      window.ink.folds.reveal(target);
      target.scrollIntoView({block: "start"});
    }
  } else if (event.isTrusted) {
    try { post("link", {url: new URL(href, document.URL).href}); } catch {}
  }
}
document.addEventListener("click", activateDocumentLink, true);
if (/Mac/.test(navigator.platform)) document.addEventListener("contextmenu", activateDocumentLink, true);
