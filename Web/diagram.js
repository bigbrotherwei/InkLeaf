"use strict";

// The packaged renderers load their scripts locally. Their default ECharts
// and WaveDrom adapters evaluate options as JavaScript; accept JSON data
// directly so these diagrams also work in the editor's strict script policy.
function installDiagramRenderers(body) {
  const adapters = Vditor.adapterRender;
  let waveId = 0;
  for (const [language, adapter] of [["echarts", adapters.chartRenderAdapter], ["wavedrom", adapters.wavedromRenderAdapter]]) {
    const read = adapter.getCode;
    adapter.getCode = figure => {
      const preview = figure.parentElement;
      if (!preview?.matches(".vditor-wysiwyg__preview")) return read(figure);
      if (!body.contains(figure) || figure.dataset.processed === "true") return "";
      const text = preview.previousElementSibling?.querySelector("code")?.textContent || "";
      if (!text.trim()) return "";
      try {
        const config = JSON.parse(text);
        figure.replaceChildren();
        if (language === "echarts") window.echarts.init(figure).setOption(config);
        else window.wavedrom.renderWaveElement(waveId++, config, figure, window.wavedrom.waveSkin, false);
        figure.dataset.processed = "true";
      } catch (error) {
        if (language === "echarts") window.echarts.getInstanceByDom(figure)?.dispose();
        figure.className = "vditor-reset--error";
        figure.textContent = (error instanceof SyntaxError ? "图表配置需要有效的 JSON。" : "无法绘制图表。") + error.message;
      }
      return "";
    };
  }

  const charts = new Map();
  const size = new ResizeObserver(entries => {
    for (const {target} of entries) {
      const chart = charts.get(target);
      if (!chart || chart.isDisposed() || !target.clientWidth || !target.clientHeight) continue;
      if (chart.getWidth() !== target.clientWidth || chart.getHeight() !== target.clientHeight) chart.resize();
    }
  });
  function observe(element) {
    const chart = window.echarts?.getInstanceByDom(element);
    if (!chart || charts.has(element) || !body.contains(element)) return;
    charts.set(element, chart);
    size.observe(element);
  }
  function chartsIn(node, visit) {
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.hasAttribute("_echarts_instance_")) visit(node);
    node.querySelectorAll("[_echarts_instance_]").forEach(visit);
  }
  new MutationObserver(records => {
    for (const {type, target, addedNodes, removedNodes} of records) {
      if (type === "attributes") observe(target);
      for (const node of addedNodes) chartsIn(node, observe);
      for (const node of removedNodes) chartsIn(node, element => {
        if (!charts.has(element) || body.contains(element)) return;
        size.unobserve(element);
        charts.get(element).dispose();
        charts.delete(element);
      });
    }
  }).observe(body, {subtree:true, childList:true, attributes:true, attributeFilter:["_echarts_instance_"]});
}

function setDiagramEditing(editor, preview, editing) {
  const wysiwyg = editor.vditor.wysiwyg, body = wysiwyg.element;
  if (!preview || !body.contains(preview)) return;
  const block = preview.parentElement, source = preview.previousElementSibling;
  const code = source?.firstElementChild;
  if (!code) return;

  // A reader may be thousands of pixels into a file with no editor selection.
  // Vditor's generic preview click focuses at the document start in that case.
  const blockTop = block.getBoundingClientRect().top, scrollLeft = body.scrollLeft;
  const range = document.createRange();
  if (editing) {
    window.ink.folds.reveal(code);
    // Vditor closes other sources when it updates its toolbar. Collapse them
    // here so any height change above this diagram is accounted for now.
    for (const other of body.querySelectorAll("pre.vditor-wysiwyg__pre")) {
      if (other !== source && other.style.display !== "none") other.style.display = "none";
    }
    source.style.display = "block";
    if (!code.firstChild) code.append(document.createTextNode(""));
    range.setStart(code.firstChild, 0);
  } else {
    const next = block.nextElementSibling;
    if (next?.matches("p")) range.selectNodeContents(next);
    else range.setStartAfter(block);
    source.style.display = "none";
  }
  range.collapse(true);
  wysiwyg.range = range.cloneRange();
  body.focus({preventScroll:true});
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  body.dispatchEvent(new KeyboardEvent("keyup", {key:"Unidentified", bubbles:true}));

  // Preserve this diagram's position through the synchronous layout change.
  // No scheduled restores: subsequent typing or scrolling belongs to the reader.
  const shift = block.getBoundingClientRect().top - blockTop;
  if (Math.abs(shift) > 0.5) body.scrollTop += shift;
  if (body.scrollLeft !== scrollLeft) body.scrollLeft = scrollLeft;
}

// Dagre can give an outgoing transition and a self-loop the same caption
// position. Move only overlapping captions; keep both paths and nodes intact.
function installDiagramLayout(editor) {
  const body = editor.vditor.wysiwyg.element;
  installDiagramRenderers(body);
  const editButton = ".diagram-edit-toggle";
  body.addEventListener("mousedown", event => {
    if (event.target.closest?.(editButton)) event.preventDefault();
  }, true);
  body.addEventListener("click", event => {
    const toggle = event.target.closest?.(editButton);
    if (!toggle) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const preview = toggle.closest(".vditor-wysiwyg__preview");
    setDiagramEditing(editor, preview, !preview.previousElementSibling.getClientRects().length);
  }, true);

  const selector = '.language-mermaid > svg:is([aria-roledescription="stateDiagram"],[aria-roledescription^="flowchart"])';
  const sheet = document.createElement("style");
  document.head.append(sheet);
  const cache = new WeakMap();
  let scheduled = false;

  function layout(svg) {
    const bounds = svg.getBoundingClientRect(), matrix = svg.getScreenCTM();
    if (!bounds.width || !matrix?.a) return "";
    const gap = 6 * matrix.a;
    const nodes = [...svg.querySelectorAll(".nodes > .node")].map(el => el.getBoundingClientRect());
    const labels = [...svg.querySelectorAll(".edgeLabels > .edgeLabel > .label[data-id]")].map(el => ({
      id: el.dataset.id, box: el.getBoundingClientRect(), dx: 0, dy: 0
    })).filter(item => item.box.width && item.box.height);
    const overlaps = (a, b) => a.left < b.right + gap && a.right > b.left - gap &&
      a.top < b.bottom + gap && a.bottom > b.top - gap;
    const inside = box => box.left >= bounds.left && box.right <= bounds.right &&
      box.top >= bounds.top && box.bottom <= bounds.bottom;
    const shifted = (box, dx, dy) => new DOMRect(box.x + dx, box.y + dy, box.width, box.height);

    for (let i = 0; i < labels.length; i++) {
      const a = labels[i];
      for (let j = i + 1; j < labels.length; j++) {
        const b = labels[j];
        if (!overlaps(a.box, b.box)) continue;
        // Try the smaller displacement first. Distribute it around the two
        // original anchors so the text still sits next to its own arrow.
        const x = a.box.left + a.box.right <= b.box.left + b.box.right ?
          (a.box.right + gap - b.box.left) / 2 : -(b.box.right + gap - a.box.left) / 2;
        const y = a.box.top + a.box.bottom <= b.box.top + b.box.bottom ?
          (a.box.bottom + gap - b.box.top) / 2 : -(b.box.bottom + gap - a.box.top) / 2;
        const moves = Math.abs(x) < Math.abs(y) ? [[x, 0], [0, y]] : [[0, y], [x, 0]];
        const obstacles = nodes.concat(labels.filter(l => l !== a && l !== b).map(l => l.box));
        for (const [dx, dy] of moves) {
          const first = shifted(a.box, -dx, -dy), second = shifted(b.box, dx, dy);
          if (!inside(first) || !inside(second) || obstacles.some(box => overlaps(box, first) || overlaps(box, second))) continue;
          a.box = first; b.box = second;
          a.dx -= dx; a.dy -= dy; b.dx += dx; b.dy += dy;
          break;
        }
      }
    }
    return labels.filter(l => l.dx || l.dy).map(l =>
      "#" + CSS.escape(svg.id) + " .edgeLabels .label[data-id=" + CSS.escape(l.id) + "]{translate:" +
      (l.dx / matrix.a) + "px " + (l.dy / matrix.d) + "px}").join("\n");
  }

  function refresh() {
    scheduled = false;
    const charts = [...body.querySelectorAll(selector)];
    const newCharts = charts.filter(svg => !cache.has(svg) && svg.getBoundingClientRect().width && svg.querySelector(".edgeLabels"));
    if (newCharts.length) {
      // Undo can restore a new SVG element with the previous drawing's ID.
      // Measure its original positions before restoring layout corrections.
      sheet.textContent = "";
      for (const svg of newCharts) cache.set(svg, layout(svg));
    }
    const rules = charts.map(svg => cache.get(svg)).filter(Boolean).join("\n");
    if (sheet.textContent !== rules) sheet.textContent = rules;
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(refresh);
  }
  // Rendering, undo, and opening a document can all replace the chart.
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes" && record.target.matches("pre.vditor-wysiwyg__pre, pre.vditor-wysiwyg__preview") &&
          record.target.parentElement?.querySelector(selector)) { schedule(); return; }
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.matches(selector) || node.querySelector(selector)) { schedule(); return; }
      }
    }
  }).observe(body, {childList: true, subtree: true, attributes: true, attributeFilter: ["style"]});
  schedule();
}
