// The native test replaces a file on disk and presses the actual toolbar
// button between checks. Keep the lightbox open for both replacements.
(() => {
  const image = editor.vditor.wysiwyg.element.querySelector('img[src*=".png"]');
  const original = ink.snapshot(), width = image.naturalWidth;
  const viewer = document.getElementById("diagram-viewer");
  image.dispatchEvent(new MouseEvent("dblclick", {bubbles:true, detail:2}));
  if (!viewer.open || !width) throw Error("Image preview did not open");
  const canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 240;
  const context = canvas.getContext("2d");
  function sample(color) {
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1];
  }
  function matches(node, color) {
    if (!node.complete || node.naturalWidth !== canvas.width) return false;
    context.clearRect(0, 0, 1, 1);
    context.drawImage(node, 0, 0);
    const [r,g,b] = context.getImageData(0, 0, 1, 1).data;
    return color === "blue" ? b > 240 && r < 15 && g < 15 : r > 240 && b < 15 && g < 15;
  }
  window.imageReloadCheck = {
    ready(color) {
      const copy = viewer.querySelector(".diagram-surface").shadowRoot.querySelector("img");
      return viewer.open && matches(image, color) && matches(copy, color);
    },
    compact() {
      const gap = viewer.getBoundingClientRect().bottom -
        viewer.querySelector(".image-view-footer").getBoundingClientRect().bottom;
      return gap >= 0 && gap <= 2 && viewer.querySelector(".image-dimensions").textContent.includes("720 × 240");
    },
    restored() {
      if (!image.complete || image.naturalWidth !== width || ink.snapshot() !== original) return false;
      viewer.querySelector('[data-view="close"]').click();
      delete window.imageReloadCheck;
      return true;
    }
  };
  return {blue:sample("blue"), red:sample("red")};
})()
