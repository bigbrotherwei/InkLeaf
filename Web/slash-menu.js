"use strict";

function installSlashMenu(editor, publish) {
  const state = editor.vditor, body = state.wysiwyg.element;
  const menu = document.getElementById("slash-menu");
  const commands = [
    ["local-image", "图片", "本地图片 image photo picture tupian"],
    ["link", "链接", "网址 link url lianjie"],
    ["table", "表格", "table biaoge"],
    ["code", "代码块", "code block daima"],
    ["diagram", "流程图", "图表 diagram flowchart mermaid liuchengtu"],
    ["quote", "引用", "quote blockquote yinyong"],
    ["list", "无序列表", "list bullet wuxu liebiao"],
    ["ordered-list", "有序列表", "ordered numbered youxu liebiao"],
    ["check", "任务列表", "清单 待办 task checklist todo renwu"],
    ["line", "分隔线", "divider horizontal rule line fengexian"]
  ];
  const literal = 'pre:not([contenteditable=true]),code,kbd,samp,a,svg,math,.vditor-wysiwyg__block,[contenteditable=false],[data-type=html-inline],[data-type=math-inline]';
  let session = null, selected = 0, results = [], updating = false;
  let ime = false, inputTimer, pendingOpen = false;

  function close() {
    clearTimeout(inputTimer);
    pendingOpen = false;
    session = null;
    menu.hidden = true;
    body.removeAttribute("aria-activedescendant");
    body.removeAttribute("aria-controls");
  }

  // Resolve against the live caret because Vditor may replace an inline node
  // between keystrokes and Chinese input can span several text nodes.
  function token() {
    const sel = getSelection();
    if (!sel.rangeCount || !sel.isCollapsed || !body.contains(sel.focusNode)) return null;
    const node = sel.focusNode;
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (element.closest(literal)) return null;
    const block = element.closest("p,h1,h2,h3,h4,h5,h6,li,td,th");
    if (!block || !body.contains(block)) return null;
    const range = sel.getRangeAt(0).cloneRange();
    range.setStart(block, 0);
    const prefix = range.toString();
    const match = /[/／]([\p{L}\p{N}\u200b-]{0,32})$/u.exec(prefix);
    if (!match) return null;

    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let offset = match.index;
    while (walker.nextNode()) {
      if (offset < walker.currentNode.length) break;
      offset -= walker.currentNode.length;
    }
    if (walker.currentNode === block || offset >= walker.currentNode.length) return null;
    const first = walker.currentNode;
    // Within an ASCII word / URL / path the slash is literal. Chinese prose
    // need not insert a space before invoking a command.
    const preceding = prefix.slice(0, match.index).replace(/\u200b+$/, "").slice(-1);
    const afterBreak = offset === 0 && first.previousSibling?.nodeName === "BR";
    if (!afterBreak && preceding && !/[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。；：！？、（）「」【】]/u.test(preceding)) return null;
    range.setStart(first, offset);
    return {block, start:match.index, range, query:match[1].replaceAll("\u200b", "").toLowerCase()};
  }

  function position() {
    if (!session || menu.hidden) return;
    const caret = getSelection();
    if (!caret.rangeCount) return close();
    const rect = caret.getRangeAt(0).getBoundingClientRect();
    const bounds = body.getBoundingClientRect();
    if (!rect.height || rect.bottom <= bounds.top || rect.top >= bounds.bottom) return close();
    const gap = 5, margin = 7;
    const above = rect.top - margin - gap, below = innerHeight - rect.bottom - margin - gap;
    const needed = Math.min(results.length * 32 + 10, 300);
    const upwards = below < needed && above > below;
    menu.style.maxHeight = Math.max(32, Math.min(300, upwards ? above : below)) + "px";
    menu.style.left = Math.max(margin, Math.min(rect.left, innerWidth - menu.offsetWidth - margin)) + "px";
    menu.style.top = (upwards ? Math.max(margin, rect.top - gap - menu.offsetHeight) : rect.bottom + gap) + "px";
  }

  function highlight(index, scroll) {
    selected = index;
    for (const [i, item] of Array.from(menu.children).entries()) {
      item.setAttribute("aria-selected", String(i === selected));
    }
    const item = menu.children[selected];
    body.setAttribute("aria-activedescendant", item.id);
    if (scroll) item.scrollIntoView({block:"nearest"});
  }

  function refresh(allowOpen) {
    if (ime || (!session && !allowOpen)) return;
    const t = token();
    if (!t || (session && (session.start !== t.start || (session.block.isConnected && session.block !== t.block)) && !allowOpen)) return close();
    if (session?.query === t.query && session.block === t.block && session.start === t.start) {
      session = t;
      position();
      return;
    }
    const inCell = t.block.closest("th,td");
    results = commands.filter(([id, label, aliases]) =>
      (!inCell || id === "link" || id === "local-image") &&
      (label + " " + aliases).includes(t.query));
    session = t;
    if (!results.length) {
      // Keep tracking while typing so Backspace can return to matching items.
      menu.hidden = true;
      body.removeAttribute("aria-activedescendant");
      return;
    }
    menu.replaceChildren(...results.map(([id, label]) => {
      const item = document.createElement("button");
      item.type = "button";
      item.tabIndex = -1;
      item.id = "slash-option-" + id;
      item.dataset.command = id;
      item.setAttribute("role", "option");
      item.innerHTML = inkIcon(id);
      item.append(label);
      return item;
    }));
    menu.hidden = false;
    body.setAttribute("aria-controls", menu.id);
    highlight(0, false);
    position();
  }

  function choose(id) {
    const t = token();
    if (!t || !session || t.start !== session.start || (session.block.isConnected && t.block !== session.block)) return close();
    const button = state.toolbar.elements[id]?.querySelector("button");
    if (!button || button.disabled || button.classList.contains("vditor-menu--disabled")) return close();
    close();
    const sel = getSelection();
    // Keep Vditor and WebKit pointing to the same insertion position before
    // invoking the regular toolbar action (some of these open native dialogs).
    sel.removeAllRanges();
    sel.addRange(t.range);
    document.execCommand("delete");
    if (!sel.rangeCount) return;
    state.wysiwyg.range = sel.getRangeAt(0).cloneRange();
    publish();
    button.click();
  }

  // Native input listeners can run a microtask checkpoint before Vditor has
  // wrapped the first text node or removed the new paragraph's zero-width pad.
  function afterInput(start) {
    if (!session && !pendingOpen && !start) return;
    pendingOpen ||= start;
    clearTimeout(inputTimer);
    inputTimer = setTimeout(() => {
      const open = pendingOpen;
      pendingOpen = false;
      refresh(open);
    }, 0);
  }
  document.addEventListener("input", event => {
    if (!body.contains(event.target)) return;
    if (ime || event.isComposing) return;
    const start = event.inputType === "insertText" && (event.data === "/" || event.data === "／");
    afterInput(start);
  }, true);
  body.addEventListener("compositionstart", () => { ime = true; });
  body.addEventListener("compositionend", event => {
    ime = false;
    const start = event.data === "/" || event.data === "／";
    afterInput(start);
  });
  window.addEventListener("keydown", event => {
    if (!session || ime || event.isComposing || event.keyCode === 229 || !body.contains(event.target)) return;
    if (event.key === "Escape") {
      close();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Tab" || event.metaKey || event.ctrlKey || event.altKey) {
      close();
      return;
    } else if (!menu.hidden && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      highlight((selected + results.length + (event.key === "ArrowDown" ? 1 : -1)) % results.length, true);
    } else if (!menu.hidden && event.key === "Enter") {
      choose(results[selected][0]);
    } else {
      if (event.key === "Enter") close();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  menu.addEventListener("mousedown", event => event.preventDefault());
  menu.addEventListener("pointermove", event => {
    const item = event.target.closest("[data-command]");
    if (item) highlight([...menu.children].indexOf(item), false);
  });
  menu.addEventListener("click", event => {
    const item = event.target.closest("[data-command]");
    if (item) choose(item.dataset.command);
  });
  document.addEventListener("pointerdown", event => { if (!menu.contains(event.target)) close(); }, true);
  body.addEventListener("blur", close);
  // Scrolling the menu itself should never dismiss or reposition it.
  document.addEventListener("scroll", event => {
    if (session && !menu.contains(event.target)) position();
  }, true);
  window.addEventListener("resize", position);
  document.addEventListener("selectionchange", () => {
    if (session && !pendingOpen && !updating) {
      updating = true;
      queueMicrotask(() => { updating = false; refresh(false); });
    }
  });
  return {close};
}
