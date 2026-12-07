// Exercise the same disposable document in the macOS and Linux editor windows.
window.desktopParity = null;
(async () => {
  const ink = window.ink, original = ink.snapshot(), body = editor.vditor.wysiwyg.element;
  const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jDUEAAAAASUVORK5CYII=";
  const markdown = [
    "# 星图手册", "", "## 观测准备", "", "画上 **薄荷星**，带上 [图例](https://example.org/atlas)。", "",
    "> 先核对纸上的色号。", "", "- [x] 取画笔", "", "| 夜幕 | 色号 |", "| --- | ---: |", "| 薄荷星 | 12 |", "",
    "~~~json", "{", '  "label": "薄荷星"', "}", "~~~", "",
    "~~~mermaid", "flowchart LR", "Sky[夜空] --> Page[纸面]", "~~~", "",
    "![像素样张](" + image + ")", ""
  ].join("\n");
  const checks = {};
  try {
    ink.load(markdown);
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline && !(body.querySelector(".language-mermaid svg .edgePaths path") &&
      body.querySelector(".language-json [class*=hljs-]") && body.querySelector('img[alt="像素样张"]')?.naturalWidth)) {
      await new Promise(r => setTimeout(r, 70));
    }
    checks.headings = body.querySelector("h1")?.textContent.includes("星图手册") === true &&
      body.querySelector("h2")?.textContent.includes("观测准备") === true;
    checks.strongAndLink = body.querySelector("strong")?.textContent === "薄荷星" &&
      body.querySelector("a")?.getAttribute("href") === "https://example.org/atlas";
    checks.quoteAndTask = body.querySelector("blockquote")?.textContent.includes("色号") === true &&
      body.querySelector('input[type="checkbox"]')?.checked === true;
    const cells = body.querySelectorAll("tbody td");
    const last = cells[1];
    if (last) {
      const text = document.createRange();
      text.selectNodeContents(last);
      const style = getComputedStyle(last);
      const right = last.getBoundingClientRect().right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
      checks.table = cells.length === 2 && cells[0].textContent === "薄荷星" &&
        last.textContent === "12" && Math.abs(text.getBoundingClientRect().right - right) <= 2;
    } else {
      checks.table = false;
    }
    const code = body.querySelector(".language-json");
    checks.codeLines = !!code && code.textContent.includes('\n  "label": "薄荷星"\n');
    checks.highlight = !!body.querySelector(".language-json [class*=hljs-]");
    const svg = body.querySelector(".language-mermaid svg");
    checks.diagram = svg?.querySelectorAll(".nodes .node").length === 2 &&
      (svg.querySelector(".edgePaths path")?.getTotalLength() || 0) > 0;
    checks.embeddedImage = body.querySelector('img[alt="像素样张"]')?.naturalWidth === 1;
    checks.unchangedSource = ink.snapshot() === markdown;
    ink.find.open(true);
    const find = document.getElementById("document-find");
    for (const [name, value] of [["query", "薄荷星"], ["replacement", "琥珀星"]]) {
      const input = find.querySelector('[name="' + name + '"]');
      input.value = value;
      input.dispatchEvent(new Event("input", {bubbles: true}));
    }
    checks.search = find.querySelector("output").textContent.endsWith("/ 3");
    find.querySelector('[data-find="all"]').click();
    find.querySelector('[data-find="close"]').click();
    const saved = await ink.flush();
    ink.load(saved);
    checks.replaceAndReopen = (saved.match(/琥珀星/g) || []).length === 3 && !saved.includes("薄荷星") &&
      body.querySelector("strong")?.textContent === "琥珀星" && body.querySelector("tbody td")?.textContent === "琥珀星";
  } finally {
    ink.load(original);
  }
  return checks;
})().then(result => { window.desktopParity = result; },
          error => { window.desktopParity = {error: String(error)}; });
true;
