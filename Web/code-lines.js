"use strict";

// Draw a gutter outside contenteditable. Only the starts of logical lines
// receive numbers, even when the browser wraps one line over several rows.
function installCodeLineNumbers(body) {
  const selector = '[data-type="code-block"] > pre > code';
  const layer = document.createElement("div");
  layer.id = "code-line-numbers";
  layer.setAttribute("aria-hidden", "true");
  document.body.append(layer);
  const visible = new Set(), gutters = new Map();
  let layouts = new WeakMap();
  let scheduled = false;

  function lineStarts(code) {
    const result = [], walker = document.createTreeWalker(code, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let start = true;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType === Node.TEXT_NODE) {
        let offset = 0;
        while (offset < node.length) {
          if (start) result.push([node, offset]);
          const newline = node.data.indexOf("\n", offset);
          start = newline !== -1;
          if (!start) break;
          offset = newline + 1;
        }
      } else if (node.tagName === "BR") {
        if (start) result.push([node]);
        start = true;
      } else if (node.tagName === "DIV" || node.tagName === "P") {
        start = true;
      }
    }
    if (!result.length) result.push([code]);
    return result;
  }

  function draw() {
    scheduled = false;
    if (!visible.size && !gutters.size) return;
    const viewport = body.getBoundingClientRect();
    layer.style.top = viewport.top + "px";
    layer.style.height = viewport.height + "px";
    const shown = new Set();
    for (const code of visible) {
      const rect = code.getBoundingClientRect();
      const innerScroll = code.scrollTop;
      const top = Math.max(0, viewport.top - rect.top) + innerScroll;
      const bottom = Math.min(rect.height, viewport.bottom - rect.top) + innerScroll;
      if (bottom <= top || !rect.width) continue;
      let layout = layouts.get(code);
      if (!layout) {
        layout = {graphic:!!code.querySelector("svg,canvas,img")};
        layouts.set(code, layout);
      }
      if (layout.graphic) continue;
      const style = getComputedStyle(code);
      const metrics = [rect.width, rect.height, style.lineHeight, style.fontFamily,
        style.fontSize, style.fontWeight, style.letterSpacing, style.paddingLeft, style.paddingTop, style.tabSize].join("|");
      if (layout.metrics !== metrics) {
        layout.metrics = metrics;
        layout.lines ||= lineStarts(code);
        layout.centers = [];
      }
      const {lines, centers} = layout;
      let range;
      function center(index) {
        if (centers[index] !== undefined) return centers[index];
        const [node, offset] = lines[index];
        if (node === code) return centers[index] = parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2;
        range ||= document.createRange();
        if (node.nodeType === Node.TEXT_NODE) {
          range.setStart(node, offset);
          range.setEnd(node, offset + 1);
        } else range.selectNode(node);
        const glyph = range.getClientRects()[0];
        return centers[index] = glyph ? glyph.top + glyph.height / 2 - rect.top + innerScroll : 0;
      }
      let first = 0, end = lines.length;
      while (first < end) {
        const mid = Math.floor((first + end) / 2);
        if (center(mid) < top) first = mid + 1;
        else end = mid;
      }
      while (end < lines.length && center(end) <= bottom) end++;
      let gutter = gutters.get(code);
      if (!gutter) {
        const element = document.createElement("div");
        element.className = "code-gutter";
        gutter = {element, labels:new Map()};
        gutters.set(code, gutter);
        layer.append(element);
      }
      shown.add(code);
      gutter.element.style.left = rect.left + "px";
      gutter.element.style.width = (parseFloat(style.paddingLeft) - 10) + "px";
      gutter.element.style.transform = "translateY(" + (rect.top - viewport.top - innerScroll) + "px)";
      for (const [index, label] of gutter.labels) {
        if (index < first || index >= end) { label.remove(); gutter.labels.delete(index); }
      }
      // Each logical line carries a code-relative offset. Scrolling moves the
      // gutter as a unit, and only lines entering/leaving the viewport change.
      const relayout = gutter.centers !== centers;
      gutter.centers = centers;
      let next = null;
      for (let i = end - 1; i >= first; i--) {
        let label = gutter.labels.get(i);
        if (!label) {
          label = document.createElement("span");
          label.textContent = String(i + 1);
          label.style.top = center(i) + "px";
          gutter.element.insertBefore(label, next);
          gutter.labels.set(i, label);
        } else if (relayout) label.style.top = center(i) + "px";
        next = label;
      }
    }
    for (const [code, gutter] of gutters) {
      if (!shown.has(code)) { gutter.element.remove(); gutters.delete(code); }
    }
  }
  function schedule() {
    // WebKit can defer animation frames while an app window is becoming
    // visible. The visible code and its gutter must paint together.
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(draw);
  }

  const geometry = new ResizeObserver(schedule);
  geometry.observe(body);
  const visibility = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (isIntersecting && target.isConnected) { visible.add(target); geometry.observe(target); }
      else { visible.delete(target); geometry.unobserve(target); }
    }
    schedule();
  }, {root:body});
  function track(node, added) {
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    // Removed nodes may already have lost their parent and cannot match the
    // full selector. Unobserving an unrelated code element is harmless.
    const codes = node.matches("code") ? [node] : node.querySelectorAll("code");
    for (const code of codes) {
      if (added) { if (code.matches(selector)) visibility.observe(code); }
      else { visibility.unobserve(code); geometry.unobserve(code); visible.delete(code); }
    }
  }
  track(body, true);
  new MutationObserver(records => {
    for (const record of records) {
      const element = record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target;
      const code = element?.closest(selector);
      if (code) layouts.delete(code);
      for (const node of record.removedNodes) track(node, false);
      for (const node of record.addedNodes) track(node, true);
    }
    schedule();
  }).observe(body, {subtree:true, childList:true, characterData:true, attributes:true, attributeFilter:["style","class"]});
  body.addEventListener("scroll", event => {
    if (!visible.size) return;
    // A table can scroll horizontally beside a stationary code block.
    // Only a scroller containing a visible gutter can move its labels.
    if (event.target === body) schedule();
    else for (const code of visible) {
      if (event.target.contains(code)) { schedule(); break; }
    }
  }, {capture:true, passive:true});
  document.fonts.addEventListener("loadingdone", () => { layouts = new WeakMap(); schedule(); });
  window.addEventListener("resize", schedule);
  body.addEventListener("readingfoldchange", schedule);
}
