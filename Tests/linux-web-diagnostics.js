// Loaded at document start only when an installed-app rendering check fails.
window.inkWebDiagnostics = {errors: [], loaded: []};
window.addEventListener("error", event => {
  const reason = event.error;
  window.inkWebDiagnostics.errors.push({
    text: event.message || String(reason || "resource error"), file: event.filename || event.target.src || "",
    line: event.lineno, column: event.colno, stack: reason && reason.stack
  });
}, true);
window.addEventListener("unhandledrejection", event => {
  window.inkWebDiagnostics.errors.push({text: String(event.reason), stack: event.reason && event.reason.stack});
});
window.addEventListener("securitypolicyviolation", event => {
  window.inkWebDiagnostics.errors.push({directive:event.effectiveDirective, uri:event.blockedURI});
});
document.addEventListener("load", event => {
  if (event.target.tagName === "SCRIPT" && /mermaid/.test(event.target.src)) window.inkWebDiagnostics.loaded.push(event.target.src);
}, true);
