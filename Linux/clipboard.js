// WebKitGTK 2.38 delivers script messages without a reply channel. Acknowledge
// each write individually so the button can distinguish completion from failure.
(() => {
  if (location.href !== "inkdoc://local/.inkleaf-editor.html") return;
  let serial = 0;
  const writes = new Map();
  const finish = (id, copied) => {
    const entry = writes.get(id);
    if (!entry) return;
    writes.delete(id);
    clearTimeout(entry.timer);
    entry.resolve(copied);
  };
  function write(type, value) {
    const id = ++serial;
    return new Promise(resolve => {
      writes.set(id, {resolve, timer: setTimeout(() => finish(id, false), 5000)});
      try { window.webkit.messageHandlers.leaf.postMessage({type, id, ...value}); }
      catch { finish(id, false); }
    });
  }
  window.inkLeafClipboard = Object.freeze({
    writeText: text => write("copyCode", {text}),
    writeImage: data => write("copyImage", {data}),
    finish
  });
})();
