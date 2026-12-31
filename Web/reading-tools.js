"use strict";

// Return the first item at or beyond the viewport boundary. While wheeling,
// the boundary usually stays at the same item or crosses a single neighbor.
function findScrollBoundary(length, previous, before) {
  let low = 0, high = length;
  const index = Math.min(previous, length);
  if (index > 0 && !before(index - 1)) {
    if (index < 2 || before(index - 2)) return index - 1;
    high = index - 2;
  } else if (index < length && before(index)) {
    if (index + 1 === length || !before(index + 1)) return index + 1;
    low = index + 2;
  } else {
    return index;
  }
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (before(middle)) low = middle + 1;
    else high = middle;
  }
  return low;
}

function installReadingTools(editor) {
  const body = editor.vditor.wysiwyg.element;
  const heading = "h1,h2,h3,h4,h5,h6";
  const blocks = ':is(h1,h2,h3,h4,h5,h6)[data-block],[data-type="code-block"]';
  const layer = document.createElement("div"), sheet = document.createElement("style");
  layer.id = "reading-fold-controls";
  document.body.append(layer);
  document.head.append(sheet);
  const controls = new Map(), visible = new Set(), folded = new Map();
  let scheduled = false, ordered = [], firstVisible = 0;

  function sectionEnd(title) {
    let end = title.nextElementSibling;
    while (end && (!end.matches(heading) || end.tagName > title.tagName)) end = end.nextElementSibling;
    return end;
  }
  function covers(block, node) {
    if (!node) return false;
    if (!block.matches(heading)) return block.contains(node);
    let peer = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    while (peer && peer.parentElement !== block.parentElement) peer = peer.parentElement;
    if (!peer || !(block.compareDocumentPosition(peer) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
    const end = sectionEnd(block);
    return !end || !!(peer.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING);
  }
  function signature(block) {
    return block.matches(heading) ? block.tagName + block.textContent :
      block.querySelector("pre.vditor-wysiwyg__pre > code")?.textContent;
  }
  function applyFolds() {
    const rules = [];
    for (const [block, mark] of folded) {
      if (!body.contains(block)) continue;
      mark.path = editorSelectorFor(block);
      if (block.matches(heading)) {
        const siblings = [...block.parentElement.children], start = siblings.indexOf(block) + 2;
        const end = sectionEnd(block), last = end ? siblings.indexOf(end) : siblings.length;
        if (start <= last) rules.push(editorSelectorFor(block.parentElement) +
          " > :nth-child(n+" + start + "):nth-child(-n+" + last + "){display:none!important}");
      } else {
        rules.push(mark.path + "{height:38px!important;min-height:0!important;overflow:hidden!important}",
          mark.path + " > pre.vditor-wysiwyg__pre," + mark.path + " > pre.vditor-wysiwyg__preview > :not(.vditor-copy){display:none!important}");
      }
    }
    const css = rules.join("\n");
    if (sheet.textContent !== css) sheet.textContent = css;
    refreshOrder();
    layout();
    body.dispatchEvent(new Event("readingfoldchange"));
  }
  function refreshOrder() {
    ordered = [...body.querySelectorAll(blocks)].filter(block => controls.has(block) &&
      (!folded.size || block.getClientRects().length));
  }
  function layout() {
    const viewport = body.getBoundingClientRect(), positions = new Map();
    firstVisible = findScrollBoundary(ordered.length, firstVisible,
      index => ordered[index].getBoundingClientRect().bottom < viewport.top);
    // Measure all visible blocks before changing any buttons. Interleaving
    // reads and writes can make WebKit lay out once for every visible heading.
    for (let i = firstVisible; i < ordered.length; i++) {
      const block = ordered[i], rect = block.getBoundingClientRect();
      if (rect.top > viewport.bottom) break;
      const title = block.matches(heading), next = block.nextElementSibling;
      if (!rect.width || (title && (!next || next.matches(heading) && next.tagName <= block.tagName))) continue;
      const x = title ? Math.max(viewport.left, rect.left - 18) : rect.left + 5;
      const y = rect.top + (title ? parseFloat(getComputedStyle(block).lineHeight) / 2 - 9 : 9);
      if (y >= viewport.top && y + 18 <= viewport.bottom) {
        positions.set(block, "translate(" + Math.round(x) + "px," + Math.round(y) + "px)");
      }
    }
    for (const block of visible) {
      if (!positions.has(block)) { controls.get(block).hidden = true; visible.delete(block); }
    }
    for (const [block, position] of positions) {
      const button = controls.get(block);
      if (!visible.has(block)) { button.hidden = false; visible.add(block); }
      button.style.transform = position;
      const expanded = String(!folded.has(block)), title = block.matches(heading);
      const label = (folded.has(block) ? "展开" : "折叠") + button.dataset.kind;
      const description = title ? label + " · " + block.textContent : label;
      if (button.getAttribute("aria-expanded") !== expanded) button.setAttribute("aria-expanded", expanded);
      if (button.title !== label) button.title = label;
      if (button.getAttribute("aria-label") !== description) button.setAttribute("aria-label", description);
    }
  }
  function scheduleLayout() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; layout(); });
  }
  function register(block) {
    if (controls.has(block) || block.closest(".vditor-wysiwyg__preview")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.hidden = true;
    button.className = "reading-fold";
    button.dataset.kind = "章节";
    if (!block.matches(heading)) {
      const source = block.querySelector(":scope > .vditor-wysiwyg__pre > code");
      const id = source ? languageOf(source).toLowerCase() : "";
      button.dataset.kind = diagramType(id) ? "流程图" : id === "math" ? "公式" : "代码块";
    }
    button.innerHTML = inkIcon("disclosure");
    button.addEventListener("click", () => {
      button.focus({preventScroll:true});
      if (!folded.delete(block)) folded.set(block, {key:signature(block)});
      applyFolds();
    });
    controls.set(block, button);
    layer.append(button);
  }
  const observer = new MutationObserver(records => {
    let structure = false;
    for (const {target, addedNodes, removedNodes} of records) {
      if (target === body || [...folded.keys()].some(block => target.contains(block))) structure = true;
      for (const node of addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE || node.namespaceURI !== "http://www.w3.org/1999/xhtml") continue;
        if (node.matches(blocks)) { register(node); structure = true; }
        for (const child of node.querySelectorAll(blocks)) { register(child); structure = true; }
      }
    }
    for (const [block, button] of controls) {
      if (body.contains(block)) continue;
      visible.delete(block); controls.delete(block); button.remove(); structure = true;
      const mark = folded.get(block);
      if (mark) {
        folded.delete(block);
        const replacement = document.querySelector(mark.path);
        if (replacement?.matches(blocks) && signature(replacement) === mark.key) folded.set(replacement, mark);
        structure = true;
      }
    }
    if (structure && (folded.size || sheet.textContent)) applyFolds();
    else { if (structure) refreshOrder(); scheduleLayout(); }
  });
  observer.observe(body, {childList:true, subtree:true});
  body.querySelectorAll(blocks).forEach(register);
  refreshOrder(); scheduleLayout();
  body.addEventListener("scroll", scheduleLayout, {passive:true});
  new ResizeObserver(scheduleLayout).observe(body);
  body.addEventListener("load", scheduleLayout, true);
  return {
    hasFolds: () => folded.size > 0,
    reset() {
      folded.clear();
      applyFolds();
    },
    reveal(node) {
      let changed = false;
      for (const block of folded.keys()) if (covers(block, node)) { folded.delete(block); changed = true; }
      if (changed) applyFolds();
    }
  };
}

function installMediaViewer(editor, editImage) {
  const body = editor.vditor.wysiwyg.element;
  const dialog = document.createElement("dialog");
  dialog.id = "diagram-viewer";
  dialog.setAttribute("aria-label", "图表放大查看");
  dialog.innerHTML = `
    <div class="diagram-view-tools">
      <div class="diagram-view-source">${inkIcon("local-image")}<strong></strong><button type="button" data-view="edit">编辑代码</button></div>
      <button type="button" data-view="close" aria-label="关闭图表">×</button>
    </div>
    <div class="diagram-viewport" tabindex="0" aria-label="图表，可拖动平移"></div>
    <div class="image-view-footer" hidden>
      <span class="image-dimensions"></span>
      <div class="diagram-view-actions">
        <button type="button" data-view="out" aria-label="缩小">−</button><output></output>
        <button type="button" data-view="in" aria-label="放大">+</button>
        <button type="button" data-view="fit">${inkIcon("fit")}适应窗口</button>
      </div>
      <button type="button" data-view="settings">${inkIcon("sliders")}图片设置</button>
    </div>`;
  document.body.append(dialog);
  const actions = dialog.querySelector(".diagram-view-actions");
  const footer = dialog.querySelector(".image-view-footer");
  const closeButton = dialog.querySelector('[data-view="close"]');
  const stage = dialog.querySelector(".diagram-viewport"), output = dialog.querySelector("output");
  const canvas = document.createElement("div");
  canvas.className = "diagram-surface";
  stage.append(canvas);
  // A shadow tree keeps Mermaid's style rules and SVG marker IDs local to this copy.
  const shadow = canvas.attachShadow({mode:"open"});
  const css = document.createElement("link");
  css.rel = "stylesheet"; css.href = "inkui://bundle/Web/diagram.css";
  const holder = document.createElement("div");
  holder.className = "diagram-enlarged";
  shadow.append(css, holder);
  let origin, previousFocus, previousScroll, scale = 1, x = 0, y = 0, width, height, drag, gestureScale, fitted;
  function draw() {
    canvas.style.transform = "translate(" + x + "px," + y + "px) scale(" + scale + ")";
    output.value = Math.round(scale * 100) + "%";
    dialog.querySelector('[data-view="out"]').disabled = scale <= Math.min(.05, fitScale());
    dialog.querySelector('[data-view="in"]').disabled = scale >= Math.max(8, fitScale());
  }
  function fitScale() {
    const inset = origin?.localName === "img" ? 0 : 30;
    return Math.min(3, (stage.clientWidth - inset) / width, (stage.clientHeight - inset) / height);
  }
  function fit() {
    fitted = true; scale = fitScale();
    x = (stage.clientWidth - scale * width) / 2;
    y = (stage.clientHeight - scale * height) / 2;
    draw();
  }
  function zoom(desired, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2) {
    fitted = false;
    const next = Math.max(Math.min(.05, fitScale()), Math.min(8, desired));
    x = cx - (cx-x) * next / scale; y = cy - (cy-y) * next / scale;
    scale = next; draw();
  }
  function sizeSurface(w, h) {
    width = w; height = h;
    canvas.style.width = w + "px"; canvas.style.height = h + "px";
    if (origin.localName === "img") {
      footer.querySelector(".image-dimensions").textContent = w + " × " + h + " 像素";
      dialog.style.setProperty("--image-ratio", w / h);
    }
  }
  function updatePreview() {
    // A toolbar or keyboard reload may finish with the lightbox still open.
    holder.firstElementChild.src = origin.currentSrc || origin.src;
    if (width !== origin.naturalWidth || height !== origin.naturalHeight) {
      sizeSurface(origin.naturalWidth, origin.naturalHeight);
      fit();
    }
  }
  function previewFailed() {
    close();
    showDocumentNotice("图片无法读取，请检查文件位置");
  }
  function open(source) {
    if (dialog.open || !body.contains(source)) return;
    const image = source.localName === "img";
    origin = source;
    const kind = image ? "图片" : "图表";
    dialog.setAttribute("aria-label", kind + "放大查看");
    stage.setAttribute("aria-label", kind + "，可拖动平移");
    closeButton.setAttribute("aria-label", "关闭" + kind);
    dialog.classList.toggle("image-view", image);
    footer.hidden = !image;
    if (image) footer.querySelector("button[data-view=settings]").before(actions);
    else closeButton.before(actions);
    dialog.querySelector('[data-view="edit"]').hidden = image;
    dialog.querySelector(".diagram-view-source strong").textContent = image
      ? source.alt || "图片" : source.closest("pre").querySelector(".code-language-toggle")?.dataset.label || "图表";
    previousFocus = document.activeElement;
    previousScroll = [body.scrollLeft, body.scrollTop];
    const rect = source.getBoundingClientRect(), box = source.viewBox?.baseVal;
    sizeSurface(source.naturalWidth || box?.width || rect.width || 1,
                source.naturalHeight || box?.height || rect.height || 1);
    const clone = image ? new Image() : source.cloneNode(true);
    if (image) {
      clone.alt = source.alt;
      clone.src = source.currentSrc || source.src;
      source.addEventListener("load", updatePreview);
      source.addEventListener("error", previewFailed);
    } else {
      const originalLabels = source.querySelectorAll(".edgeLabels .label[data-id]");
      clone.querySelectorAll(".edgeLabels .label[data-id]").forEach((label, i) => {
        const translate = getComputedStyle(originalLabels[i]).translate;
        if (translate !== "none") label.style.translate = translate;
      });
    }
    clone.style.cssText += ";max-width:none;width:100%;height:100%;display:block";
    holder.replaceChildren(clone);
    dialog.showModal();
    stage.focus({preventScroll:true});
    fit();
  }
  function close(restore = true) {
    if (!dialog.open) return;
    origin.removeEventListener("load", updatePreview);
    origin.removeEventListener("error", previewFailed);
    dialog.close(); holder.replaceChildren(); drag = gestureScale = null;
    delete stage.dataset.dragging;
    if (restore) {
      if (previousFocus?.isConnected) previousFocus.focus({preventScroll:true});
      body.scrollTo(...previousScroll);
    }
    origin = previousFocus = null;
  }
  function chart(event) {
    return event.target.closest?.('.vditor-wysiwyg__preview .language-mermaid > svg');
  }
  body.addEventListener("mousedown", event => {
    if (event.button === 0 && chart(event)) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  body.addEventListener("click", event => {
    const svg = chart(event);
    if (!svg || event.button !== 0) return;
    event.preventDefault(); event.stopImmediatePropagation();
    open(svg);
  }, true);
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  dialog.addEventListener("click", event => {
    const action = event.target.closest("button")?.dataset.view;
    if (action === "in") zoom(scale * 1.25);
    else if (action === "out") zoom(scale / 1.25);
    else if (action === "fit") fit();
    else if (action === "close") close();
    else if (action === "settings" && origin?.localName === "img") {
      const image = origin;
      close();
      if (body.contains(image)) editImage(image);
    }
    else if (action === "edit" && origin?.localName === "svg") {
      const preview = origin?.closest("pre");
      close();
      setDiagramEditing(editor, preview, true);
    }
  });
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); close(); }
    else if (event.key === "+" || event.key === "=") { event.preventDefault(); zoom(scale * 1.25); }
    else if (event.key === "-") { event.preventDefault(); zoom(scale / 1.25); }
    else if (event.key === "0") { event.preventDefault(); fit(); }
  });
  stage.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    stage.focus({preventScroll:true});
    stage.setPointerCapture(event.pointerId);
    drag = {id:event.pointerId, x:event.clientX-x, y:event.clientY-y};
    stage.dataset.dragging = "";
  });
  stage.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    fitted = false; x = event.clientX-drag.x; y = event.clientY-drag.y; draw();
  });
  stage.addEventListener("lostpointercapture", () => { drag = null; delete stage.dataset.dragging; });
  stage.addEventListener("wheel", event => {
    event.preventDefault();
    if (gestureScale != null) return;
    if (origin?.localName === "img" || event.ctrlKey || event.metaKey) {
      const r = stage.getBoundingClientRect();
      zoom(scale * Math.exp(-event.deltaY * .012), event.clientX - r.left, event.clientY - r.top);
    } else {
      fitted = false; x -= event.deltaX; y -= event.deltaY; draw();
    }
  }, {passive:false});
  stage.addEventListener("gesturestart", event => { event.preventDefault(); gestureScale = scale; });
  stage.addEventListener("gesturechange", event => {
    event.preventDefault();
    if (gestureScale != null) {
      const r = stage.getBoundingClientRect();
      zoom(gestureScale * event.scale, event.clientX - r.left, event.clientY - r.top);
    }
  });
  stage.addEventListener("gestureend", event => { event.preventDefault(); gestureScale = null; });
  new ResizeObserver(() => { if (dialog.open && fitted) fit(); }).observe(stage);
  return {open, close};
}
