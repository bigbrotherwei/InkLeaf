"use strict";

// The stored cell color is literal. Pick its default ink from the actual
// luminance so the text stays legible on its chosen background.
function inkFillForeground(hex) {
  const [r, g, b] = hex.slice(1).match(/../g).map(pair => {
    const c = parseInt(pair, 16) / 255;
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b > .179 ? "#101114" : "#ffffff";
}

function createInkColorPalette(root, kind, pick, onResize) {
  // Each column is one hue. The last column runs through neutral shades.
  const hues = ["红", "橙", "黄", "绿", "青", "蓝", "紫", "粉", "灰"];
  const palettes = {
    text: {
      tones: ["鲜亮", "浓彩", "经典", "柔亮"],
      neutrals: ["墨黑", "石板灰", "银灰", "白色"],
      rows: [
        ["#ff303f", "#ff7900", "#ffd400", "#25cd47", "#00c9dc", "#147bff", "#9c42ff", "#ff3291", "#25272b"],
        ["#e91635", "#e95a0c", "#c48a00", "#089652", "#0094b5", "#005bea", "#7b28dc", "#e41177", "#566174"],
        ["#ae3346", "#a34e1e", "#866400", "#337148", "#16717b", "#245db5", "#7147a1", "#aa427f", "#89939f"],
        ["#ff94a1", "#ffb177", "#ffe778", "#8beaa4", "#74dfea", "#8ebeff", "#caa3ff", "#ffa4d1", "#ffffff"]
      ]
    },
    fill: {
      tones: ["极浅", "轻柔", "浅", "柔彩"],
      neutrals: ["雾白", "浅灰", "银灰", "炭灰"],
      rows: [
        ["#fff2f3", "#fff5eb", "#fffbe5", "#f0fbed", "#ebfbfb", "#eff6ff", "#f6f1ff", "#fff0f7", "#f6f7f9"],
        ["#ffe6e9", "#ffecd9", "#fff5ce", "#e5f7e2", "#def6f5", "#e2f1ff", "#efe7ff", "#ffe3f1", "#eef1f5"],
        ["#f8dce0", "#ffe2c7", "#fff0bc", "#daefd9", "#d3efef", "#dce9ff", "#ebdefa", "#f8deec", "#e5e8ed"],
        ["#f6bdc4", "#ffd2ad", "#ffe48e", "#bee2ba", "#b0e2e1", "#bad4fc", "#d5bdf3", "#f5bedc", "#393e47"]
      ]
    }
  };
  root.innerHTML = '<div class="ink-color-head"><strong></strong><button type="button" data-color=""></button></div>' +
    '<div class="ink-color-swatches" role="group" aria-label="预设颜色"></div>' +
    '<form><label class="ink-color-custom" title="打开系统调色板"><input type="color" aria-label="自选颜色"></label>' +
    '<input class="ink-color-hex" aria-label="十六进制颜色值" placeholder="#RRGGBB" spellcheck="false" maxlength="7">' +
    '<button type="submit" class="ink-color-apply">应用</button></form>';
  const grid = root.querySelector(".ink-color-swatches"), hex = root.querySelector(".ink-color-hex");
  const form = root.querySelector("form");
  const custom = root.querySelector('[type="color"]'), apply = root.querySelector(".ink-color-apply");
  const reset = root.querySelector('[data-color=""]');
  const fill = kind === "fill", palette = palettes[kind];
  root.querySelector("strong").textContent = fill ? "背景色" : "文字颜色";
  reset.textContent = fill ? "清除填色" : "默认字色";
  const rows = palette.rows.map((row, level) => row.map((color, col) => {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.tabIndex = -1;
    swatch.setAttribute("aria-pressed", "false");
    swatch.dataset.color = color;
    swatch.style.setProperty("--swatch", color);
    swatch.style.color = inkFillForeground(color);
    const name = col === hues.length - 1 ? palette.neutrals[level] : palette.tones[level] + hues[col];
    swatch.title = name + " · " + color.toUpperCase();
    swatch.setAttribute("aria-label", swatch.title);
    return swatch;
  }));
  const allSwatches = rows.flat();
  // Blue, green and orange, with one hue per row and progressively deeper fills.
  const quickSwatches = fill ? [5, 3, 1].flatMap(column => rows.map(row => row[column])) : [];
  let columns = hues.length, selected = null, more;
  function updateTabStop() {
    const stop = selected && grid.contains(selected) ? selected : grid.firstElementChild;
    for (const button of grid.children) button.tabIndex = button === stop ? 0 : -1;
  }
  function setExpanded(expanded) {
    columns = expanded ? hues.length : rows.length;
    grid.style.setProperty("--swatch-columns", columns);
    grid.replaceChildren(...(expanded ? allSwatches : quickSwatches));
    updateTabStop();
    if (more) {
      form.hidden = !expanded;
      more.setAttribute("aria-expanded", String(expanded));
      more.firstElementChild.textContent = expanded ? "收起颜色" : "更多颜色";
    }
  }
  if (fill) {
    grid.id = "table-fill-presets";
    form.id = "table-fill-custom";
    more = document.createElement("button");
    more.type = "button";
    more.className = "ink-color-more";
    more.setAttribute("aria-controls", grid.id + " " + form.id);
    more.innerHTML = "<span></span>" + inkIcon("disclosure");
    root.append(more);
    more.addEventListener("click", () => {
      setExpanded(form.hidden);
      onResize();
    });
  }
  setExpanded(!fill);
  const normalize = raw => {
    const value = raw.trim().replace(/^#/, "").toLowerCase();
    if (/^[0-9a-f]{6}$/.test(value)) return "#" + value;
    if (/^[0-9a-f]{3}$/.test(value)) return "#" + [...value].map(s => s + s).join("");
    return "";
  };
  function sync(value) {
    const color = normalize(value);
    apply.disabled = !color;
    if (color) custom.value = color;
    custom.parentElement.style.backgroundColor = color || "transparent";
  }
  hex.addEventListener("input", () => sync(hex.value));
  custom.addEventListener("input", () => { hex.value = custom.value; sync(hex.value); });
  form.addEventListener("submit", event => {
    event.preventDefault();
    const color = normalize(hex.value);
    if (color) pick(color);
  });
  root.addEventListener("click", event => {
    const button = event.target.closest("button[data-color]");
    if (button) pick(button.dataset.color);
  });
  grid.addEventListener("keydown", event => {
    const step = {ArrowLeft:-1, ArrowRight:1, ArrowUp:-columns, ArrowDown:columns}[event.key];
    if (!step) return;
    event.preventDefault();
    const buttons = [...grid.children], i = buttons.indexOf(event.target);
    buttons[(i + step + buttons.length) % buttons.length].focus();
  });
  grid.addEventListener("focusin", event => {
    const previous = grid.querySelector('[tabindex="0"]');
    if (previous) previous.tabIndex = -1;
    event.target.tabIndex = 0;
  });
  function setCurrent(value) {
    const current = normalize(value || "");
    if (selected) { selected.setAttribute("aria-pressed", "false"); selected.replaceChildren(); }
    selected = allSwatches.find(button => button.dataset.color === current);
    if (selected) { selected.setAttribute("aria-pressed", "true"); selected.innerHTML = inkIcon("tick"); }
    updateTabStop();
    hex.value = current || palette.rows[0][0];
    sync(hex.value);
  }
  return {setCurrent, collapse() { if (more && !form.hidden) setExpanded(false); }};
}

const openInkColorPicker = (() => {
  const popup = document.createElement("div");
  popup.id = "ink-color-picker";
  popup.hidden = true;
  popup.setAttribute("role", "dialog");
  popup.setAttribute("aria-label", "文字颜色");
  document.body.append(popup);
  const {setCurrent} = createInkColorPalette(popup, "text", pick);
  let anchor, options;
  function close(applied = false) {
    if (!anchor) return;
    const previous = options;
    anchor.setAttribute("aria-expanded", "false");
    anchor = options = null;
    popup.hidden = true;
    if (!applied) previous.onClose?.(false);
    return previous;
  }
  function pick(color) {
    const previous = close(true);
    if (!previous) return;
    previous.onPick(color);
    previous.onClose?.(true);
  }
  function position() {
    if (!anchor) return;
    if (!anchor.isConnected || !anchor.getClientRects().length) { close(); return; }
    const r = anchor.getBoundingClientRect(), w = popup.offsetWidth, h = popup.offsetHeight;
    const below = r.bottom + 5;
    const y = below + h <= innerHeight - 6 ? below : Math.max(6, r.top - h - 5);
    popup.style.top = y + "px";
    popup.style.left = Math.max(6, Math.min(r.left, innerWidth - w - 6)) + "px";
  }
  popup.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    const owner = anchor, restoresFocus = options?.onClose;
    close();
    if (!restoresFocus) owner?.focus({preventScroll:true});
  });
  document.addEventListener("pointerdown", event => {
    if (anchor && !popup.contains(event.target) && !anchor.contains(event.target)) close();
  }, true);
  document.addEventListener("focusin", event => {
    if (anchor && !popup.contains(event.target) && !anchor.contains(event.target)) close();
  });
  document.addEventListener("scroll", position, true);
  window.addEventListener("resize", position);
  return (button, config) => {
    if (anchor === button) { close(); return; }
    close();
    anchor = button;
    options = config;
    setCurrent(config.current);
    popup.hidden = false;
    button.setAttribute("aria-expanded", "true");
    position();
    popup.querySelector('.ink-color-swatches [tabindex="0"]').focus({preventScroll:true});
  };
})();
