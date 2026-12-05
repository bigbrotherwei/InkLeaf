"use strict";

// Re-render Markdown for the reader, keeping footnotes, folded sections, and lists independent of editor UI.
const exportDocumentCSS = `
*{box-sizing:border-box} html{color-scheme:light} body{margin:0;background:white;color:#28313d;font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif}
article{max-width:880px;margin:auto;padding:48px 32px;overflow-wrap:anywhere} article>:first-child{margin-top:0}
h1,h2,h3,h4,h5,h6{line-height:1.3;color:#17212b;margin:1.5em 0 .55em} p,ul,ol,blockquote,table,pre,figure{margin:0 0 1em}
a{color:#285cab} img,svg{max-width:100%;height:auto} figure{margin-inline:0} blockquote{border-left:3px solid #d3d6da;background:#f5f5f5;padding:.5em 1em} blockquote>:last-child{margin-bottom:0}
table{border-collapse:collapse;max-width:100%} th,td{border:1px solid #cfd5db;padding:.4em .7em} th{text-align:left;background:#f7f8fa}
pre,code{font-family:ui-monospace,Menlo,Consolas,monospace} pre{background:#f5f7fa;border-radius:6px;padding:12px 16px;overflow:auto;font-size:.89em} :not(pre)>code{background:#f2f4f7;padding:.1em .25em}
.hljs-keyword,.hljs-literal,.hljs-selector-tag{color:#ab2759}.hljs-title,.hljs-function,.hljs-section{color:#6847a4}.hljs-string,.hljs-regexp,.hljs-attr{color:#226646}.hljs-number,.hljs-type,.hljs-built_in{color:#1a5d94}.hljs-comment,.hljs-quote{color:#63717b}
input[type=checkbox]{vertical-align:middle;margin:0 .35em 0 0}.vditor-task{list-style:none} hr{border:0;border-top:1px solid #dce0e4}
@page{size:A4} @media print{html,body{margin:0}article{max-width:none;margin:0;padding:0;font-size:10.5pt}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}
pre{white-space:pre-wrap;overflow:visible;overflow-wrap:anywhere} table{table-layout:fixed;width:100%}h1,h2,h3,h4,h5,h6{break-after:avoid}tr,figure,img{break-inside:avoid}thead{display:table-header-group}p{orphans:2;widows:2}figure img{max-height:220mm}}
`;

function sanitizeExportMarkup(root) {
  const elements = new Set("article section aside div span p h1 h2 h3 h4 h5 h6 a b i em strong s del ins u sub sup small kbd mark abbr blockquote pre code ul ol li input table caption colgroup col thead tbody tfoot tr th td figure figcaption details summary dl dt dd img br hr".split(" "));
  for (const el of [...root.querySelectorAll("*")]) {
    const tag = el.localName;
    if (!elements.has(tag) || el.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
        (tag === "input" && el.type !== "checkbox")) { el.remove(); continue; }
    const style = {color:el.style.color, backgroundColor:el.style.backgroundColor, textAlign:el.style.textAlign};
    const language = [...el.classList].find(c => /^language-[\w.+-]+$/.test(c));
    const task = el.classList.contains("vditor-task");
    for (const {name,value} of [...el.attributes]) {
      if (name === "title" || name === "id" || name === "lang" ||
          (tag === "img" && ["src","alt","width","height"].includes(name)) ||
          (tag === "a" && name === "href" && !/[\u0000-\u001f\u007f]/.test(value) &&
           (!/^[a-z][a-z\d+.\-]*:/i.test(value.trim()) || /^(https?:|mailto:|tel:)/i.test(value.trim()))) ||
          (["td","th"].includes(tag) && ["colspan","rowspan","align"].includes(name)) ||
          (tag === "ol" && name === "start") || (tag === "input" && ["checked","type"].includes(name))) continue;
      el.removeAttribute(name);
    }
    if (tag === "input") el.disabled = true;
    if (language) el.classList.add(language);
    if (tag === "li" && task) el.classList.add("vditor-task");
    for (const [name,value] of Object.entries(style)) if (value && !/var\(/i.test(value)) el.style[name] = value;
  }
}

function exportDiagram(source) {
  const image = document.createElement("img");
  if (source.localName === "canvas") {
    image.src = source.toDataURL("image/png");
  } else {
    const svg = source.cloneNode(true);
    // Capture resolved diagram colors and label fonts, including styles from the editor theme.
    const nodes = [source, ...source.querySelectorAll("*")];
    const copies = [svg, ...svg.querySelectorAll("*")];
    const styles = ["fill","stroke","stroke-width","stroke-dasharray","opacity","color","background-color",
      "font-family","font-size","font-weight","font-style","line-height","text-align","white-space","text-anchor","overflow"];
    for (let i=0; i<nodes.length; i++) {
      const el = copies[i];
      if (["script","style","iframe","object","embed","image","img","animate","set","animateTransform"].includes(el.localName)) {el.remove(); continue;}
      const computed = getComputedStyle(nodes[i]);
      for (const {name,value} of [...el.attributes]) {
        if (/^on/i.test(name) || (/href$/i.test(name) && !value.startsWith("#"))) el.removeAttribute(name);
      }
      for (const name of styles) {
        const value = computed.getPropertyValue(name);
        if (value && !value.includes("url(")) el.style.setProperty(name, value);
      }
    }
    const view = source.viewBox.baseVal;
    const bounds = source.getBoundingClientRect();
    const width = view.width || bounds.width, height = view.height || bounds.height;
    if (width && height) {
      svg.setAttribute("width", width); svg.setAttribute("height", height);
    }
    svg.style.removeProperty("max-width");
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  }
  return image;
}

async function exportImageURL(image, liveImages) {
  const src = image.getAttribute("src") || "";
  if (/^data:image\/(?:png|jpeg|gif|webp|avif|bmp|svg\+xml)[;,]/i.test(src)) return src;
  const live = liveImages.find(node => node.getAttribute("src") === src);
  if (!live) return /^https?:\/\//i.test(src) ? src : "";
  let url;
  try { url = new URL(live.currentSrc || live.src, location.href); } catch { return ""; }
  const local = url.protocol === location.protocol && url.host === location.host;
  if (local && !url.pathname.startsWith(new URL(".", location.href).pathname)) return "";
  if (!live.complete) {
    await Promise.race([live.decode().catch(() => {}), new Promise(done => setTimeout(done, 3000))]);
  }
  if (!live.naturalWidth || !live.naturalHeight) return !local && /^https?:$/.test(url.protocol) ? url.href : "";
  if (local) {
    // The host only serves image resources at document URLs. Keep the original bytes for GIF and SVG.
    try {
      const asset = new URL(url);
      asset.searchParams.set("inkleaf-export-image", "1");
      const response = await fetch(asset.href, {credentials:"omit"});
      if (response.ok) {
        const blob = await response.blob();
        if (/^image\/(?:png|jpeg|gif|webp|avif|bmp|svg\+xml)$/i.test(blob.type.split(";")[0])) {
          return await new Promise((resolve,reject) => {
            const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
        }
      }
    } catch { /* Some hosts only support image loading for custom URL schemes. */ }
    // macOS validates the resolved image path in its resource handler, including symbolic links.
    if (window.inkNativeTabHeader === true && location.protocol === "inkdoc:") return "";
  }
  if (live.complete && live.naturalWidth && live.naturalHeight) {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = live.naturalWidth; canvas.height = live.naturalHeight;
      canvas.getContext("2d").drawImage(live, 0, 0);
      const result = canvas.toDataURL();
      if (result.startsWith("data:image/")) return result;
    } catch { /* Cross-origin images retain their original web address. */ }
  }
  return !local && /^https?:$/.test(url.protocol) ? url.href : "";
}

async function createExportHTML(title) {
  const markdown = await window.ink.flush();
  const state = editor.vditor, body = state.wysiwyg.element;
  const page = document.implementation.createHTMLDocument(String(title || "轻页文档"));
  page.documentElement.lang = "zh-CN";
  const charset = page.createElement("meta"); charset.setAttribute("charset","utf-8");
  const policy = page.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "default-src 'none'; img-src data: https: http:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  const style = page.createElement("style"); style.textContent = exportDocumentCSS;
  page.head.prepend(charset,policy); page.head.append(style);
  const template = document.createElement("template");
  template.innerHTML = state.lute.Md2HTML(markdown);
  sanitizeExportMarkup(template.content);
  const article = page.createElement("article");
  article.append(template.content); page.body.append(article);

  const liveImages = [...body.querySelectorAll("img")];
  const resources = new Map();
  await Promise.all([...article.querySelectorAll("img")].map(async image => {
    const key = image.getAttribute("src");
    if (!resources.has(key)) resources.set(key, exportImageURL(image,liveImages));
    const src = await resources.get(key);
    if (src) image.src = src;
    else image.replaceWith(page.createTextNode(image.alt || "图片未加载"));
  }));

  const tables = [...body.querySelectorAll("table[data-block]")];
  [...article.querySelectorAll("table")].forEach((table,i) => {
    const live = tables[i]; if (!live) return;
    for (const row of table.rows) for (const cell of row.cells) {
      const from = live.rows[row.rowIndex]?.cells[cell.cellIndex];
      if (!from) continue;
      if (from.dataset.inkFill) {
        cell.style.backgroundColor = from.dataset.inkFill;
        cell.style.color = from.style.getPropertyValue("--ink-cell-foreground");
      }
      if (from.dataset.inkAlign) cell.style.textAlign = from.dataset.inkAlign;
      if (from.dataset.inkWidth) cell.style.width = from.dataset.inkWidth + "px";
    }
  });

  const diagrams = [...body.querySelectorAll('[data-type="code-block"]')].filter(block =>
    block.querySelector(".vditor-wysiwyg__pre > code") && diagramType(languageOf(block.querySelector(".vditor-wysiwyg__pre > code"))));
  const graphicOf = block => block?.querySelector(".vditor-wysiwyg__preview > [class*='language-'] svg, .vditor-wysiwyg__preview > [class*='language-'] canvas");
  // A freshly opened document can still be loading its local math and diagram renderers.
  const until = performance.now() + 2500;
  while (performance.now() < until && ((article.querySelector(".language-math") && !window.katex) ||
      diagrams.some(block => !graphicOf(block) && !block.querySelector(".vditor-reset--error")))) {
    await new Promise(done => setTimeout(done, 40));
  }
  for (const node of article.querySelectorAll('[class*="language-"]')) {
    if (!article.contains(node)) continue;
    const lang = languageOf(node), text = node.textContent;
    if (lang === "math") {
      if (window.katex) node.innerHTML = window.katex.renderToString(text, {
        output:"mathml", displayMode:node.localName !== "span", throwOnError:false, trust:false
      });
    } else if (diagramType(lang)) {
      const index = diagrams.findIndex(block => diagramType(languageOf(block.querySelector("code")))?.id === diagramType(lang).id &&
        block.querySelector("code").textContent.trim() === text.trim());
      const block = index >= 0 ? diagrams.splice(index,1)[0] : null;
      const target = node.parentElement.localName === "pre" ? node.parentElement : node;
      const graphic = graphicOf(block);
      if (graphic) {
        const figure = page.createElement("figure"), image = exportDiagram(graphic);
        image.alt = diagramType(lang).label + " 图表"; figure.append(image); target.replaceWith(figure);
      } else if (target.localName !== "pre") {
        const fallback = page.createElement("pre"); fallback.textContent = text; target.replaceWith(fallback);
      }
    } else if (node.localName === "code") {
      const language = knownLanguage(lang)?.id || lang;
      if (window.hljs?.getLanguage(language)) node.innerHTML = window.hljs.highlight(text, {language,ignoreIllegals:true}).value;
    }
  }
  return "<!doctype html>\n" + page.documentElement.outerHTML;
}
