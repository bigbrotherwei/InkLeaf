"use strict";

const commonCodeLanguages = [
  ["c", "C", "h"], ["cpp", "C++", "c++ cxx hpp cc"], ["python", "Python", "py"], ["javascript", "JavaScript", "js jsx"],
  ["go", "Go", "golang"], ["rust", "Rust", "rs"], ["bash", "Shell", "sh shell zsh"],
  ["yaml", "YAML", "yml"], ["xml", "XML"], ["json", "JSON"],
  ["protobuf", "Protobuf", "proto proto2 proto3"], ["ini", "INI"], ["php", "PHP"]
].map(languageOption);

const codeLanguages = commonCodeLanguages.concat([
  ["", "纯文本", "text plaintext txt"], ["typescript", "TypeScript", "ts tsx"], ["java", "Java"],
  ["csharp", "C#", "c# cs"], ["swift", "Swift"], ["sql", "SQL"],
  ["html", "HTML", "xhtml"], ["css", "CSS"], ["markdown", "Markdown", "md"]
].map(languageOption));

const diagramTypes = [
  ["mermaid", "Mermaid", "mmd"], ["flowchart", "Flowchart.js", "flowchart.js"],
  ["wavedrom", "WaveDrom"], ["echarts", "ECharts"], ["mindmap", "Mindmap"],
  ["markmap", "Markmap"], ["abc", "ABC", "abcjs"]
].map(languageOption);
// These fences are also interpreted specially by Vditor. Keep them out
// of the custom code-language path, including their common spellings.
const legacyDiagramTypes = [
  ["graphviz", "Graphviz", "dot"], ["plantuml", "PlantUML", "puml uml"],
  ["smiles", "SMILES", "smiles-drawer"]
].map(languageOption);

function languageOption([id, label, aliases = ""]) {
  return {id, label, names: [id, ...aliases.split(" ").filter(Boolean)]};
}

function languageOf(code) {
  return [...code.classList].find(name => name.startsWith("language-"))?.slice(9) || "";
}

function knownLanguage(id) {
  return codeLanguages.find(language => language.names.includes(id.toLowerCase()));
}

function diagramType(id) {
  const key = id.toLowerCase();
  return diagramTypes.find(type => type.names.includes(key)) || legacyDiagramTypes.find(type => type.names.includes(key));
}

function reservedRenderType(id) {
  return diagramType(id) || id.toLowerCase() === "math";
}

const diagramRenderers = {
  abc: "abcRender", mermaid: "mermaidRender", smiles: "SMILESRender", markmap: "markmapRender",
  flowchart: "flowchartRender", echarts: "chartRender", mindmap: "mindmapRender", plantuml: "plantumlRender",
  graphviz: "graphvizRender", wavedrom: "wavedromRender"
};

function renderCodeHeader(code, menu) {
  const id = languageOf(code);
  const diagram = diagramType(id);
  const language = diagram || knownLanguage(id);
  const label = language?.label || id;
  // Vditor calls this before Highlight.js tokenizes the preview. Map menu
  // aliases such as zsh and shell to Bash here, retaining the author's fence.
  if (!diagram && language?.id && id !== language.id && code.parentElement?.matches("pre.vditor-wysiwyg__preview")) {
    code.classList.replace("language-" + id, "language-" + language.id);
  }
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "code-language-toggle";
  const kind = diagram ? "图表类型" : "代码语言";
  toggle.setAttribute("aria-label", kind + "，" + label);
  toggle.setAttribute("aria-haspopup", "listbox");
  toggle.setAttribute("aria-controls", "code-languages");
  toggle.setAttribute("aria-expanded", "false");
  toggle.dataset.label = label;
  toggle.title = "切换" + kind + "（⌥↩）";
  toggle.innerHTML = inkIcon("disclosure");

  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "code-copy";
  copy.setAttribute("aria-label", "复制");
  copy.innerHTML = contextIcon("copy");
  menu.className = "vditor-copy";
  menu.contentEditable = "false";
  if (id.toLowerCase() === "math") {
    const formula = document.createElement("span");
    formula.className = "formula-label";
    formula.textContent = "公式";
    menu.replaceChildren(formula, copy);
    return;
  }
  menu.replaceChildren(toggle, copy);
  if (diagram) {
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "diagram-edit-toggle";
    edit.innerHTML = '<span>编辑代码</span><span>收起代码</span>';
    copy.before(edit);
  }
}

function prepareCodePreview(block) {
  const source = block.querySelector(":scope > pre.vditor-wysiwyg__pre > code");
  // Earlier async highlighters must finish on their original preview. Reusing
  // its node would tokenize the new language twice or replace a new diagram.
  const previousPreview = block.querySelector(":scope > pre.vditor-wysiwyg__preview");
  const preview = previousPreview.cloneNode(false);
  preview.append(source.cloneNode(true));
  previousPreview.replaceWith(preview);
  preview.dataset.render = "2";
  return preview;
}

function renderPreparedCodePreview(state, preview) {
  const code = preview.firstElementChild, original = languageOf(code);
  const diagram = diagramType(original);
  const id = diagramTypes.includes(diagram) ? diagram.id : original;
  if (id !== original) code.classList.replace("language-" + original, "language-" + id);
  if (id === "math") Vditor.mathRender(preview, {cdn: state.options.cdn, math: state.options.preview.math});
  else if (Object.hasOwn(diagramRenderers, id)) Vditor[diagramRenderers[id]](preview, state.options.cdn, state.options.theme);
  else {
    Vditor.highlightRender(state.options.preview.hljs, preview, state.options.cdn);
    Vditor.codeRender(preview, state.options.preview.hljs);
  }
  preview.dataset.render = "1";
}

function installCodeLanguages(editor, publish) {
  const state = editor.vditor, body = state.wysiwyg.element;
  const blockSelector = '[data-type="code-block"]', previewSelector = 'pre.vditor-wysiwyg__preview';
  const sourceOf = block => block.querySelector(":scope > pre.vditor-wysiwyg__pre > code");
  const popup = document.createElement("div");
  popup.className = "code-language-picker";
  popup.hidden = true;
  popup.innerHTML = '<label class="code-language-search">' + contextIcon("search") + '<input type="search" aria-label="搜索代码语言" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="code-languages" placeholder="搜索或输入语言" spellcheck="false" autocomplete="off"></label><div class="code-language-caption"><span>常用语言</span><button type="button" aria-controls="code-languages" aria-expanded="false">全部语言</button></div><div id="code-languages" role="listbox" aria-label="代码语言"></div>';
  document.body.append(popup);
  const search = popup.querySelector("input"), list = popup.querySelector('[role="listbox"]');
  const caption = popup.querySelector(".code-language-caption span"), more = popup.querySelector(".code-language-caption button");
  let currentBlock, previousRange, options, index, showAll;

  // Diagram renderers use the first preview child for the figure. Keep their
  // controls after it so Vditor can edit and restore these blocks as usual.
  function addHeader(preview) {
    const block = preview.parentElement;
    if (!block?.matches(blockSelector) || preview.dataset.render !== "1") return;
    const source = sourceOf(block);
    if (!source) return;
    const raw = languageOf(source), diagram = diagramType(raw);
    // Vditor only dispatches exact, lowercase renderer IDs. Render a clean
    // preview for aliases while leaving the author's original fence intact.
    const visibleCode = preview.querySelector(":scope > code");
    const limit = !reservedRenderType(raw) && visibleCode ? visibleCode.style.maxHeight : "";
    if (block.style.getPropertyValue("--code-preview-limit") !== limit) {
      block.style.setProperty("--code-preview-limit", limit);
    }
    if (diagramTypes.includes(diagram) && diagram.id !== raw && visibleCode && languageOf(visibleCode) === raw) {
      const fresh = prepareCodePreview(block);
      renderPreparedCodePreview(state, fresh);
      addHeader(fresh);
      return;
    }
    if (preview.querySelector(":scope > .vditor-copy")) return;
    const menu = document.createElement("div");
    renderCodeHeader(source, menu);
    preview.append(menu);
  }
  const observer = new MutationObserver(records => {
    for (const {target, addedNodes} of records) {
      if (target.matches?.(previewSelector)) addHeader(target);
      for (const node of addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE || !node.matches("div,li,blockquote,ol,ul,pre")) continue;
        if (node.matches(previewSelector)) addHeader(node);
        else node.querySelectorAll(previewSelector).forEach(addHeader);
      }
    }
    if (currentBlock && !currentBlock.isConnected) close();
  });
  observer.observe(body, {childList: true, subtree: true});
  body.querySelectorAll(previewSelector).forEach(addHeader);

  function activate(next, scroll = true) {
    index = next;
    for (const [i, row] of [...list.children].entries()) row.toggleAttribute("data-active", i === index);
    const active = list.children[index];
    if (active) {
      search.setAttribute("aria-activedescendant", active.id);
      if (scroll) {
        const item = active.getBoundingClientRect(), frame = list.getBoundingClientRect();
        if (item.top < frame.top) list.scrollTop -= frame.top - item.top;
        else if (item.bottom > frame.bottom) list.scrollTop += item.bottom - frame.bottom;
      }
    } else search.removeAttribute("aria-activedescendant");
  }

  function filter() {
    const query = search.value.trim(), key = query.toLowerCase();
    const sourceId = languageOf(sourceOf(currentBlock));
    const diagram = diagramType(sourceId);
    const saved = diagram || knownLanguage(sourceId);
    const current = saved?.id ?? sourceId;
    const languages = key || showAll ? codeLanguages : commonCodeLanguages;
    const candidates = [...(diagram ? diagramTypes : languages)];
    if (saved && !candidates.includes(saved)) candidates.push(saved);
    if (sourceId && !saved && !reservedRenderType(sourceId)) candidates.push({id: sourceId, label: sourceId, names: [sourceId]});
    options = candidates.filter(({label, names}) =>
      label.toLowerCase().includes(key) || names.some(name => name.toLowerCase().includes(key)));
    const exact = options.find(option => option.names.includes(key) || option.label.toLowerCase() === key);
    if (key && !diagram && !reservedRenderType(key) && !exact && /^[\p{L}\p{N}][\p{L}\p{N}_.+#-]*$/u.test(query)) {
      options.push({id: query, label: query, custom: true});
    }
    const split = !query && options.length > 1;
    list.toggleAttribute("data-columns", split);
    const name = diagram ? "图表类型" : "代码语言";
    list.setAttribute("aria-label", name);
    search.setAttribute("aria-label", "搜索" + name);
    search.placeholder = diagram ? "搜索图表类型" : "搜索或输入语言";
    caption.textContent = query ? "搜索结果" : diagram ? "图表类型" : showAll ? "全部语言" : "常用语言";
    more.hidden = !!query || !!diagram;
    more.textContent = showAll ? "仅看常用" : "全部语言";
    more.setAttribute("aria-expanded", String(showAll));
    list.replaceChildren(...options.map(({id, label, custom}, i) => {
      const row = document.createElement("div");
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(id === current));
      row.id = "code-lang-" + i;
      row.dataset.index = String(i);
      row.textContent = label;
      if (custom) {
        const detail = document.createElement("small");
        detail.textContent = "自定义";
        row.append(detail);
      }
      if (id === current) row.insertAdjacentHTML("beforeend", inkIcon("tick"));
      return row;
    }));
    if (!options.length) {
      const empty = document.createElement("div");
      empty.className = "code-language-empty";
      empty.textContent = diagram ? "没有匹配的图表类型" : "没有匹配的语言";
      list.append(empty);
    }
    list.scrollTop = 0;
    activate(key && exact ? options.indexOf(exact) : options.length ? 0 : -1);
  }

  function position() {
    const rect = currentBlock?.querySelector(".code-language-toggle")?.getBoundingClientRect();
    if (!rect || popup.hidden) return;
    const viewport = body.closest(".vditor-wysiwyg").getBoundingClientRect();
    if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) { close(); return; }
    const roomBelow = Math.min(innerHeight, viewport.bottom) - rect.bottom - 10;
    const roomAbove = rect.top - Math.max(0, viewport.top) - 10;
    const chromeHeight = popup.offsetHeight - list.offsetHeight;
    const wantedHeight = chromeHeight + Math.min(list.scrollHeight, parseFloat(getComputedStyle(list).maxHeight));
    const above = roomBelow < wantedHeight && roomAbove > roomBelow;
    popup.toggleAttribute("data-above", above);
    popup.style.maxHeight = Math.max(0, above ? roomAbove : roomBelow) + "px";
    popup.style.left = Math.max(6, Math.min(rect.left, innerWidth - popup.offsetWidth - 6)) + "px";
    popup.style.top = (above ? rect.top - popup.offsetHeight - 4 : rect.bottom + 4) + "px";
  }

  function close(focus = false) {
    if (!currentBlock) return;
    const toggle = currentBlock.querySelector(".code-language-toggle");
    toggle?.setAttribute("aria-expanded", "false");
    currentBlock = null;
    popup.hidden = true;
    if (focus && previousRange?.startContainer.isConnected) {
      body.focus({preventScroll: true});
      getSelection().removeAllRanges();
      getSelection().addRange(previousRange);
    } else if (focus) toggle?.focus({preventScroll: true});
    previousRange = null;
  }

  function open(toggle) {
    const block = toggle.closest(blockSelector);
    if (currentBlock === block) { close(true); return; }
    close();
    const scrollTop = body.scrollTop, scrollLeft = body.scrollLeft;
    const selection = getSelection();
    const source = sourceOf(block);
    previousRange = selection.rangeCount && source.contains(selection.anchorNode) && source.contains(selection.focusNode)
      ? selection.getRangeAt(0).cloneRange() : null;
    currentBlock = block;
    toggle.setAttribute("aria-expanded", "true");
    popup.hidden = false;
    search.value = "";
    showAll = false;
    popup.removeAttribute("data-navigating");
    filter();
    position();
    search.focus({preventScroll: true});
    // WKWebView can reveal an old editor caret when focus enters the search
    // field. Preserve the viewport for this focus change only.
    if (body.scrollTop !== scrollTop) body.scrollTop = scrollTop;
    if (body.scrollLeft !== scrollLeft) body.scrollLeft = scrollLeft;
  }

  function choose(i) {
    if (!options[i] || !currentBlock) return;
    const block = currentBlock, range = previousRange, source = sourceOf(block);
    const id = options[i].id, old = languageOf(source);
    close();
    if (range) {
      body.focus({preventScroll: true});
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    } else {
      // Keep the code highlighted when changing the language from reading view.
      body.focus({preventScroll: true});
      const caret = document.createRange();
      caret.setStartBefore(block);
      caret.collapse(true);
      getSelection().removeAllRanges();
      getSelection().addRange(caret);
    }
    if (old === id || diagramType(old)?.id === id ||
        (diagramType(old) ? !diagramType(id) : reservedRenderType(id))) return;
    checkpointPendingEdits(editor);
    clearTimeout(state.wysiwyg.afterRenderTimeoutId);
    if (old) source.classList.remove("language-" + old);
    if (id) source.classList.add("language-" + id);
    if (!diagramType(id)) state.hint.recentLanguage = id;
    const preview = prepareCodePreview(block);
    // Record the clean, renderable preview. Undo/redo invokes the same native
    // highlighters and diagrams used when opening a Markdown file.
    state.undo.addToUndoStack(state);
    renderPreparedCodePreview(state, preview);
    addHeader(preview);
    if (!range) block.querySelector(".code-language-toggle")?.focus({preventScroll: true});
    publish();
  }

  body.addEventListener("mousedown", event => {
    if (event.target.closest(".code-language-toggle")) event.preventDefault();
  }, true);
  body.addEventListener("click", event => {
    const toggle = event.target.closest(".code-language-toggle");
    if (!toggle) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    open(toggle);
  }, true);
  body.addEventListener("keydown", event => {
    const trigger = event.target.closest(".code-language-toggle");
    const shortcut = event.key === "Enter" && event.altKey && !event.metaKey;
    if (!trigger && !shortcut) return;
    const element = getSelection().anchorNode?.parentElement;
    const toggle = trigger || element?.closest(blockSelector)?.querySelector(".code-language-toggle");
    if (toggle && (shortcut || ["Enter", " ", "ArrowDown"].includes(event.key))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      open(toggle);
    }
  }, true);
  search.addEventListener("input", () => { popup.toggleAttribute("data-navigating", !!search.value); filter(); position(); });
  more.addEventListener("click", () => {
    showAll = !showAll;
    filter();
    position();
    search.focus({preventScroll: true});
  });
  search.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key.startsWith("Arrow")) popup.setAttribute("data-navigating", "");
    if (event.key.toLowerCase() === "a" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
      search.select();
    } else if (event.key === "Escape") close(true);
    else if (event.key === "Enter") choose(index);
    else if (event.key === "ArrowDown" && options.length) activate(Math.min(options.length - 1, index + (list.hasAttribute("data-columns") ? 2 : 1)));
    else if (event.key === "ArrowUp" && options.length) activate(Math.max(0, index - (list.hasAttribute("data-columns") ? 2 : 1)));
    else if (list.hasAttribute("data-columns") && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      if (event.key === "ArrowRight" && index % 2 === 0 && index + 1 < options.length) activate(index + 1);
      else if (event.key === "ArrowLeft" && index % 2 === 1) activate(index - 1);
    }
    else if (event.key === "Tab") {
      if (!event.shiftKey && !more.hidden) { more.focus(); event.preventDefault(); }
      else close(true);
      return;
    }
    else return;
    event.preventDefault();
  });
  more.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); close(true); }
    else if (event.key === "Tab") {
      if (event.shiftKey) { event.preventDefault(); search.focus(); }
      else close(true);
    }
  });
  list.addEventListener("mousedown", event => {
    if (event.target.closest('[role="option"]')) event.preventDefault();
  });
  list.addEventListener("pointermove", event => {
    const row = event.target.closest('[role="option"]');
    if (row) {
      popup.setAttribute("data-navigating", "");
      if (Number(row.dataset.index) !== index) activate(Number(row.dataset.index), false);
    }
  });
  list.addEventListener("click", event => {
    const row = event.target.closest('[role="option"]');
    if (row) choose(Number(row.dataset.index));
  });
  document.addEventListener("pointerdown", event => {
    if (!popup.contains(event.target) && !event.target.closest(".code-language-toggle")) close();
  }, true);
  document.addEventListener("scroll", event => { if (!popup.contains(event.target)) position(); }, true);
  window.addEventListener("resize", position);
  return {close};
}
