// Both images have the same file name. Each host creates them inside a
// temporary project tree, one and two levels above the opened document.
async function checkRelativeImages(first, second) {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const path = "maps/%E5%9B%BE%20%231.png";
  const source = "![Coast](../" + path + ")\n\n![Hill][map]\n\n[map]: ../../" + path +
    '\n\n<img src="../' + path + '" width="45" alt="Sized">\n';
  const original = ink.snapshot(), session = ink.session, prefs = ink.tableFreeze.snapshot();
  try {
    ink.load(source, null, session);
    const body = editor.vditor.wysiwyg.element;
    const images = [...body.querySelectorAll("img")];
    check(images.length === 3, "未识别相对路径图片");
    await Promise.all(images.map(i => i.decode()));
    check(images[0].naturalWidth === 1 && images[1].naturalWidth > 1 && images[2].naturalWidth === 1,
      "两级目录中同名的图片混淆");
    const edited = editor.getValue();
    check(!edited.includes(".inkleaf-relative/") && edited.includes("../maps/") && edited.includes("../../maps/"),
      "图片显示地址写入了 Markdown");
    check((await ink.exportDocument("markdown", "Sample", false)) === source, "保留路径时改写了原文");
    const mapped = await ink.exportDocument("html","Sample",false,"../docs/");
    const linked = new DOMParser().parseFromString(mapped,"text/html").querySelector('img[alt="Hill"]');
    check(new URL(linked.getAttribute("src"), "https://example.org/project/out/copy.html").pathname === "/" + path,
      "导出到不同目录时图片位置错误");
    for (const format of ["markdown","html","pdf"]) {
      const value = await ink.exportDocument(format, "Sample", true);
      check(value.includes("data:image/png;base64," + first) && value.includes("data:image/png;base64," + second) &&
        !value.includes(".inkleaf-relative/"), format + " 未嵌入两级目录中的原图");
    }
    for (const invalid of ["../maps/missing.png", "../../maps/note.txt", "../maps/link.png"]) {
      let rejected = false;
      try { await readLocalExportImage(invalid); } catch { rejected = true; }
      check(rejected, "错误地读取了 " + invalid);
    }
    return true;
  } finally {
    ink.load(original,null,session,prefs);
  }
}
