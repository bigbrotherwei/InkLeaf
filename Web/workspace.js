"use strict";

function installWorkspace() {
  const make = (tag, text) => {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    return element;
  };
  const groups = make("dialog");
  groups.id = "tab-groups";
  groups.setAttribute("aria-label", "文档分组");
  groups.innerHTML = `
    <div class="ws-head"><strong>文档分组</strong><button aria-label="关闭">×</button></div>
    <select aria-label="选择分组"></select>
    <input type="text" maxlength="24" aria-label="分组名称" placeholder="分组名称">
    <div class="ws-colors" role="group" aria-label="分组颜色"></div>
    <div class="ws-caption">添加文档</div><div class="ws-pages"></div>
    <div class="ws-foot"><button class="ws-remove">取消分组</button>
    <button class="ws-confirm">完成</button></div>`;
  document.body.append(groups);
  groups.querySelector(".ws-head button").onclick = () => groups.close();
  groups.addEventListener("click", e => {
    const r = groups.getBoundingClientRect();
    if (e.target === groups && (e.clientX < r.left || e.clientX > r.right ||
        e.clientY < r.top || e.clientY > r.bottom)) groups.close();
  });
  function showGroups({tabs, key, x}) {
    const current = tabs.find(t => t.key === key);
    if (!current) return;
    const selector = groups.querySelector("select"), field = groups.querySelector("input");
    const swatches = groups.querySelector(".ws-colors"), pages = groups.querySelector(".ws-pages");
    const done = groups.querySelector(".ws-confirm"), remove = groups.querySelector(".ws-remove");
    const known = new Map(tabs.filter(t => t.group).map(t => [t.group.id, t.group]));
    selector.replaceChildren(new Option("＋  新建分组", ""));
    for (const group of known.values()) selector.add(new Option(group.name, group.id));
    selector.value = current.group?.id || "";
    selector.hidden = !known.size;
    let color;
    const checked = () => [...pages.querySelectorAll("input:checked")].map(box => box.value);
    const validate = () => { done.disabled = !field.value.trim() || !checked().length; };
    function render() {
      const group = known.get(selector.value);
      field.value = group?.name || "新分组";
      color = group?.color ?? known.size % 7;
      remove.hidden = !group;
      swatches.replaceChildren();
      ["橙","蓝","绿","紫","粉","黄","青"].forEach((name, i) => {
        const button = make("button");
        button.setAttribute("aria-label", name + "色");
        button.style.background = ["#ffb166","#87b6ff","#87d7a8","#bca3fa","#f89ebe","#f5d468","#70cdd8"][i];
        button.setAttribute("aria-pressed", i === color);
        button.onclick = () => {
          swatches.children[color].setAttribute("aria-pressed", false);
          color = i;
          button.setAttribute("aria-pressed", true);
        };
        swatches.append(button);
      });
      pages.replaceChildren();
      for (const tab of tabs) {
        const line = make("label"), box = make("input");
        box.type = "checkbox";
        box.value = tab.key;
        box.checked = tab === current || (!!group && tab.group?.id === group.id);
        line.append(box, make("span", tab.title));
        if (tab.group && tab.group.id !== group?.id) line.append(make("small", tab.group.name));
        pages.append(line);
      }
      validate();
    }
    function save(keys) {
      post("tabGroups", {id: selector.value, name: field.value.trim(), color, keys});
      groups.close();
    }
    field.oninput = validate;
    pages.onchange = validate;
    field.onkeydown = e => { if (!e.isComposing && e.key === "Enter" && !done.disabled) done.click(); };
    selector.onchange = render;
    done.onclick = () => save(checked());
    remove.onclick = () => save([]);
    remove.title = "保留文档，只移除分组";
    render();
    groups.style.left = Math.max(8, Math.min(innerWidth - 282, Number(x) || 12)) + "px";
    groups.showModal();
    field.select();
  }

  const banner = make("div");
  banner.id = "external-file";
  banner.hidden = true;
  banner.setAttribute("role", "status");
  banner.innerHTML = '<span>原文件已在其他程序中修改</span><button>稍后</button><button>重新加载</button>';
  const pane = editor.vditor.wysiwyg.element.parentElement;
  pane.before(banner);
  let stamp = null, ignored = null;
  function changed(next) {
    stamp = next;
    if (!next) ignored = null;
    banner.hidden = !next || next === ignored;
    pane.parentElement.classList.toggle("has-file-notice", !banner.hidden);
  }
  banner.querySelector("button").onclick = () => { ignored = stamp; changed(stamp); };
  banner.lastElementChild.onclick = () => post("reload");
  const check = () => {
    if (ink.ready && ink.hasFile && !document.hidden && document.hasFocus()) post("checkFile");
  };
  window.addEventListener("focus", check);
  setInterval(check, 2000);

  const history = make("dialog");
  history.id = "local-history";
  history.setAttribute("aria-label", "本地历史");
  history.innerHTML = `
    <div class="ws-head"><strong>本地历史</strong><span></span><button aria-label="关闭">×</button></div>
    <div class="ws-versions"><nav></nav><article></article></div>
    <div class="ws-foot"><span>恢复前会保留当前版本</span><button>另存为…</button>
    <button class="ws-confirm">恢复此版本</button></div>`;
  document.body.append(history);
  const list = history.querySelector("nav"), preview = history.querySelector("article");
  const title = history.querySelector(".ws-head span"), hint = history.querySelector(".ws-foot span");
  const [close, copy, restore] = history.querySelectorAll("button");
  let current, selected, version, pending = false;
  function showVersion(id, value) {
    if (!history.open || selected !== id) return;
    version = value;
    copy.disabled = typeof value !== "string";
    restore.disabled = copy.disabled || value === current;
    if (copy.disabled) { preview.textContent = "此版本已不可用"; return; }
    const template = make("template");
    template.innerHTML = exportMarkup(editor.vditor.lute, value);
    sanitizeExportMarkup(template.content);
    for (const node of template.content.querySelectorAll("[id],a,img")) {
      node.removeAttribute("id");
      node.removeAttribute("href");
      if (node.localName === "img" && !/^data:image\/(png|jpeg|gif|webp);base64,/i.test(node.src))
        node.replaceWith(make("small", "〔图片 " + node.alt + "〕"));
    }
    preview.replaceChildren(template.content);
    if (!value) preview.textContent = "空白文档";
    preview.scrollTop = 0;
  }
  function historyData(ids) {
    if (!history.open) return;
    list.replaceChildren();
    let day = "";
    for (const id of ["", ...ids]) {
      const [time, kind] = id.split("-");
      const date = new Date(Number(time));
      const label = id && date.toLocaleDateString("zh-CN");
      if (day !== label) { day = label; list.append(make("small", day)); }
      const button = make("button", id ? date.toLocaleTimeString("zh-CN",{hour12:false}) : "当前版本");
      if (id) button.append(make("small", ({save:"保存前",reload:"重新加载前",restore:"恢复前"})[kind]));
      button.onclick = () => {
        if (pending) return;
        list.querySelector("[aria-current]")?.removeAttribute("aria-current");
        button.setAttribute("aria-current", "true");
        selected = id;
        version = null;
        restore.disabled = copy.disabled = true;
        preview.textContent = "正在读取…";
        if (id) post("historyRead", {id});
        else showVersion("", current);
      };
      list.append(button);
    }
    if (!ids.length) list.append(make("small", "保存更改后，这里会出现之前的版本。"));
    list.firstElementChild.click();
  }
  get("open-history").onclick = async () => {
    if (!ink.ready || history.open) return;
    if (!ink.hasFile) { showDocumentNotice("请先保存文档，再查看本地历史"); return; }
    current = await ink.flush();
    title.textContent = get("document-name").textContent;
    history.showModal();
    historyData([]);
    post("historyList");
  };
  close.onclick = () => history.close();
  history.onclose = () => {
    pending = false;
    version = current = selected = null;
    preview.replaceChildren();
    list.replaceChildren();
    hint.textContent = "恢复前会保留当前版本";
  };
  copy.onclick = () => post("exportDocument", {format:"markdown",images:false,
    name:title.textContent.replace(/\.[^.]+$/, "") + "-副本.md"});
  restore.onclick = () => {
    if (pending || !selected || typeof version !== "string") return;
    restore.disabled = pending = true;
    post("historyBackup", {value:current, id:selected});
  };
  function backedUp(id, success) {
    if (!pending || !history.open || selected !== id) return;
    pending = restore.disabled = false;
    if (!success || ink.snapshot() !== current) {
      hint.textContent = "无法备份或文档已更改，未恢复";
      return;
    }
    const text = version;
    history.close();
    ink.load(text, ink.readingPosition.capture(), ink.session);
    post("edit", {value:text});
    showDocumentNotice("已恢复，保存后写入原文件");
  }
  return {changed, showGroups, historyData, showVersion, backedUp,
    exportVersion: () => history.open ? version : null,
    reset() { changed(null); history.close(); groups.close(); }
  };
}
