"use strict";

function installSettings(post, toggleOutline, showFind) {
  const panel = document.getElementById("app-settings");
  const entry = document.getElementById("open-settings");
  const tabs = [...panel.querySelectorAll("[data-settings-tab]")];
  const shortcuts = [...panel.querySelectorAll("[data-shortcut]")];
  const info = document.getElementById("setting-shortcut-hint");
  const choices = {
    fontFamily: ["reading", "system", "mono"],
    fontSize: [13, 14, 15, 16, 17, 18, 20, 22, 24],
    lineHeight: [1.3, 1.48, 1.65, 1.85, 2]
  };
  const fields = {
    fontFamily: document.getElementById("setting-font-family"),
    fontSize: document.getElementById("setting-font-size"),
    lineHeight: document.getElementById("setting-line-height")
  };
  const fonts = {reading: "var(--reading-font)", system: "var(--ui-font)", mono: "var(--mono-font)"};
  const defaults = {fontFamily: "reading", fontSize: 15, lineHeight: 1.48, outlineKey: "F6", findKey: "F7"};
  const isMac = /Mac/.test(navigator.platform);
  let prefs = {...defaults};
  let recording = null;
  let loaded = false;

  function validKey(key) {
    // Keep document, system and input-method key equivalents available to their native owners.
    return typeof key === "string" && /^(?:F[2-9]|F10|Alt\+Shift\+[A-Z])$/.test(key);
  }
  function displayKey(key) {
    return key.replace("Alt+Shift+", isMac ? "⌥ ⇧ " : "Alt + Shift + ");
  }
  function shortcutFor(event) {
    if (event.metaKey || event.ctrlKey) return "";
    if (event.altKey && event.shiftKey) {
      // Option can produce a symbol on macOS. Prefer the physical key and
      // accept its letter on hosts that omit KeyboardEvent.code.
      const letter = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3)
        : /^[A-Za-z]$/.test(event.key) ? event.key.toUpperCase() : "";
      return letter ? "Alt+Shift+" + letter : "";
    }
    if (event.altKey || event.shiftKey) return "";
    return validKey(event.code) ? event.code : validKey(event.key) ? event.key : "";
  }
  function setRecording(button = null) {
    recording = button;
    for (const control of shortcuts) {
      const waiting = control === recording;
      control.textContent = waiting ? "请按快捷键…" : displayKey(prefs[control.dataset.shortcut]);
      control.setAttribute("aria-pressed", String(waiting));
    }
    info.textContent = recording ? "按 F2–F10 或 Alt（⌥）+ Shift + 字母。Esc 取消。"
      : "点击按键录入快捷键，修改立即生效。" + (isMac ? "功能键可能需要同时按住 fn。" : "");
  }
  function render() {
    for (const [name, field] of Object.entries(fields)) field.value = String(prefs[name]);
    const style = document.documentElement.style;
    style.setProperty("--document-font", fonts[prefs.fontFamily]);
    style.setProperty("--document-size", prefs.fontSize + "px");
    style.setProperty("--document-leading", String(prefs.lineHeight));
    if (!recording) setRecording();
  }
  function save(next) {
    if (!loaded) return;
    prefs = next;
    render();
    post("settingsSave", {value: {...prefs}});
  }
  function apply(value = {}, host = {}) {
    value = value || {};
    const next = {...defaults};
    for (const [key, possible] of Object.entries(choices)) {
      if (possible.includes(value[key])) next[key] = value[key];
    }
    for (const name of ["outlineKey", "findKey"]) if (validKey(value[name])) next[name] = value[name];
    if (next.outlineKey === next.findKey) {
      next.outlineKey = defaults.outlineKey;
      next.findKey = defaults.findKey;
    }
    prefs = next;
    loaded = true;
    panel.querySelectorAll("[data-preference-control]").forEach(el => { el.disabled = false; });
    const source = document.getElementById("settings-source");
    source.dataset.tag = /^[0-9]+(?:\.[0-9]+){2}$/.test(host.version) ? "v" + host.version : "";
    document.getElementById("settings-version").textContent = host.version ? "当前版本 " + host.version : "";
    const integrated = host.updates === "sparkle" || host.updates === "desktop";
    document.getElementById("settings-check").textContent = integrated ? "检查更新" : "查看最新版本";
    document.getElementById("settings-update-description").textContent = integrated
      ? "查看版本说明，下载并安装新版轻页。" : "在 GitHub 查看最新版本、发行说明和下载文件。";
    document.getElementById("settings-automatic-label").hidden = typeof host.automaticUpdates !== "boolean";
    document.getElementById("settings-automatic").checked = host.automaticUpdates === true;
    render();
  }
  function activate(tab) {
    setRecording();
    for (const item of tabs) {
      const active = item === tab;
      item.setAttribute("aria-selected", String(active));
      item.tabIndex = active ? 0 : -1;
      document.getElementById(item.getAttribute("aria-controls")).hidden = !active;
    }
  }
  function open() {
    if (panel.open || document.querySelector("dialog[open]")) return;
    post("settingsGet");
    activate(tabs[0]);
    panel.showModal();
    tabs[0].focus({preventScroll: true});
  }
  entry.addEventListener("mousedown", event => {
    // Let the dialog return focus to the active find or replace field on close.
    if (event.button === 0 && document.activeElement?.closest("#document-find")) event.preventDefault();
  });
  entry.addEventListener("click", open);
  panel.querySelector("[data-settings-close]").addEventListener("click", () => panel.close());
  panel.addEventListener("close", () => setRecording());
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener("click", () => activate(tab));
    tab.addEventListener("keydown", event => {
      const destination = {ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
        Home: 0, End: tabs.length - 1}[event.key];
      if (destination == null) return;
      event.preventDefault();
      activate(tabs[destination]);
      tabs[destination].focus();
    });
  }
  for (const [name, field] of Object.entries(fields)) field.addEventListener("change", () => {
    const value = name === "fontFamily" ? field.value : Number(field.value);
    if (choices[name].includes(value)) save({...prefs, [name]: value});
  });
  for (const control of shortcuts) control.addEventListener("click", () => setRecording(recording === control ? null : control));
  panel.querySelector("[data-reset-layout]").addEventListener("click", () => save({...prefs, fontFamily: defaults.fontFamily,
    fontSize: defaults.fontSize, lineHeight: defaults.lineHeight}));
  panel.querySelector("[data-reset-keys]").addEventListener("click", () => {
    setRecording();
    save({...prefs, outlineKey: defaults.outlineKey, findKey: defaults.findKey});
  });
  document.getElementById("settings-source").addEventListener("click", event => {
    const tag = event.currentTarget.dataset.tag;
    post("link", {url:"https://github.com/bigbrotherwei/InkLeaf" + (tag ? "/tree/" + tag : "")});
  });
  document.getElementById("settings-automatic").addEventListener("change", event => {
    post("settingsAutoUpdates", {enabled:event.target.checked});
  });
  document.getElementById("settings-check").addEventListener("click", () => { post("settingsCheckUpdates"); });
  // Resolve shortcuts before editor, table and code-block key handlers.
  window.addEventListener("keydown", event => {
    if (event.isComposing) return;
    const cancel = () => { event.preventDefault(); event.stopImmediatePropagation(); };
    if (event.key === "," && (isMac ? event.metaKey : event.ctrlKey) && !event.shiftKey && !event.altKey) {
      cancel(); open(); return;
    }
    if (!recording && document.querySelector("dialog[open]")) return;
    const key = shortcutFor(event);
    if (recording) {
      if (event.key === "Tab") { setRecording(); return; }
      cancel();
      if (event.repeat) return;
      if (event.key === "Escape") { setRecording(); return; }
      if (["Alt", "Shift", "Control", "Meta"].includes(event.key)) return;
      if (!validKey(key)) { info.textContent = "请选择 F2–F10，或 Alt（⌥）+ Shift + 字母。"; return; }
      const name = recording.dataset.shortcut;
      if (key === prefs[name === "outlineKey" ? "findKey" : "outlineKey"]) {
        info.textContent = "这个快捷键已被另一个操作使用，请换一个。"; return;
      }
      setRecording();
      save({...prefs, [name]: key});
    } else if (key && (key === prefs.outlineKey || key === prefs.findKey)) {
      cancel();
      if (event.repeat) return;
      if (key === prefs.outlineKey) toggleOutline(); else showFind();
    }
  }, true);
  window.addEventListener("focus", () => post("settingsGet"));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) post("settingsGet"); });
  render();
  return {apply, open};
}
