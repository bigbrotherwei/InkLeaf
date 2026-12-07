// Runs in the editor's top-level document, before the shared editor initializes.
(() => {
  if (window.top !== window || location.href !== "https://document.inkleaf.invalid/__inkleaf__.html") return;
  const channel = window.chrome.webview;
  const send = message => channel.postMessage(message);
  Object.defineProperty(window, "webkit", {value: {messageHandlers: {
    leaf: {postMessage: send},
    copyCode: {postMessage: async text => {
      try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
    }}
  }}});
  channel.addEventListener("message", async ({data}) => {
    if (data.type === "export") {
      try {
        const value = await window.ink.exportDocument(data.format, data.title, data.images, data.relativeBase);
        send({type:"exported", id:data.id, value});
      }
      catch (error) { send({type:"exportError", id:data.id, message:String(error)}); }
      return;
    }
    if (data.type !== "flush") return;
    try {
      send({type:"flushed", id:data.id, value:await window.ink.flush()});
    } catch (error) {
      send({type:"flushError", id:data.id, message:String(error)});
    }
  });
  document.addEventListener("dragover", event => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  }, true);
  document.addEventListener("drop", event => {
    if (!event.isTrusted || !event.dataTransfer || !channel.postMessageWithAdditionalObjects) return;
    const files = Array.from(event.dataTransfer.files);
    if (!files.length || !files.every(file => /\.(md|markdown|mdown|mkd|mkdn|mdwn)$/i.test(file.name))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    channel.postMessageWithAdditionalObjects("openDropped", files);
  }, true);
  document.addEventListener("keydown", event => {
    if (event.isTrusted && !event.isComposing && !event.repeat && event.key === "F11" &&
        !event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey) {
      event.preventDefault();
      event.stopImmediatePropagation();
      send({type:"toggleFullscreen"});
      return;
    }
    if (!event.isTrusted || event.repeat || event.isComposing || !event.ctrlKey || event.metaKey || event.altKey) return;
    const k = event.key.toLowerCase();
    if (k === "tab") {
      event.preventDefault();
      event.stopImmediatePropagation();
      send({type: event.shiftKey ? "previousTab" : "nextTab"});
      return;
    }
    if (event.shiftKey && (k === "e" || k === "p")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      send({type:k === "e" ? "exportHTML" : "exportPDF"});
      return;
    }
    if (k === "s" || (!event.shiftKey && ["n","o","w","f","h"].includes(k))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (k === "f" || k === "h") window.ink?.find?.open(k === "h");
      else send({type:k === "s" ? (event.shiftKey ? "saveAs" : "save") : {n:"new",o:"open",w:"close"}[k]});
    }
  }, true);
})();
