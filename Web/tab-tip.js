"use strict";

// Native tab strips pass the tab centre as a fraction of the visible page.
// This keeps the popover anchored across native display scales and page zoom.
function installTabTip() {
  const tip = document.createElement("div");
  tip.id = "document-tab-tip";
  tip.role = "tooltip";
  tip.hidden = true;
  tip.innerHTML = '<strong></strong><div>' + inkGlyph('<path d="M3 19V5a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 9h18"/>') + '<span></span></div>';
  document.body.append(tip);
  let timer;
  function hide() {
    if (!timer && tip.hidden) return;
    clearTimeout(timer);
    timer = null;
    tip.hidden = true;
  }
  for (const type of ["blur", "keydown", "pointerdown", "pointermove", "scroll", "resize", "pagehide"]) {
    window.addEventListener(type, hide, true);
  }
  document.addEventListener("visibilitychange", hide);
  return (name, folder, fraction) => {
    hide();
    if (!name || !Number.isFinite(fraction)) return;
    timer = setTimeout(() => {
      timer = null;
      tip.firstElementChild.textContent = name;
      tip.lastElementChild.hidden = !folder;
      tip.querySelector("span").textContent = folder || "";
      tip.hidden = false;
      const x = fraction * innerWidth, w = tip.offsetWidth;
      const left = Math.max(10, Math.min(x - w / 2, innerWidth - 10 - w));
      tip.style.left = left + "px";
      tip.style.setProperty("--pivot", Math.max(12, Math.min(w - 24, x - left - 5)) + "px");
    }, 480);
  };
}
