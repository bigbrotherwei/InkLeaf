"use strict";

// Older versions of WebKit do not paint CSS Custom Highlights. Keep a
// noninteractive copy below the real editable text, caret and selection.
function createCodeHighlightFallback() {
  const mirror = document.createElement("div");
  mirror.className = "ink-code-mirror";
  mirror.setAttribute("aria-hidden", "true");
  const rule = document.createElement("style");
  let source, viewport, onScreen = true;

  function position() {
    if (!source?.isConnected || !source.getClientRects().length) { clear(); return; }
    const rect = source.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
    const x = rect.left + source.clientLeft, y = rect.top + source.clientTop;
    const width = source.clientWidth, height = source.clientHeight;
    const scrollX = source.scrollLeft, scrollY = source.scrollTop;
    const moveX = mirror.scrollLeft !== scrollX, moveY = mirror.scrollTop !== scrollY;
    Object.assign(mirror.style, {
      left: x + "px", top: y + "px", width: width + "px", height: height + "px",
      clipPath: "inset(" + [bounds.top - y, x + width - bounds.right, y + height - bounds.bottom, bounds.left - x]
        .map(v => Math.max(0, v) + "px").join(" ") + ")"
    });
    if (moveX) mirror.scrollLeft = scrollX;
    if (moveY) mirror.scrollTop = scrollY;
  }
  function scroll(event) { if (onScreen && event.target.contains(source)) position(); }
  const visibility = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.target !== source) continue;
      onScreen = entry.isIntersecting;
      mirror.hidden = !onScreen;
      if (onScreen) position();
    }
  });
  const resize = new ResizeObserver(position);

  function clear() {
    source = viewport = null;
    visibility.disconnect();
    resize.disconnect();
    document.removeEventListener("scroll", scroll, true);
    mirror.remove();
    rule.remove();
  }

  function paint(code, runs) {
    if (!runs.length) { clear(); return; }
    if (code !== source) {
      clear();
      source = code;
      onScreen = true;
      mirror.hidden = false;
      viewport = code.closest(".vditor-wysiwyg");
      viewport.append(mirror);
      document.head.append(rule);
      resize.observe(code);
      resize.observe(viewport);
      visibility.observe(code);
      document.addEventListener("scroll", scroll, true);
    }
    const css = getComputedStyle(code);
    // WebKit can return an empty computed font shorthand for an explicit
    // font-variant-ligatures setting. Copy the layout properties individually.
    for (const property of ["fontFamily", "fontSize", "fontStyle", "fontWeight", "lineHeight",
                             "letterSpacing", "wordSpacing", "fontVariantLigatures", "tabSize",
                             "whiteSpace", "overflowWrap", "wordBreak", "direction", "textAlign", "padding"]) {
      mirror.style[property] = css[property];
    }
    // Copy text and just its line breaks. Editor markers and potentially
    // interactive attributes do not belong in the decoration.
    let index = 0;
    function copy(node, parent) {
      if (node.nodeType === Node.TEXT_NODE) {
        let offset = 0;
        while (index < runs.length && runs[index].node === node) {
          const {start, end, scope} = runs[index++];
          parent.append(node.data.slice(offset, start));
          const token = document.createElement("span");
          token.style.color = "var(--syntax-" + scope + ")";
          token.textContent = node.data.slice(start, end);
          parent.append(token);
          offset = end;
        }
        parent.append(node.data.slice(offset));
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.localName === "br") { parent.append(document.createElement("br")); return; }
        if (node.localName === "div" || node.localName === "p") {
          const line = document.createElement(node.localName);
          if (node.localName === "p") line.style.margin = getComputedStyle(node).margin;
          parent.append(line);
          parent = line;
        }
        for (const child of node.childNodes) copy(child, parent);
      }
    }
    const content = document.createDocumentFragment();
    for (const node of code.childNodes) copy(node, content);
    mirror.replaceChildren(content);
    const selector = editorSelectorFor(code);
    rule.textContent = selector + "{position:relative;z-index:2;color:transparent!important;background:transparent!important;caret-color:var(--accent)}";
    position();
  }
  return {paint, clear};
}
