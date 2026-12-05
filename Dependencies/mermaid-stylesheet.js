// Older WebKit exposes CSSStyleSheet but does not implement its constructor.
// Mermaid builds its diagram rules synchronously, then serializes them into SVG.
function legacySheet() {
  const style = document.createElement("style");
  style.media = "not all";
  document.head.appendChild(style);
  const sheet = style.sheet;
  queueMicrotask(() => style.remove());
  return sheet;
}
let DiagramStyleSheet = globalThis.CSSStyleSheet;
try {
  new DiagramStyleSheet();
} catch {
  DiagramStyleSheet = legacySheet;
}
export { DiagramStyleSheet as CSSStyleSheet };
