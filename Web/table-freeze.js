"use strict";

// The pinned prefix and the scrolling remainder are individually ordered, but
// a scrolled cell may lie behind a pinned one. Hit-test the prefix first.
function tableAxisIndex(table, vertical, coordinate) {
  const cells = table.rows[0].cells;
  const item = i => vertical ? table.rows[i].cells[0] : cells[i];
  const far = vertical ? "bottom" : "right";
  const pinned = window.ink?.tableFreeze?.insets(table)?.[vertical ? "rows" : "cols"] || 0;
  let lo = 0, hi = (vertical ? table.rows.length : cells.length) - 1;
  if (pinned && pinned <= hi) {
    if (coordinate < item(pinned-1).getBoundingClientRect()[far]) hi = pinned-1;
    else lo = pinned;
  }
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (item(mid).getBoundingClientRect()[far] <= coordinate) lo = mid+1;
    else hi = mid;
  }
  return lo;
}

// The outer editor scrolls vertically, each original table horizontally.
// Only paint the original cells. No cloned text, markers or layout wrappers
// enter Vditor's undo stack, clipboard or Markdown serialization.
function installTableFreeze(editor, post) {
  const body = editor.vditor.wysiwyg.element;
  const grid = inkGlyph('<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 9h18M9 3v18"/><path d="M4 4h16v4H4zm0 6h4v10H4z" fill="currentColor" stroke="none" opacity=".18"/>');
  function control(id, before) {
    const button = document.createElement("button");
    button.id = id;
    button.className = "freeze-control";
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-controls", "freeze-panel");
    button.setAttribute("aria-expanded", "false");
    button.innerHTML = grid + "<span>冻结行列</span>" + inkIcon("disclosure");
    button.hidden = true;
    if (before) before.before(button);
    else document.body.append(button);
    button.onmousedown = e => e.preventDefault();
    button.onclick = () => open(current, button);
    return button;
  }
  const topButton = control("freeze-table");
  const summary = control("freeze-summary", document.getElementById("count"));
  const panel = document.createElement("div");
  panel.id = "freeze-panel";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "冻结行列");
  function stepper(axis, label, icon) {
    return '<div class="freeze-axis">' + inkGlyph('<rect x="3" y="3" width="18" height="18" rx="3"/>' + icon) +
      label + '<div class="freeze-step" data-axis="' + axis + '">' +
      '<button aria-label="减少' + label + '" data-step="-1">' + inkIcon("minus") + '</button>' +
      '<output aria-live="polite"></output><button aria-label="增加' + label + '" data-step="1">' +
      contextIcon("append") + '</button></div></div>';
  }
  panel.innerHTML = '<div class="freeze-title">' + grid + '冻结行列<button data-action="close" aria-label="关闭">' +
    contextIcon("close") + '</button></div>' +
    stepper("rows", "顶部行数", '<path d="M3 10h18"/><path d="M4 4h16v5H4z" fill="currentColor" stroke="none" opacity=".2"/>') +
    stepper("cols", "左侧列数", '<path d="M10 3v18"/><path d="M4 4h5v16H4z" fill="currentColor" stroke="none" opacity=".2"/>') +
    '<div class="freeze-actions"><button data-action="clear">取消冻结</button><button data-action="done">完成</button></div>';
  document.body.append(panel);

  const pins = new Map(), visible = new Set();
  const trace = document.createElement("style");
  document.head.append(trace);
  let tables = [], current, hover, anchor, frame, dirty, saveTimer, lastSaved = "";
  const tableOf = el => el?.closest?.("table[data-block]");
  function snapshot() {
    const state = [];
    for (const [table, p] of pins) {
      if (table.rows.length && body.contains(table)) {
        state.push([tables.indexOf(table), readingFingerprint(table.rows[0]), p.rows, p.cols]);
      }
    }
    return state.length ? JSON.stringify(state) : "";
  }
  function save() {
    clearTimeout(saveTimer);
    const value = snapshot();
    if (value === lastSaved) return;
    lastSaved = value;
    post("tableFreeze", {value, session:window.ink.session});
  }
  function put(table, rows, cols) {
    let p = pins.get(table);
    if (!rows && !cols) {
      if (p) {
        for (const node of p.observed) resize.unobserve(node);
        p.style.remove();
      }
      pins.delete(table);
      return;
    }
    if (!p) {
      p = {style:document.createElement("style"), observed:new Set()};
      pins.set(table, p);
      document.head.append(p.style);
    }
    Object.assign(p, {rows, cols});
  }
  function restore(entries) {
    if (!Array.isArray(entries)) return;
    const keys = tables.map(t => readingFingerprint(t.rows[0]));
    for (const entry of entries) {
      if (!Array.isArray(entry)) continue;
      const [index, key, rows, cols] = entry;
      if (![index, rows, cols].every(n => Number.isSafeInteger(n) && n >= 0) || !key) continue;
      const match = keys[index] === key ? index : keys.indexOf(key);
      if (match < 0 || pins.has(tables[match]) || (match !== index && match !== keys.lastIndexOf(key))) continue;
      put(tables[match], rows, cols);
    }
  }

  // Keep room to edit at least one unpinned cell. A smaller window can
  // temporarily reduce the visible prefix without forgetting the preference.
  function measure(table) {
    const rows = table.rows, cells = rows[0].cells;
    const left = [0], top = [0];
    for (let i = 0; i < cells.length - 1; i++) {
      const width = left[i] + cells[i].getBoundingClientRect().width;
      if (!width || width > table.clientWidth - 90) break;
      left.push(width);
    }
    for (let i = 0; i < rows.length - 1; i++) {
      const height = top[i] + rows[i].getBoundingClientRect().height;
      if (!height || height > body.clientHeight - 100) break;
      top.push(height);
    }
    return {left, top, rows:top.length-1, cols:left.length-1};
  }
  function layout(table, p) {
    const size = measure(table);
    const cols = Math.min(size.cols, p.cols), rows = Math.min(size.rows, p.rows);
    const prefix = editorSelectorFor(table);
    const line = prefix + " > :is(thead,tbody) > tr";
    const rule = (selector, css) => selector + "{" + css + "}\n";
    // Update a single rule targeting the pinned rows on vertical scroll.
    // An inherited variable on the entire grid would restyle every cell.
    const headers = Array.from({length:rows}, (_,i) => editorSelectorFor(table.rows[i]));
    let css = rows ? rule(headers.map(row => row + " > :is(th,td)").join(","), "transform:translateY(0)") : "";
    css += rule(prefix, "isolation:isolate");
    const tint = "background-color:var(--ink-cell-fill,#f7f9fc);";
    const seam = "#b9c6dc";
    for (let i = 0; i < cols; i++) {
      css += rule(line + " > :nth-child(" + (i+1) + ")",
        "position:sticky;left:" + size.left[i] + "px;z-index:2;" + tint +
        (i+1 === cols ? "border-right-color:" + seam + ";box-shadow:3px 0 7px -4px #38528255" : ""));
    }
    for (let i = 0; i < rows; i++) {
      const row = headers[i];
      const edge = i+1 === rows ? "border-bottom-color:" + seam + ";box-shadow:0 3px 7px -4px #38528255" : "";
      css += rule(row + " > :is(th,td)", "z-index:3;" + tint + edge);
      css += rule(row + " > :nth-child(n+" + (cols+1) + ")", "position:relative");
      if (cols) css += rule(row + " > :nth-child(-n+" + cols + ")", "z-index:4;background-color:var(--ink-cell-fill,#f0f4fa)");
    }
    p.bounds = {rows, cols, height:size.top[rows], width:size.left[cols]};
    if (p.style.textContent !== css) {
      p.style.textContent = css;
      p.offset = 0;
    }
    p.key = readingFingerprint(table.rows[0]);
    p.index = tables.indexOf(table);
    const observed = new Set([table]);
    for (let i = 0; i < Math.min(p.rows, rows+1); i++) observed.add(table.rows[i]);
    const cells = table.rows[0].cells;
    for (let i = 0; i < Math.min(p.cols, cols+1, cells.length); i++) observed.add(cells[i]);
    for (const node of p.observed) if (!observed.has(node)) resize.unobserve(node);
    for (const node of observed) if (!p.observed.has(node)) resize.observe(node);
    p.observed = observed;
  }

  function highlight() {
    const selection = getSelection(), node = selection.focusNode;
    const cell = (node?.nodeType === 1 ? node : node?.parentElement)?.closest("td,th");
    const p = pins.get(tableOf(cell));
    let css = "";
    if (p?.bounds && selection.isCollapsed && body.contains(cell) && !editor.vditor.wysiwyg.popover.hasAttribute("data-table-axis-selected")) {
      const table = tableOf(cell), {rows, cols} = p.bounds;
      const labels = [];
      for (let i = 0; i < rows; i++) labels.push(editorSelectorFor(table.rows[i]) + " > :nth-child(" + (cell.cellIndex+1) + ")");
      if (cols) labels.push(editorSelectorFor(cell.parentElement) + " > :nth-child(-n+" + cols + ")");
      if (labels.length) {
        const color = "background-color:var(--ink-cell-fill,#e8efff)";
        css = labels.join(",") + "{" + color + "}" + editorSelectorFor(cell) +
          "{" + color + ";outline:2px solid #5480e0;outline-offset:-2px}";
      }
    }
    if (trace.textContent !== css) trace.textContent = css;
  }

  function controls() {
    if (!current) return;
    const p = pins.get(current), {rows, cols} = p?.bounds || {};
    const parts = [rows && rows + " 行", cols && cols + " 列"].filter(Boolean);
    const label = parts.length ? "已冻结 " + parts.join(" · ") : "冻结行列";
    const text = summary.querySelector("span");
    if (text.textContent !== label) text.textContent = label;
    summary.classList.toggle("active", !!parts.length);
    if (panel.hidden) return;
    const max = measure(current);
    for (const step of panel.querySelectorAll(".freeze-step")) {
      const axis = step.dataset.axis, count = p?.bounds?.[axis] || 0;
      step.querySelector("output").value = count + (axis === "rows" ? " 行" : " 列");
      step.firstElementChild.disabled = !count;
      step.lastElementChild.disabled = count >= max[axis];
    }
    panel.querySelector('[data-action="clear"]').disabled = !p;
  }
  function close() {
    if (panel.hidden) return;
    panel.hidden = true;
    anchor?.setAttribute("aria-expanded", "false");
    if (panel.contains(document.activeElement)) (anchor || summary).focus({preventScroll:true});
    anchor = null;
  }
  function open(table, button, point) {
    const toggle = !panel.hidden && button === anchor;
    close();
    if (toggle || !tables.includes(table)) return;
    current = table;
    anchor = button;
    button?.setAttribute("aria-expanded", "true");
    panel.hidden = false;
    controls();
    const rect = button?.getBoundingClientRect();
    const x = point ? point.clientX + 8 : rect.right - panel.offsetWidth;
    const y = point ? point.clientY + 6 : button === summary ? rect.top - panel.offsetHeight - 8 : rect.bottom + 6;
    panel.style.left = Math.max(8, Math.min(x, innerWidth - panel.offsetWidth - 10)) + "px";
    panel.style.top = Math.max(8, Math.min(y, innerHeight - panel.offsetHeight - 36)) + "px";
    if (document.activeElement === button) panel.querySelector("button").focus({preventScroll:true});
  }
  panel.onmousedown = e => e.preventDefault();
  panel.onclick = e => {
    const button = e.target.closest("button");
    if (!button || button.disabled || !current) return;
    if (button.dataset.step) {
      const p = pins.get(current), axis = button.parentElement.dataset.axis;
      const counts = {rows:p?.rows || 0, cols:p?.cols || 0};
      counts[axis] = (p?.bounds?.[axis] || 0) + Number(button.dataset.step);
      put(current, counts.rows, counts.cols);
    } else {
      if (button.dataset.action === "clear") put(current, 0, 0);
      close();
    }
    refresh();
    save();
  };
  document.addEventListener("pointerdown", e => {
    if (!e.target.closest("#freeze-panel,.freeze-control")) close();
  }, true);
  window.addEventListener("keydown", e => {
    if (e.key === "Escape" && !panel.hidden) {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    }
  }, true);
  body.addEventListener("contextmenu", e => {
    const table = tableOf(e.target);
    if (!table || e.defaultPrevented || e.target.closest("a,img") || !getSelection().isCollapsed) return;
    e.preventDefault();
    open(table, null, e);
  });

  // Never cover text above the grid. The status-bar control stays available
  // even if the preceding line is full or the table starts above the viewport.
  function hasSpace(table, rect, width) {
    const prev = table.previousElementSibling;
    if (!prev || prev.getBoundingClientRect().bottom <= rect.top - 34) return true;
    if (!prev.matches("p,h1,h2,h3,h4,h5,h6")) return false;
    const range = document.createRange();
    range.selectNodeContents(prev);
    return !Array.from(range.getClientRects()).some(r => r.right > rect.right - width - 6 && r.bottom > rect.top - 34);
  }
  function draw() {
    frame = 0;
    if (!visible.size && !current) return;
    const vp = body.getBoundingClientRect();
    let best = -1, choice, rect;
    for (const table of visible) {
      const box = table.getBoundingClientRect();
      const area = Math.min(box.bottom, vp.bottom) - Math.max(box.top, vp.top);
      if (area <= 0 || !box.width) continue;
      const p = pins.get(table);
      if (p?.bounds?.rows) {
        const y = Math.max(0, Math.min(vp.top + body.clientTop - box.top, table.clientHeight - p.bounds.height));
        if (p.offset !== y) {
          p.style.sheet.cssRules[0].style.transform = "translateY(" + y + "px)";
          p.offset = y;
        }
      }
      const score = table === hover ? Infinity : area;
      if (score > best) { best = score; choice = table; rect = box; }
    }
    if (!panel.hidden && current !== choice) {
      if (visible.has(current)) return;
      close();
    }
    current = choice;
    summary.hidden = !choice;
    if (choice && rect.top >= vp.top + 34 && hasSpace(choice, rect, 110)) {
      topButton.hidden = false;
      topButton.style.top = (rect.top - 33) + "px";
      topButton.style.left = (rect.right - topButton.offsetWidth) + "px";
    } else topButton.hidden = true;
    controls();
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function refresh() {
    for (const [table,p] of pins) if (body.contains(table) && table.rows.length) layout(table,p);
    highlight();
    schedule();
  }
  const intersection = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting && tables.includes(entry.target)) visible.add(entry.target);
      else visible.delete(entry.target);
    }
    schedule();
  }, {root:body});
  const resize = new ResizeObserver(refresh);
  resize.observe(body);
  function scan() {
    dirty = false;
    const old = new Set(tables);
    tables = Array.from(body.querySelectorAll("table[data-block]")).filter(t => t.rows.length);
    const next = new Set(tables);
    const missing = [];
    for (const table of old) {
      if (next.has(table)) continue;
      intersection.unobserve(table);
      visible.delete(table);
      if (table === current) close();
      const p = pins.get(table);
      if (p) {
        missing.push([p.index, p.key, p.rows, p.cols]);
        put(table, 0, 0);
      }
    }
    for (const table of tables) if (!old.has(table)) intersection.observe(table);
    if (missing.length) restore(missing);
  }
  // Structural operations can replace a table or shift the :nth-child path.
  // Rebuild only after relevant mutations, never on every keystroke/scroll.
  const mutations = new MutationObserver(changes => {
    if (dirty || !changes.some(c => {
      if (c.type === "characterData") return pins.size && c.target.parentElement?.closest("thead");
      return c.target === body || c.target.closest?.("table[data-block]") ||
        [...c.addedNodes,...c.removedNodes].some(n => n.nodeType === 1 && (n.matches("table") || n.querySelector("table")));
    })) return;
    dirty = true;
    requestAnimationFrame(() => {
      if (!dirty) return;
      scan();
      refresh();
      // Editing a heading can produce a long burst of character changes.
      // Persist the new fingerprint once, without a disk write per key.
      if (pins.size || lastSaved) {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(save, 320);
      }
    });
  });
  mutations.observe(body, {childList:true, subtree:true, characterData:true});
  body.addEventListener("scroll", () => { hover = null; if (anchor !== summary) close(); schedule(); }, {passive:true});
  body.addEventListener("pointerover", e => {
    const table = tableOf(e.target);
    if (table && hover !== table && panel.hidden) { hover = table; schedule(); }
  });
  document.addEventListener("selectionchange", highlight);
  window.addEventListener("resize", close);
  window.addEventListener("blur", close);
  return {
    load(value) {
      clearTimeout(saveTimer);
      close();
      for (const table of pins.keys()) put(table, 0, 0);
      hover = null;
      scan();
      try { if (value) restore(JSON.parse(value)); } catch { /* Ignore invalid local preferences. */ }
      refresh();
      lastSaved = snapshot();
    },
    snapshot,
    save,
    insets:table => pins.get(table)?.bounds
  };
}
