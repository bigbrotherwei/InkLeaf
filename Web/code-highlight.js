"use strict";

// Highlight.js uses nested spans (a function title inside a declaration, for
// example). Both the rendered preview and the live editor use these colors.
const codeTokenGroups = {
  keyword: "keyword doctag template-tag template-variable",
  type: "type built_in name selector-tag selector-pseudo",
  string: "string regexp quote addition",
  number: "number literal symbol bullet",
  comment: "comment code formula",
  title: "title section",
  attr: "attr attribute property selector-attr selector-class selector-id",
  meta: "meta deletion",
  variable: "variable operator link"
};

function installCodeHighlighting(editor) {
  const body = editor.vditor.wysiwyg.element;
  installCodeLineNumbers(body);
  const sourceSelector = '[data-type="code-block"] > .vditor-wysiwyg__pre > code';
  const scopes = new Map(), rules = [];
  for (const [group, names] of Object.entries(codeTokenGroups)) {
    const selectors = names.split(" ").map(name => {
      scopes.set("hljs-" + name, group);
      return "#editor .vditor-wysiwyg__preview code .hljs-" + name;
    });
    const color = "{color:var(--syntax-" + group + ")}";
    rules.push(selectors.join(",") + color, "::highlight(ink-" + group + ")" + color);
  }
  const style = document.createElement("style");
  style.textContent = rules.join("\n");
  document.head.append(style);

  const native = window.Highlight && CSS.highlights && CSS.supports("selector(::highlight(ink-keyword))");
  const fallback = native ? null : createCodeHighlightFallback();
  let active = null, grammar = null, dirty = false, scheduled = false, cached = null;

  // Browser editing may split a text node or temporarily insert <br>/<div>
  // while pasting or composing. Keep offsets in the same UTF-16 coordinates
  // as DOM Range, including visible line breaks that have no text node.
  function sourceText(code) {
    const value = code.querySelector("br,div,p") ? code.innerText : code.textContent;
    const nodes = [], walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let offset = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.length) continue;
      const start = value.indexOf(node.data, offset);
      if (start === -1) continue;
      offset = start + node.length;
      nodes.push({node, start, end: offset});
    }
    return {value, nodes};
  }

  function tokens(value, language) {
    if (cached?.value === value && cached.language === language) return cached.tokens;
    const template = document.createElement("template");
    template.innerHTML = window.hljs.highlight(value, {language, ignoreIllegals: true}).value;
    let offset = 0;
    const result = [];
    function visit(node, scope) {
      if (node.nodeType === Node.TEXT_NODE) {
        const end = offset + node.length;
        if (scope && end > offset) result.push({start: offset, end, scope});
        offset = end;
        return;
      }
      for (const name of node.classList || []) {
        if (name === "hljs-subst") scope = null;
        else if (scopes.has(name)) scope = scopes.get(name);
      }
      for (const child of node.childNodes) visit(child, scope);
    }
    visit(template.content, null);
    cached = {value, language, tokens: result};
    return result;
  }

  function paint(code, runs) {
    if (fallback) { fallback.paint(code, runs); return; }
    const highlights = new Map();
    for (const {node, start, end, scope} of runs) {
      const range = new Range();
      range.setStart(node, start);
      range.setEnd(node, end);
      if (!highlights.has(scope)) highlights.set(scope, new Highlight());
      highlights.get(scope).add(range);
    }
    for (const group of Object.keys(codeTokenGroups)) {
      if (highlights.has(group)) CSS.highlights.set("ink-" + group, highlights.get(group));
      else CSS.highlights.delete("ink-" + group);
    }
  }

  function update() {
    scheduled = false;
    const node = getSelection().focusNode;
    const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    const candidate = element?.closest(sourceSelector) || active;
    const code = candidate?.isConnected && candidate.getClientRects().length ? candidate : null;
    const id = code && languageOf(code);
    const language = id && (knownLanguage(id)?.id ?? id);
    const nextGrammar = language ? window.hljs?.getLanguage(language) : null;
    if (code === active && grammar === nextGrammar && !dirty) return;
    if (code !== active) cached = null;
    dirty = false;
    active = code;
    grammar = nextGrammar;
    if (!grammar) {
      if (fallback) fallback.clear(); else paint(null, []);
      cached = null;
      return;
    }
    const {value, nodes} = sourceText(code);
    const runs = [];
    let index = 0;
    for (const token of tokens(value, language)) {
      while (index < nodes.length && nodes[index].end <= token.start) index++;
      for (let i = index; i < nodes.length && nodes[i].start < token.end; i++) {
        const part = nodes[i];
        runs.push({node: part.node, start: Math.max(0, token.start - part.start),
          end: Math.min(part.end, token.end) - part.start, scope: token.scope});
      }
    }
    paint(code, runs);
  }

  function schedule() {
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(update);
    }
  }
  // Vditor restores/replaces code nodes on input, undo, and language changes.
  // Decorations never enter those nodes, the undo history, or the saved file.
  new MutationObserver(records => {
    if (active && records.some(record => active.contains(record.target))) dirty = true;
    schedule();
  }).observe(body, {subtree: true, characterData: true, childList: true, attributes: true,
    attributeFilter: ["class", "style"]});
  document.addEventListener("selectionchange", schedule);
  document.addEventListener("load", event => {
    if (event.target.id === "vditorHljsScript" || event.target.id === "vditorHljsThirdScript") {
      dirty = true;
      schedule();
    }
  }, true);
  schedule();
}
