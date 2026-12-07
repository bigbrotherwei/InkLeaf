"use strict";

// Tag candidate image labels in a scratch copy. Lute then tells us which are actual
// images (including reference images), ignoring examples in comments, code and math.
// Only their original source spans are edited in the exported Markdown.
function markdownImageSpans(markdown) {
  const spans = [];
  const starts = /!\[|<img(?=\s)/gi;
  const htmlTag = /<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/iy;
  const attr = /([^\s/=<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  function closeLabel(at) {
    let depth = 1;
    for (let i = at + 1; i < markdown.length; i++) {
      const ch = markdown[i];
      if (ch === "\\") i++;
      else if (ch === "[") depth++;
      else if (ch === "]" && --depth === 0) return i;
      else if (ch === "\n" && /^\r?\n/.test(markdown.slice(i + 1, i + 3))) break;
    }
    return -1;
  }
  function inlineTarget(at) {
    let i = at + 1, depth = 0;
    while (/\s/.test(markdown.charAt(i)) && i < markdown.length) i++;
    let urlStart = i, urlEnd;
    if (markdown[i] === "<") {
      urlStart++;
      for (i++; i < markdown.length && markdown[i] !== ">"; i++) if (markdown[i] === "\\") i++;
      urlEnd = i;
      if (markdown[i++] !== ">") return null;
    } else {
      for (; i < markdown.length; i++) {
        const ch = markdown[i];
        if (ch === "\\") i++;
        else if (ch === "(") depth++;
        else if (ch === ")" && depth-- === 0) return {end:i + 1, urlStart, urlEnd:i};
        else if (/\s/.test(ch)) break;
      }
      urlEnd = i;
    }
    while (i < markdown.length && /\s/.test(markdown[i])) i++;
    if (markdown[i] === ")") return {end:i + 1, urlStart, urlEnd};
    const terminator = {'"':'"', "'":"'", "(":")"}[markdown[i++]];
    if (!terminator) return null;
    while (i < markdown.length && markdown[i] !== terminator) if (markdown[i++] === "\\") i++;
    i++;
    while (i < markdown.length && /\s/.test(markdown[i])) i++;
    return markdown[i] === ")" ? {end:i + 1, urlStart, urlEnd} : null;
  }
  for (let match; (match = starts.exec(markdown));) {
    const start = match.index;
    if (match[0][0] === "<") {
      htmlTag.lastIndex = start;
      const tag = htmlTag.exec(markdown)?.[0];
      if (!tag) continue;
      attr.lastIndex = 4;
      for (let a; (a = attr.exec(tag));) {
        if (a[1].toLowerCase() !== "src") continue;
        const value = a[2] ?? a[3] ?? a[4];
        if (!value) break;
        const valueAt = attr.lastIndex - value.length - (a[4] === undefined ? 1 : 0);
        spans.push({start, end:start + tag.length, srcAt:valueAt, srcLength:value.length});
        break;
      }
      starts.lastIndex = start + tag.length;
      continue;
    }
    const labelEnd = closeLabel(start + 1);
    if (labelEnd < 0) continue;
    const label = markdown.slice(start + 2, labelEnd);
    let end = labelEnd + 1, refInsert, target;
    if (markdown[end] === "(") {
      target = inlineTarget(end);
      if (!target) continue;
      end = target.end;
    } else if (markdown[end] === "[") {
      const refEnd = closeLabel(end);
      if (refEnd < 0) continue;
      if (refEnd === end + 1) refInsert = {at:refEnd, text:label};
      end = refEnd + 1;
    } else refInsert = {at:end, text:"[" + label + "]"};
    spans.push({start, end, label, target, refInsert});
  }
  return spans;
}

async function exportMarkdownImages(markdown, mapURL) {
  const spans = markdownImageSpans(markdown);
  if (!spans.length) return markdown;
  const prefix = "inkexport" + Math.random().toString(36).slice(2) + "-";
  // Insert markers rather than replacing entire candidates. A literal or escaped
  // outer label may contain an actual image. Lute resolves that nesting for us.
  const insertions = [];
  for (const [i, span] of spans.entries()) {
    if (span.srcAt !== undefined) {
      insertions.push({at:span.start + 4, text:' id="' + prefix + i + '"'});
    } else {
      insertions.push({at:span.start + 2, text:prefix + i + ":"});
      if (span.refInsert) insertions.push(span.refInsert);
    }
  }
  insertions.sort((a,b) => a.at - b.at);
  let from = 0;
  const scratch = [];
  for (const {at, text} of insertions) {
    scratch.push(markdown.slice(from, at), text);
    from = at;
  }
  scratch.push(markdown.slice(from));
  const preview = document.createElement("template");
  preview.innerHTML = editor.vditor.lute.Md2HTML(scratch.join(""));
  const updates = new Map();
  await Promise.all([...preview.content.querySelectorAll("img")].map(async img => {
    const index = img.id.startsWith(prefix) ? Number(img.id.slice(prefix.length)) :
      img.alt.startsWith(prefix) ? Number(img.alt.slice(prefix.length).split(":")[0]) : -1;
    const span = spans[index];
    const src = img.getAttribute("src");
    if (!span || !src) return;
    const value = await mapURL(src);
    if (!value || value === src) return;
    const raw = markdown.slice(span.start, span.end);
    let replacement;
    if (span.srcAt !== undefined) {
      const safe = value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/[<>\s]/g, encodeURIComponent);
      replacement = raw.slice(0, span.srcAt) + safe + raw.slice(span.srcAt + span.srcLength);
    } else if (/^data:image\/svg\+xml[;,]/i.test(value)) {
      const image = document.createElement("img");
      image.src = value;
      image.alt = img.alt.replace(new RegExp(prefix + "\\d+:", "g"), "");
      if (img.title) image.title = img.title;
      replacement = image.outerHTML;
    } else {
      const safe = value.replace(/&/g, "&amp;").replace(/[<>\s]/g, encodeURIComponent)
        .replace(/\(/g, "%28").replace(/\)/g, "%29");
      if (span.target) {
        replacement = markdown.slice(span.start, span.target.urlStart) + safe + markdown.slice(span.target.urlEnd, span.end);
      } else {
        const title = img.hasAttribute("title") ? ' "' + img.title.replace(/[\\"]/g, "\\$&") + '"' : "";
        replacement = "![" + span.label + "](" + safe + title + ")";
      }
    }
    updates.set(index, replacement);
  }));
  if (!updates.size) return markdown;
  from = 0;
  const result = [];
  for (const [i, span] of spans.entries()) {
    if (!updates.has(i) || span.start < from) continue;
    result.push(markdown.slice(from, span.start), updates.get(i));
    from = span.end;
  }
  result.push(markdown.slice(from));
  return result.join("");
}
