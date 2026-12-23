"use strict";

function installOutlineDivider(editor, panel) {
  const divider = document.createElement("div");
  divider.id = "outline-divider";
  divider.tabIndex = 0;
  divider.setAttribute("role", "separator");
  divider.setAttribute("aria-orientation", "vertical");
  divider.setAttribute("aria-label", "文档大纲宽度");
  divider.setAttribute("aria-controls", panel.id);
  divider.title = "拖动调整大纲宽度";
  panel.after(divider);
  let preferredWidth = null, drag = null;

  function limits() {
    const max = Math.min(480, Math.floor(panel.parentElement.clientWidth * 0.45));
    return {min: Math.min(144, max), max};
  }
  function update() {
    divider.hidden = !panel.getClientRects().length;
    if (divider.hidden) { finish(true); return; }
    const {min, max} = limits();
    const width = preferredWidth === null ? Math.round(panel.getBoundingClientRect().width)
      : Math.min(max, Math.max(min, preferredWidth));
    if (preferredWidth !== null) editor.style.setProperty("--rail-width", width + "px");
    divider.setAttribute("aria-valuemin", min);
    divider.setAttribute("aria-valuemax", max);
    divider.setAttribute("aria-valuenow", width);
    divider.setAttribute("aria-valuetext", width + " 像素");
  }
  function choose(width) {
    const {min, max} = limits();
    preferredWidth = Math.max(min, Math.min(max, Math.round(width)));
    update();
  }
  function finish(cancel) {
    if (!drag) return;
    const {pointerId, previous} = drag;
    drag = null;
    delete divider.dataset.dragging;
    if (divider.hasPointerCapture(pointerId)) divider.releasePointerCapture(pointerId);
    if (cancel) {
      preferredWidth = previous;
      if (previous === null) editor.style.removeProperty("--rail-width");
      update();
    }
  }
  divider.addEventListener("pointerdown", event => {
    if (drag || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    drag = {pointerId:event.pointerId, x:event.clientX, width:panel.getBoundingClientRect().width, previous:preferredWidth};
    divider.dataset.dragging = "";
  });
  divider.addEventListener("pointermove", event => {
    if (drag?.pointerId === event.pointerId) choose(drag.width + event.clientX - drag.x);
  });
  divider.addEventListener("pointerup", event => {
    if (drag?.pointerId !== event.pointerId) return;
    if (event.clientX !== drag.x) choose(drag.width + event.clientX - drag.x);
    finish(false);
  });
  for (const type of ["lostpointercapture", "pointercancel"]) {
    divider.addEventListener(type, event => { if (event.pointerId === drag?.pointerId) finish(true); });
  }
  window.addEventListener("blur", () => finish(true));
  window.addEventListener("keydown", event => {
    if (drag && event.key === "Escape") { event.preventDefault(); finish(true); }
  });
  divider.addEventListener("keydown", event => {
    const width = panel.getBoundingClientRect().width, {min, max} = limits();
    const positions = {ArrowLeft:width - 12, ArrowRight:width + 12, Home:min, End:max};
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    choose(positions[event.key]);
  });
  window.addEventListener("resize", update);
  return update;
}

function installDocumentOutline(editor) {
  const state = editor.vditor;
  const body = state.wysiwyg.element;
  const panel = state.outline.element;
  const contents = panel.querySelector(".vditor-outline__content");
  const button = state.toolbar.elements.outline.firstElementChild;
  let links = [], visibleLinks = [], firstBelow = 0;
  let current = null;
  let navigation = null;

  const title = panel.querySelector(".vditor-outline__title");
  title.textContent = "文档大纲";
  if (window.inkNativeTabHeader === true) state.toolbar.element.append(title);
  const filetype = document.createElement("div");
  filetype.className = "outline-filetype";
  filetype.innerHTML = inkIcon("outline") + "Markdown 文档";
  // Vditor writes the outline tree to the panel's last element.
  contents.before(filetype);
  let reportedWidth = -1, reportedBorder = -1;
  new ResizeObserver(() => {
    const width = panel.getBoundingClientRect().width;
    const border = parseFloat(getComputedStyle(panel).borderRightWidth);
    if (width !== reportedWidth || border !== reportedBorder) {
      reportedWidth = width;
      reportedBorder = border;
      document.body.style.setProperty("--visible-outline-width", width + "px");
      post("outlineLayout", {width, border});
    }
  }).observe(panel);

  panel.id = "document-outline";
  panel.setAttribute("role", "navigation");
  panel.setAttribute("aria-label", "文档大纲");
  button.setAttribute("aria-controls", panel.id);
  const updateDivider = installOutlineDivider(state.element, panel);

  function mark(link) {
    if (link === current) return;
    current?.removeAttribute("aria-current");
    current = link;
    current?.setAttribute("aria-current", "location");
    const heading = current && document.getElementById(current.dataset.targetId);
    const isDocumentTitle = heading?.tagName === "H1" && heading === body.firstElementChild;
    const label = isDocumentTitle ? "" : current?.textContent.trim() || "";
    const section = document.getElementById("current-section");
    section.textContent = label;
    section.title = label;
  }

  function updateLocation() {
    if (state.element.hidden || !links.length) { mark(null); return; }
    if (navigation && Math.abs(body.scrollTop - navigation.scrollTop) < 2) {
      mark(navigation.link);
      return;
    }
    navigation = null;
    const top = body.getBoundingClientRect().top + 24;
    firstBelow = findScrollBoundary(visibleLinks.length, firstBelow, index => {
      const heading = document.getElementById(visibleLinks[index].dataset.targetId);
      return heading && heading.getBoundingClientRect().top <= top;
    });
    mark(visibleLinks[Math.max(0, firstBelow - 1)]);
  }

  function updateVisibleLinks() {
    visibleLinks = window.ink?.folds?.hasFolds() ? links.filter(link =>
      document.getElementById(link.dataset.targetId)?.getClientRects().length) : links;
    updateLocation();
  }

  function setExpanded(expanded) {
    state.options.outline.enable = expanded;
    panel.style.display = expanded ? "block" : "none";
    state.element.classList.toggle("with-outline", expanded);
    button.setAttribute("aria-expanded", String(expanded));
    button.classList.toggle("vditor-menu--current", expanded);
    updateDivider();
  }

  function refresh() {
    if (state.element.hidden) return;
    // Vditor replaces the list when headings change. The panel itself stays
    // open, including after the user deletes the last heading.
    links = [...contents.querySelectorAll("li > span[data-target-id]")];
    for (const link of links) {
      link.tabIndex = 0;
      link.setAttribute("role", "link");
      const arrow = link.querySelector(".vditor-outline__action");
      if (arrow) {
        if (!arrow.querySelector(".ink-glyph")) {
          arrow.setAttribute("viewBox", "0 0 24 24");
          arrow.setAttribute("aria-hidden", "true");
          arrow.innerHTML = inkIcon("disclosure");
        }
        link.setAttribute("aria-expanded", String(!arrow.classList.contains("vditor-outline__action--close")));
      }
    }
    if (navigation) {
      const previous = links.find(link => link.dataset.targetId === navigation.link.dataset.targetId);
      if (previous) navigation.link = previous;
      else navigation = null;
    }
    updateVisibleLinks();
  }

  // The library's toggle also rebuilds the list and closes it on narrow
  // screens. In this editor pane visibility is the reader's choice.
  function toggle() { setExpanded(!state.element.classList.contains("with-outline")); }
  button.addEventListener("click", event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    toggle();
  }, true);

  contents.addEventListener("keydown", event => {
    const link = event.target.closest("[data-target-id]");
    if (!link) return;
    if (event.key === "Enter") {
      event.preventDefault();
      link.click();
    } else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && link.hasAttribute("aria-expanded")) {
      event.preventDefault();
      if ((event.key === "ArrowRight") !== (link.getAttribute("aria-expanded") === "true")) {
        link.querySelector(".vditor-outline__action").dispatchEvent(new MouseEvent("click", {bubbles:true}));
      }
    }
  });
  function navigate(link, heading) {
    window.ink.folds?.reveal(heading);
    // The scroll and the current item must agree even near the end of a file
    // where more than one heading can share the same scroll limit.
    const top = heading.getBoundingClientRect().top - body.getBoundingClientRect().top;
    body.scrollTop = heading === body.firstElementChild ? 0 : body.scrollTop + top - 16;
    navigation = {link, scrollTop: body.scrollTop};
    mark(link);
  }

  contents.addEventListener("click", event => {
    const link = event.target.closest("[data-target-id]");
    if (!link) return;
    const arrow = event.target.closest(".vditor-outline__action");
    if (arrow) {
      queueMicrotask(() => link.setAttribute("aria-expanded", String(!arrow.classList.contains("vditor-outline__action--close"))));
      return;
    }
    const heading = document.getElementById(link.dataset.targetId);
    if (!heading || !body.contains(heading)) return;
    event.preventDefault();
    event.stopPropagation();
    navigate(link, heading);
  }, true);

  body.addEventListener("scroll", updateLocation, {passive:true});
  body.addEventListener("readingfoldchange", () => { navigation = null; updateVisibleLinks(); });
  new MutationObserver(refresh).observe(contents, {childList:true});
  setExpanded(true);
  refresh();
  return {refresh, toggle, navigate};
}
