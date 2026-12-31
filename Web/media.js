"use strict";

// WebView2 and WebKitGTK load the editor at the root of a virtual host.
// Preserve leading parent steps before the URL parser discards them there.
// The native image handler starts at the actual Markdown file's directory.
function parentImagePath(source) {
  if (!source || /^(?:[a-z][a-z\d+.-]*:|[\\/])/i.test(source)) return null;
  const path = source.split(/[?#]/, 1)[0];
  if (!path.includes("..") && !/%2e/i.test(path)) return null;
  const parts = [];
  let up = 0;
  for (const raw of path.split("/")) {
    let part;
    try { part = decodeURIComponent(raw); } catch { return null; }
    if (!part || part === ".") continue;
    if (/[\\/\0]/.test(part)) return null;
    if (part === "..") {
      if (parts.length) parts.pop();
      else up++;
    } else parts.push(encodeURIComponent(part));
  }
  if (!up || !parts.length) return null;
  return "./.inkleaf-relative/" + up + "/" + parts.join("/") + source.slice(path.length).replace(/[, \t\r\n]/g, encodeURIComponent);
}

// WebKit can reuse decoded pixels even when a new <img> is created with
// the same URL. Change only the display candidate on an explicit reload.
let localImageRevision = 0;
const displaySources = 'img[srcset^="./.inkleaf-relative/"],img[srcset*="inkleaf-refresh="]';
function displayLocalImage(img) {
  const src = img.getAttribute("src")?.trim();
  let candidate = parentImagePath(src);
  if (localImageRevision && src && !/^(?:[a-z][a-z\d+.-]*:|[\\/]{2}|#)/i.test(src)) {
    const path = candidate || src;
    const hash = path.indexOf("#");
    const base = hash < 0 ? path : path.slice(0, hash);
    const suffix = hash < 0 ? "" : path.slice(hash);
    candidate = (base + (base.includes("?") ? "&" : "?") + "inkleaf-refresh=" + localImageRevision + suffix)
      .replace(/[, \t\r\n]/g, encodeURIComponent);
  }
  if (candidate) img.setAttribute("srcset", candidate + " 1x");
  else if (img.matches(displaySources)) img.removeAttribute("srcset");
  return !!candidate;
}

// Show sized images and explicit table-cell line breaks as editable elements.
function installInlineHtmlRendering(lute) {
  const permitted = new Set(["src", "alt", "title", "width"]);
  function isEmbeddedSVG(img) { return /^data:image\/svg\+xml;base64,/i.test(img.getAttribute("src") || ""); }
  function visualize(html) {
    if (!html.includes("html-inline") && !html.includes("html-block") &&
        !(html.includes("<img") && (localImageRevision || html.includes("..") || /%2e/i.test(html)))) return html;
    const fragment = document.createElement("template");
    fragment.innerHTML = html;
    let changed = false;
    for (const node of fragment.content.querySelectorAll('code[data-type="html-inline"], div[data-type="html-block"]')) {
      const block = node.tagName === "DIV";
      const source = (block ? node.querySelector("pre > code") : node)?.textContent.replace(/^\u200b/, "").trim();
      if (!block && /^<br\s*\/?\s*>$/i.test(source) && node.closest("th,td")) {
        node.replaceWith(document.createElement("br"));
        changed = true;
        continue;
      }
      if (!source || !/^<img\s/i.test(source)) continue;
      const parsed = document.createElement("template");
      parsed.innerHTML = source;
      const img = parsed.content.firstChild;
      if (parsed.content.childNodes.length !== 1 || img?.nodeName !== "IMG" ||
          !img.getAttribute("src") || (!/^\d+$/.test(img.getAttribute("width") || "") && !isEmbeddedSVG(img)) ||
          img.getAttributeNames().some(name => !permitted.has(name))) continue;
      if (block) {
        const p = document.createElement("p");
        p.dataset.block = "0";
        p.append(img);
        node.replaceWith(p);
      } else { node.replaceWith(img); }
      changed = true;
    }
    for (const img of fragment.content.querySelectorAll("img[src]")) {
      if (displayLocalImage(img)) changed = true;
    }
    return changed ? fragment.innerHTML : html;
  }
  function serialize(html) {
    if (!html.includes("<img") || (!html.includes("width=") && !html.includes("data:image/svg+xml") &&
        !html.includes("srcset="))) return html;
    const fragment = document.createElement("template");
    fragment.innerHTML = html;
    let changed = false;
    for (const img of fragment.content.querySelectorAll(displaySources)) {
      img.removeAttribute("srcset");
      changed = true;
    }
    for (const img of fragment.content.querySelectorAll("img[width],img[src^='data:image/svg+xml']")) {
      if (img.closest(".vditor-wysiwyg__block") || (!/^\d+$/.test(img.getAttribute("width")) && !isEmbeddedSVG(img))) continue;
      const clean = document.createElement("img");
      for (const attr of permitted) if (img.hasAttribute(attr)) clean.setAttribute(attr, img.getAttribute(attr));
      const code = document.createElement("code");
      code.dataset.type = "html-inline";
      code.textContent = clean.outerHTML;
      img.replaceWith(code);
      changed = true;
    }
    return changed ? fragment.innerHTML : html;
  }
  const parse = lute.Md2VditorDOM.bind(lute);
  const toMarkdown = lute.VditorDOM2Md.bind(lute);
  const normalize = lute.SpinVditorDOM.bind(lute);
  lute.Md2VditorDOM = value => visualize(parse(value));
  lute.VditorDOM2Md = html => toMarkdown(serialize(html));
  lute.SpinVditorDOM = html => visualize(normalize(serialize(html)));
}

function tableCell() {
  const node = getSelection().anchorNode;
  return (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest("td,th");
}

function handleTableBackspace(event) {
  if (event.key !== "Backspace" || event.isComposing || composing || event.defaultPrevented ||
      event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
  const cell = tableCell();
  if (!cell || !event.currentTarget.contains(cell) || !cell.closest("table")?.hasAttribute("data-block")) return;
  const range = getSelection().getRangeAt(0);
  if (range.startOffset !== 0 || !cell.contains(range.commonAncestorContainer)) return;

  // Vditor navigates to the previous cell at offset zero of *any* text node.
  // Let WebKit delete within the cell so selections, line breaks and undo work normally.
  event.stopPropagation();
  if (!range.collapsed) return;
  const before = range.cloneRange();
  before.setStart(cell, 0);
  if (!before.toString().replace(/\u200b/g, "") && !before.cloneContents().querySelector("br,img,[contenteditable=false]")) {
    event.preventDefault();
  }
}

// Encode the intrinsic pixels only for Copy, never on click, scroll or zoom.
async function imageClipboardPNG(image) {
  const width = image.naturalWidth, height = image.naturalHeight;
  if (!width || !height) throw new Error("Image not loaded");
  // A 32-megapixel RGBA canvas alone takes 128 MiB, before encoding and IPC.
  if (width * height > 32 * 1024 * 1024) throw new RangeError("Image too large");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const encode = source => new Promise((resolve, reject) => {
    canvas.getContext("2d").drawImage(source, 0, 0, width, height);
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("PNG encoding failed")), "image/png");
  });
  try {
    return await encode(image);
  } catch (error) {
    // Some WebKit versions give the document's custom scheme an opaque
    // origin. Read local images through the existing scoped export path.
    if (error.name !== "SecurityError") throw error;
    canvas.width = width;
    const copy = new Image();
    const src = image.getAttribute("src");
    if (/^https?:/i.test(image.src) && new URL(image.src).origin !== location.origin) {
      copy.crossOrigin = "anonymous";
      copy.src = image.src;
    } else {
      copy.src = await readLocalExportImage(src);
    }
    await copy.decode();
    return await encode(copy);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function installMediaTools(editor, publish, pickImage) {
  const viewer = installMediaViewer(editor, showImage);
  const internal = editor.vditor;
  const body = internal.wysiwyg.element;
  body.addEventListener("keydown", handleTableBackspace, true);
  installInlineHtmlRendering(internal.lute);
  const el = id => document.getElementById(id);
  const tableDialog = el("table-picker"), imageDialog = el("image-settings");
  // Reflect just this dialog's open state. A body-wide :has() would recheck
  // the entire document when floating controls move during scrolling.
  new MutationObserver(() => document.body.classList.toggle("table-picker-open", tableDialog.open))
    .observe(tableDialog, {attributes:true, attributeFilter:["open"]});
  const grid = el("table-grid"), rows = el("table-rows"), cols = el("table-cols");
  const width = el("image-width"), url = el("image-url"), alt = el("image-alt"), title = el("image-title");
  let tableRange, activeImage, epoch = 0;
  let pending = Promise.resolve();
  let embeddedSource = "";

  function selectionRange() {
    const sel = getSelection();
    const range = sel.rangeCount ? sel.getRangeAt(0) : null;
    if (range && body.contains(range.commonAncestorContainer)) return range.cloneRange();
    const stored = internal.wysiwyg.range;
    if (stored && body.contains(stored.commonAncestorContainer)) return stored.cloneRange();
    const end = document.createRange();
    end.selectNodeContents(body);
    end.collapse(false);
    return end;
  }

  function restore(range) {
    if (!range || !body.contains(range.commonAncestorContainer)) return false;
    body.focus({preventScroll: true});
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    return true;
  }
  function checkpoint() { internal.undo.addToUndoStack(internal); }

  function highlightGrid(r, c) {
    el("table-size").textContent = r > 0 && c > 0 ? r + " 行 × " + c + " 列" : "";
    for (const cell of grid.children) {
      cell.classList.toggle("chosen", Number(cell.dataset.rows) <= r && Number(cell.dataset.cols) <= c);
    }
  }
  function insertTable(r, c) {
    if (!Number.isSafeInteger(r) || !Number.isSafeInteger(c) || r < 1 || c < 1 || r * c > 10000) {
      rows.setCustomValidity("请选择总数不超过 10000 的单元格。");
      rows.reportValidity();
      return;
    }
    tableDialog.close();
    if (!restore(tableRange)) return;
    const previous = new Set(body.querySelectorAll("table"));
    const line = cells => "| " + cells.join(" | ") + " |";
    const header = line(Array.from({length:c}, (_, i) => "列 " + (i + 1)));
    const divider = line(Array(c).fill("---")), blank = line(Array(c).fill(""));
    checkpoint();
    editor.insertMD([header, divider, ...Array(r - 1).fill(blank)].join("\n"));
    const table = [...body.querySelectorAll("table")].find(item => !previous.has(item));
    if (table?.rows[0]?.cells[0]) {
      const range = document.createRange();
      range.selectNodeContents(table.rows[0].cells[0]);
      restore(range);
      table.rows[0].cells[0].dispatchEvent(new MouseEvent("click", {bubbles:true}));
    }
    checkpoint();
    publish();
  }
  for (let r = 1; r <= 6; r++) {
    for (let c = 1; c <= 8; c++) {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.dataset.rows = r;
      cell.dataset.cols = c;
      cell.setAttribute("aria-label", r + " 行 × " + c + " 列");
      cell.tabIndex = -1;
      grid.append(cell);
    }
  }
  function syncGrid() {
    rows.setCustomValidity("");
    const r = rows.valueAsNumber, c = cols.valueAsNumber;
    highlightGrid(r, c);
    const tabStop = grid.querySelector('[data-rows="' + r + '"][data-cols="' + c + '"]') || grid.firstElementChild;
    for (const cell of grid.children) cell.tabIndex = cell === tabStop ? 0 : -1;
  }
  rows.oninput = cols.oninput = syncGrid;
  grid.onpointerover = e => {
    const cell = e.target.closest("button");
    if (cell) highlightGrid(Number(cell.dataset.rows), Number(cell.dataset.cols));
  };
  grid.onpointerleave = () => highlightGrid(rows.valueAsNumber, cols.valueAsNumber);
  grid.onkeydown = e => {
    const cell = e.target.closest("button");
    const step = {ArrowUp:[-1,0], ArrowDown:[1,0], ArrowLeft:[0,-1], ArrowRight:[0,1]}[e.key];
    if (!cell || !step) return;
    e.preventDefault();
    rows.value = Math.max(1, Math.min(6, Number(cell.dataset.rows) + step[0]));
    cols.value = Math.max(1, Math.min(8, Number(cell.dataset.cols) + step[1]));
    syncGrid();
    grid.querySelector('[tabindex="0"]').focus({preventScroll:true});
  };
  grid.onclick = e => {
    const cell = e.target.closest("button");
    if (cell) insertTable(Number(cell.dataset.rows), Number(cell.dataset.cols));
  };
  tableDialog.querySelector("form").onsubmit = e => { e.preventDefault(); insertTable(rows.valueAsNumber, cols.valueAsNumber); };
  const tableButton = document.querySelector('.vditor-toolbar button[data-type="table"]');
  tableButton.setAttribute("aria-haspopup", "dialog");
  tableButton.setAttribute("aria-controls", tableDialog.id);
  function positionTablePicker() {
    if (!tableDialog.open) return;
    const rect = tableButton.getBoundingClientRect();
    tableDialog.style.left = Math.max(6, Math.min(rect.left, innerWidth - tableDialog.offsetWidth - 6)) + "px";
    tableDialog.style.top = Math.max(6, Math.min(rect.bottom + 6, innerHeight - tableDialog.offsetHeight - 6)) + "px";
  }
  function cancelTablePicker() { tableDialog.close(); restore(tableRange); }
  tableDialog.addEventListener("cancel", e => { e.preventDefault(); cancelTablePicker(); });
  tableDialog.addEventListener("pointerdown", e => {
    if (e.target !== tableDialog) return;
    const rect = tableDialog.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) cancelTablePicker();
  });
  window.addEventListener("resize", positionTablePicker);
  tableButton.addEventListener("mousedown", e => e.preventDefault());
  tableButton.addEventListener("click", e => {
    if (composing || tableButton.classList.contains("vditor-menu--disabled")) return;
    const range = selectionRange();
    if (range.toString().trim()) return; // Keep Vditor's selected CSV/TSV-to-table command.
    e.stopImmediatePropagation();
    e.preventDefault();
    tableRange = range;
    rows.value = cols.value = 3;
    syncGrid();
    tableDialog.showModal();
    positionTablePicker();
    grid.querySelector('[tabindex="0"]').focus({preventScroll:true});
  }, true);

  function preview() {
    const image = el("image-preview");
    const value = url.value.trim() || embeddedSource;
    if (value) image.setAttribute("src", value);
    else image.removeAttribute("src");
    displayLocalImage(image);
    if (width.valueAsNumber > 0) image.width = width.valueAsNumber;
    else image.removeAttribute("width");
  }
  function editableImage(target) {
    const image = target.closest?.("img");
    return image && body.contains(image) && !image.closest(".vditor-wysiwyg__preview, [data-type=html-block]") ? image : null;
  }
  function showImage(image) {
    clearImageSelection();
    activeImage = image;
    alt.value = image.getAttribute("alt") || "";
    title.value = image.getAttribute("title") || "";
    width.value = image.getAttribute("width") || "";
    const source = image.getAttribute("src") || "";
    embeddedSource = source.startsWith("data:image/") ? source : "";
    url.value = embeddedSource ? "" : source;
    url.required = !embeddedSource;
    url.placeholder = embeddedSource ? "已嵌入文档，可输入新地址替换" : "";
    url.setCustomValidity("");
    preview();
    imageDialog.showModal();
    handle.hidden = true;
  }
  // Remember the target independently of the editable selection. Selecting
  // the node itself would tint the photo and let typing replace it.
  let selectedImage = null, copySerial = 0;
  function selectImage(image) {
    selectedImage = editableImage(image);
  }
  function clearImageSelection() { selectedImage = null; }
  async function copyImage(image) {
    const serial = ++copySerial, session = epoch;
    try {
      const png = await imageClipboardPNG(image);
      if (session !== epoch || serial !== copySerial) return;
      const mac = window.webkit?.messageHandlers?.copyImage;
      if (mac || window.inkLeafClipboard?.writeImage) {
        const data = await readImage(png);
        if (session !== epoch || serial !== copySerial) return;
        const ok = mac ? await mac.postMessage(data) : await window.inkLeafClipboard.writeImage(data);
        if (!ok) throw new Error("Clipboard write failed");
      } else {
        await navigator.clipboard.write([new ClipboardItem({"image/png": png})]);
      }
      if (session === epoch && serial === copySerial) showDocumentNotice("图片已复制");
    } catch (error) {
      if (session === epoch && serial === copySerial) {
        editor.tip(error instanceof RangeError ? "图片过大，请降低原图分辨率后再复制。" : "无法复制图片，请检查图片是否已加载或允许访问。");
      }
    }
  }
  function copySelection(event) {
    if (!event.isTrusted || event.defaultPrevented || event.isComposing || composing ||
        !selectedImage || !body.contains(selectedImage) || !getSelection().isCollapsed ||
        document.querySelector("dialog[open]") || document.activeElement !== body) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) copyImage(selectedImage);
  }
  // A subsequent ordinary Copy or Cut must win over a PNG still being encoded.
  window.addEventListener("copy", event => {
    if (event.isTrusted) copySerial++;
    copySelection(event);
  }, true);
  window.addEventListener("cut", event => { if (event.isTrusted) copySerial++; }, true);
  window.addEventListener("keydown", e => {
    if (!selectedImage) return;
    if (e.key.toLowerCase() === "c" && e.ctrlKey !== e.metaKey && !e.shiftKey && !e.altKey) copySelection(e);
    else if (!["Control","Meta","Shift","Alt"].includes(e.key)) clearImageSelection();
  }, true);
  for (const type of ["pointerdown", "mousedown"]) {
    window.addEventListener(type, e => {
      if (selectedImage && e.target !== selectedImage) clearImageSelection();
    }, true);
  }
  document.addEventListener("selectionchange", () => {
    if (selectedImage && !getSelection().isCollapsed) clearImageSelection();
  });
  body.addEventListener("blur", clearImageSelection);
  body.addEventListener("beforeinput", clearImageSelection);
  function enlarge(image) {
    clearImageSelection();
    handle.hidden = true;
    hovered = null;
    viewer.open(image);
  }
  body.addEventListener("click", e => {
    const image = editableImage(e.target);
    if (!image || e.button !== 0 || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.detail === 2) { enlarge(image); return; }
    body.focus({preventScroll:true});
    const caret = document.createRange();
    caret.setStartAfter(image);
    getSelection().collapse(caret.startContainer, caret.startOffset);
    selectImage(image);
  }, true);
  body.addEventListener("dblclick", e => {
    const image = editableImage(e.target);
    if (!image || e.button !== 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!imageDialog.open && !e.ctrlKey && !e.metaKey) enlarge(image);
  }, true);
  url.oninput = () => { url.setCustomValidity(""); preview(); };
  width.oninput = preview;
  el("replace-image").onclick = pickImage;
  imageDialog.querySelector("form").onsubmit = event => {
    event.preventDefault();
    const src = url.value.trim() || embeddedSource;
    let location;
    try { location = new URL(src, document.baseURI); } catch {}
    if (!location || !["inkdoc:", "http:", "https:", "file:"].includes(location.protocol) &&
        !/^data:image\/[\w.+-]+;base64,/i.test(src)) {
      url.setCustomValidity("请输入图片路径或图片网址。"); url.reportValidity(); return;
    }
    const image = activeImage;
    imageDialog.close();
    if (!image || !body.contains(image)) return;
    const range = document.createRange();
    range.selectNode(image);
    restore(range);
    checkpoint();
    image.setAttribute("src", src);
    displayLocalImage(image);
    image.setAttribute("alt", alt.value);
    if (title.value) image.setAttribute("title", title.value); else image.removeAttribute("title");
    if (width.value) image.setAttribute("width", String(width.valueAsNumber)); else image.removeAttribute("width");
    range.collapse(false);
    restore(range);
    checkpoint();
    publish();
  };
  tableDialog.querySelector("[data-cancel]").onclick = cancelTablePicker;
  imageDialog.querySelector("[data-cancel]").onclick = () => imageDialog.close();

  const handle = el("image-resize");
  handle.innerHTML = inkIcon("image-resize");
  let hovered = null, drag = null, moved = false;
  function positionHandle() {
    if (!hovered?.isConnected || imageDialog.open) { handle.hidden = true; return; }
    const box = hovered.getBoundingClientRect(), viewport = body.parentElement.getBoundingClientRect();
    handle.hidden = !drag && (box.right < viewport.left || box.right > viewport.right + 1 ||
      box.bottom < viewport.top || box.top > viewport.bottom || !box.width);
    handle.style.left = Math.max(viewport.left, Math.min(viewport.right, box.right) - 17) + "px";
    handle.style.top = Math.max(viewport.top, Math.min(viewport.bottom, box.bottom) - 17) + "px";
  }
  document.addEventListener("pointerover", e => {
    if (drag || e.target === handle) return;
    hovered = editableImage(e.target);
    body.classList.remove("image-edge-hover");
    positionHandle();
  });
  document.addEventListener("scroll", positionHandle, true);
  window.addEventListener("resize", positionHandle);
  body.addEventListener("load", e => { if (e.target === hovered) positionHandle(); }, true);
  function startResize(e, image) {
    if (e.button !== 0 || !image || drag) return;
    e.preventDefault();
    hovered = image;
    const box = image.getBoundingClientRect();
    drag = {image, x: e.clientX, width: box.width, style: image.style.width};
    moved = false;
    checkpoint();
    positionHandle();
    handle.setPointerCapture(e.pointerId);
  }
  handle.onpointerdown = e => startResize(e, hovered);
  function imageAtEdge(e) {
    const image = editableImage(e.target);
    if (!image) return null;
    const rect = image.getBoundingClientRect();
    return e.clientX >= rect.right - Math.min(8, rect.width / 4) && e.clientX <= rect.right ? image : null;
  }
  body.addEventListener("pointermove", e => {
    if (!drag) body.classList.toggle("image-edge-hover", !!imageAtEdge(e));
  });
  body.addEventListener("pointerdown", e => {
    startResize(e, imageAtEdge(e));
  }, true);
  handle.onpointermove = e => {
    if (!drag || Math.abs(e.clientX - drag.x) < 2 && !moved) return;
    moved = true;
    const width = Math.max(1, Math.round(drag.width + e.clientX - drag.x));
    drag.image.style.width = width + "px";
    handle.dataset.size = Math.round(drag.image.getBoundingClientRect().width) + " px";
    positionHandle();
  };
  function finishResize(commit) {
    if (!drag) return;
    const {image, style} = drag;
    const pixels = Math.max(1, Math.round(image.getBoundingClientRect().width));
    image.style.width = style;
    delete handle.dataset.size;
    drag = null;
    if (commit && moved && body.contains(image)) {
      image.setAttribute("width", pixels);
      checkpoint();
      publish();
    }
    positionHandle();
  }
  handle.onpointerup = () => finishResize(true);
  handle.onlostpointercapture = handle.onpointercancel = () => finishResize(false);
  handle.onclick = e => { if (hovered && (!moved || !e.detail)) enlarge(hovered); };

  const imageRequests = new Map();
  let requestID = 0;
  let preparingDocument = null;
  function requestImageAction(type, message) {
    const id = String(++requestID);
    return new Promise((resolve, reject) => {
      imageRequests.set(id, {resolve, reject});
      try { post(type, {id, ...message}); }
      catch (error) { imageRequests.delete(id); reject(error); }
    });
  }
  function finishRequest(id, value, error) {
    const waiter = imageRequests.get(id);
    if (!waiter) return;
    imageRequests.delete(id);
    if (error) waiter.reject(new Error(error)); else waiter.resolve(value);
  }
  function readImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(file);
    });
  }
  function imageError(error) {
    const label = document.createElement("span");
    label.textContent = error.message || "未能保存图片，请检查文档目录是否可写。";
    editor.tip(label.outerHTML);
  }
  function handleFiles(event) {
    if (composing) return;
    const transfer = event.clipboardData || event.dataTransfer;
    const types = {png:"png", jpg:"jpeg", jpeg:"jpeg", gif:"gif", webp:"webp", bmp:"bmp", avif:"avif", svg:"svg+xml"};
    const files = Array.from(transfer?.files || []).filter(file => file.type.startsWith("image/") ||
      (!file.type && Object.hasOwn(types, file.name.split(".").pop().toLowerCase())));
    if (!files.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    let range = selectionRange();
    if (event.type === "drop") {
      const drop = document.caretRangeFromPoint?.(event.clientX, event.clientY);
      if (drop && body.contains(drop.commonAncestorContainer)) range = drop;
    }
    const generation = epoch;
    function enqueue(ready) {
      if (!ready || generation !== epoch) return;
      pending = pending.then(async () => {
        const images = [];
        for (const file of files) {
          if (generation !== epoch) return;
          const type = file.type || "image/" + types[file.name.split(".").pop().toLowerCase()];
          const data = await readImage(file.type ? file : file.slice(0, file.size, type));
          if (generation !== epoch) return;
          const path = await requestImageAction("storeImage", {name:file.name, data});
          if (!path || generation !== epoch) return;
          const img = document.createElement("img");
          img.setAttribute("src", imagePathURL(path));
          img.alt = file.name.replace(/\.[^.]+$/, "") || "图片";
          images.push(img);
        }
        if (!restore(range)) return;
        checkpoint();
        document.execCommand("insertHTML", false, images.map(img => img.outerHTML).join(" "));
        checkpoint();
        publish();
      }).catch(imageError);
    }
    if (window.ink.hasFile) enqueue(true);
    else {
      // Save As itself flushes the editor. Only the subsequent file writes belong in that queue.
      preparingDocument ||= requestImageAction("prepareImageDocument", {}).finally(() => { preparingDocument = null; });
      preparingDocument.then(enqueue).catch(() => editor.tip("请先保存文档，再插入图片。"));
    }
  }
  body.addEventListener("paste", handleFiles, true);
  body.addEventListener("drop", handleFiles, true);
  body.addEventListener("dragover", event => {
    // A native file drag may conceal the file type until the drop.
    if (Array.from(event.dataTransfer.types).includes("Files")) event.preventDefault();
  }, true);

  return {
    selectImage, clearImageSelection,
    refreshImages() {
      localImageRevision = Math.max(Date.now(), localImageRevision + 1);
      let refreshed = false;
      for (const image of body.querySelectorAll("img[src]")) {
        if (editableImage(image) && displayLocalImage(image)) refreshed = true;
      }
      if (imageDialog.open) preview();
      return refreshed;
    },
    flush: () => pending,
    imageStored: finishRequest,
    imageDocumentReady: finishRequest,
    reset() {
      epoch++;
      for (const id of imageRequests.keys()) finishRequest(id, null);
      this.dismiss();
    },
    dismiss() {
      clearImageSelection();
      copySerial++;
      viewer.close(false);
      finishResize(false);
      hovered = null;
      handle.hidden = true;
      if (tableDialog.open) tableDialog.close();
      if (imageDialog.open) imageDialog.close();
      activeImage = null;
    },
    replacedFile(path) {
      if (!imageDialog.open || !activeImage) return false;
      embeddedSource = ""; url.required = true; url.value = path;
      url.setCustomValidity(""); preview(); return true;
    }
  };
}
