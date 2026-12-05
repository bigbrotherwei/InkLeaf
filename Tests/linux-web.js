// Executed inside the installed GTK application's WebView after opening the smoke fixture.
(() => {
  const failures = [];
  const check = (condition, label) => { if (!condition) failures.push(label); };
  const capabilities = {
    hasSelector: CSS.supports("selector(:has(> button))"),
    containerQueries: CSS.supports("container-type", "inline-size"),
    nativeDialog: typeof HTMLDialogElement === "function" && typeof HTMLDialogElement.prototype.showModal === "function",
    jsBuiltins: typeof Object.hasOwn === "function" && typeof Array.prototype.at === "function" &&
      typeof String.prototype.replaceAll === "function"
  };
  const area = document.querySelector(".vditor-wysiwyg > .vditor-reset");
  const diagram = area.querySelector(".diagram-edit-toggle").closest('[data-type="code-block"]');
  const toolbar = diagram.querySelector(".vditor-copy");
  const svg = diagram.querySelector(".language-mermaid > svg");
  function chartMetrics() {
    const dimensions = el => {
      const box = el.getBoundingClientRect(), css = getComputedStyle(el);
      return [el.tagName, Math.round(box.width), Math.round(box.height), css.display, css.visibility, css.width, css.maxWidth];
    };
    const rendered = svg.getBBox();
    return {error:svg.parentElement.querySelector("small")?.textContent, text:svg.textContent.slice(-240),
      width:svg.getAttribute("width"),height:svg.getAttribute("height"),style:svg.getAttribute("style"),
      viewBox:svg.getAttribute("viewBox"),nodes:svg.querySelectorAll(".node").length,contentWidth:rendered.width,
      errorText: svg.parentElement.querySelector("small")?.innerText,
      svgSnippet: svg.outerHTML.slice(0,480), parentText: svg.parentElement.innerText.slice(-480),
      ancestry:[svg, svg.parentElement, svg.closest("pre"), diagram].map(dimensions)};
  }
  const beforeResize = chartMetrics();
  let compactDiagram;
  const originalWidth = diagram.style.width;
  const top = area.scrollTop;
  try {
    diagram.style.width = "172px";
    const bar = toolbar.getBoundingClientRect();
    const type = toolbar.querySelector(".code-language-toggle").getBoundingClientRect();
    const edit = toolbar.querySelector(".diagram-edit-toggle").getBoundingClientRect();
    const copy = toolbar.querySelector(".code-copy").getBoundingClientRect();
    check(type.width > 0 && edit.left >= type.right - 1 && edit.left - type.right <= 12 &&
      copy.left >= edit.right - 1 && copy.right <= bar.right + 1, "compact diagram header");
    compactDiagram = chartMetrics();
    const bounds = svg.getBoundingClientRect();
    check(bounds.width > 0 && bounds.height > 0 && svg.querySelectorAll(".node").length === 2 && svg.querySelector(".edgePaths path"), "Mermaid nodes, edge and visible SVG");
  } finally {
    diagram.style.width = originalWidth;
  }

  const table = area.querySelector("table");
  table.scrollIntoView({block:"center"});
  const start = table.rows[0].cells[0], end = table.rows[1].cells[1];
  function center(cell) {
    const box = cell.getBoundingClientRect();
    return {clientX: (box.left + box.right) / 2, clientY: (box.top + box.bottom) / 2};
  }
  const a = center(start), b = center(end);
  check(a.clientX < b.clientX && a.clientY < b.clientY &&
    Math.abs(start.getBoundingClientRect().right - end.getBoundingClientRect().left) <= 2, "table columns align");
  const mouse = (target, type, point, buttons) => target.dispatchEvent(new MouseEvent(type,
    {bubbles:true, cancelable:true, button:0, buttons, ...point}));
  try {
    mouse(start, "mousedown", a, 1);
    mouse(end, "mousemove", b, 1);
    mouse(end, "mouseup", b, 0);
    const menu = document.querySelector('.table-axis-menu[data-axis="rect"]');
    const box = menu && menu.getBoundingClientRect();
    check(tableSelection.cells().length === 4 && getSelection().isCollapsed, "2 × 2 cell selection");
    check(box && box.width > 0 && box.height > 0 &&
      Math.hypot(Math.max(0, box.left - b.clientX, b.clientX - box.right),
        Math.max(0, box.top - b.clientY, b.clientY - box.bottom)) <= 20, "table controls near drag release");
  } finally {
    tableSelection.reset();
    area.scrollTop = top;
  }
  return {capabilities, failures, ...(failures.length ? {beforeResize, compactDiagram} : {})};
})()
