async function testMarkdownImageExport() {
  const source = [
    "# Coast",
    "",
    '![photo](<a.png>   \'one &amp; two\')',
    '![literal ![real](b.png)]',
    '`![incomplete` ![real](c.png) x]',
    '![outer ![inner](unused.png)](d.png)',
    '![map][ref] and [open map][ref]',
    '',
    '[ref]: refs/map.png "Map title"',
    '',
    '<img width="45" SRC = \'e.png\' alt="quoted > value">',
    '',
    '\\![escaped](ignored.png) and `![code](ignored.png)`',
    '',
    '<!-- ![comment](ignored.png) -->',
    '',
    '```markdown',
    '![fence](ignored.png)',
    '```',
    '',
    '![remote](https://example.com/p.png)'
  ].join("\r\n");
  const visited = [];
  const actual = await exportMarkdownImages(source, async src => {
    visited.push(src);
    return src.startsWith("https:") ? src : "../original/" + src;
  });
  const expected = source.replace("<a.png>", "<../original/a.png>")
    .replace("](b.png)", "](../original/b.png)").replace("](c.png)", "](../original/c.png)")
    .replace("](d.png)", "](../original/d.png)").replace("![map][ref]", '![map](../original/refs/map.png "Map title")')
    .replace("SRC = 'e.png'", "SRC = '../original/e.png'");
  if (actual !== expected) throw new Error("Markdown image export changed unrelated source or missed an image: " + actual);
  if (visited.includes("unused.png") || visited.includes("ignored.png")) throw new Error("An example was treated as an image.");
  const unchanged = await exportMarkdownImages(source, async src => src);
  if (unchanged !== source) throw new Error("A no-op image export must reproduce its source exactly.");
  const special = await exportMarkdownImages("![photo](a.png)", async () => "../a　b\tc(1)&x.png");
  if (special !== "![photo](../a%E3%80%80b%09c%281%29&amp;x.png)") throw new Error("Invalid image URL escaping.");
  const svg = await exportMarkdownImages("![outer ![inner](a.png)](map.svg)", async () => "data:image/svg+xml;base64,PHN2Zy8+");
  const element = document.createElement("template");
  element.innerHTML = svg;
  if (element.content.querySelector("img")?.alt !== "outer inner") throw new Error("Exported SVG label contains an internal marker.");
  const shared = document.createElement("template");
  shared.innerHTML = exportMarkup(editor.vditor.lute, svg);
  sanitizeExportMarkup(shared.content);
  if (shared.content.querySelector("img")?.getAttribute("src") !== "data:image/svg+xml;base64,PHN2Zy8+") {
    throw new Error("Re-exporting standalone Markdown to HTML lost its SVG.");
  }
  return true;
}
