"""Drive the installed editor over its normal D-Bus and keyboard entry points in Xvfb."""
import base64
import codecs
import json
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, "/usr/lib/inkleaf")
from inkleaf import Gdk, GLib, Gtk, InkLeaf, PREFERENCES, WEBKIT_API, WebKit2


def wait_for(condition, description, timeout=20):
    deadline = time.monotonic() + timeout
    loop = GLib.MainContext.default()
    while time.monotonic() < deadline:
        while loop.pending():
            loop.iteration(False)
        answer = condition()
        if answer:
            return answer
        time.sleep(0.025)
    raise AssertionError("Timed out: " + description)


def evaluate(window, script):
    result = []

    def finished(value, error):
        if error:
            result.append((False, error))
            return
        try:
            result.append((True, json.loads(value.to_json(0))))
        except (GLib.Error, ValueError, TypeError) as error:
            result.append((False, error))

    window.script(script, finished)
    wait_for(lambda: result, "JavaScript result", timeout=8)
    ok, value = result[0]
    if not ok:
        raise AssertionError(f"JavaScript failed: {value}")
    return value


def open_file():
    process = subprocess.Popen(["/usr/bin/inkleaf", str(document)])
    wait_for(lambda: process.poll() is not None, "CLI file-open delivery")
    assert process.returncode == 0
    window = wait_for(lambda: app.get_active_window(), "desktop window")
    wait_for(lambda: window.ready, "editor initialization")
    wait_for(lambda: evaluate(window, "window.ink.ready && !!document.querySelector('.vditor-reset h1')"), "rendered heading")
    return window


def press(*args):
    subprocess.run(["xdotool", *args], check=True)


scratch = Path(sys.argv[1])
document = scratch / "Smoke 文档.md"
marker = "linux-installed-editor-change"
image = scratch / "pixel.png"
image.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jDUEAAAAASUVORK5CYII="))
code = "void review() {\n  return;\n}"
original = ("# 已安装的轻页\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n"
            "~~~mermaid\nflowchart LR\nA --> B\n~~~\n\n![Pixel](pixel.png)\n\n"
            f"~~~cpp\n{code}\n~~~\n\nLast paragraph.\n").replace("\n", "\r\n")
document.write_bytes(codecs.BOM_UTF8 + original.encode())
app = InkLeaf()
app.register(None)
app.hold()
print(f"Python {sys.version.split()[0]}, WebKitGTK {WebKit2.get_major_version()}.{WebKit2.get_minor_version()}."
      f"{WebKit2.get_micro_version()} (GI {WEBKIT_API})", flush=True)
window = open_file()
assert evaluate(window, "Boolean(document.querySelector('.vditor-reset table td'))")
wait_for(lambda: evaluate(window, "Boolean(document.querySelector('.vditor-reset img')?.naturalWidth)"), "relative image")
diagram_position = Path(__file__).with_name("diagram-toolbar-position.js").read_text()
for label in ("编辑代码", "收起代码"):
    check = diagram_position + "(" + json.dumps(label) + ")"
    wait_for(lambda: evaluate(window, check), "diagram toolbar placement: " + label)
    evaluate(window, "document.querySelector('.diagram-edit-toggle').click(); true")
try:
    wait_for(lambda: evaluate(window, "!!document.querySelector('.language-mermaid > svg .node')"), "rendered Mermaid SVG")
except AssertionError:
    probe = Path(__file__).with_name("linux-web-diagnostics.js").read_text()
    window.web.get_user_content_manager().add_script(WebKit2.UserScript.new(
        probe, WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    window.web.get_settings().set_enable_write_console_messages_to_stdout(True)
    window.web.reload()
    wait_for(lambda: evaluate(window, "!!window.inkWebDiagnostics && !!window.ink?.ready"), "renderer diagnostic reload")
    try:
        wait_for(lambda: evaluate(window, "!!window.inkWebDiagnostics.errors.length || !!window.mermaid"), "Mermaid module", 8)
    except AssertionError:
        pass
    evaluate(window, """(() => {
      const report = window.inkWebDiagnostics;
      report.preview = document.querySelector('.vditor-wysiwyg__preview')?.outerHTML.slice(0,2000);
      report.module = typeof window.mermaid;
      report.scripts = [...document.scripts].filter(s => /mermaid/.test(s.src)).map(s => s.src);
      report.features = {clone:typeof window.structuredClone, has:CSS.supports('selector(:has(*))'),
        container:CSS.supports('container-type','inline-size'), crypto:typeof window.crypto?.randomUUID,
        random:typeof window.crypto?.getRandomValues, replaceAll:typeof String.prototype.replaceAll};
      if (report.module === 'object') {
        Promise.resolve().then(() => window.mermaid.render('mermaidInkTest', 'flowchart LR\\nA --> B')).then(
          value => {report.direct = 'SVG length ' + value.svg.length},
          error => {report.direct = String(error) + ' ' + error.stack});
      } else report.direct = 'module unavailable';
      return true;
    })()""")
    try:
        wait_for(lambda: evaluate(window, "!!window.inkWebDiagnostics.direct"), "direct Mermaid rendering", 6)
    finally:
        print("WebKit diagram diagnostics:", evaluate(window, "window.inkWebDiagnostics"), flush=True)
    raise
report = evaluate(window, Path(__file__).with_name("linux-web.js").read_text())
print("WebKit web QA:", report, flush=True)
assert not report["failures"], report
assert evaluate(window, """(() => {
    const button = document.getElementById('open-settings');
    if (!button?.getClientRects().length) return false;
    button.click();
    return document.getElementById('app-settings').open;
})()""")
wait_for(lambda: evaluate(window, "document.getElementById('settings-version').textContent.length > 0"), "preferences metadata")
assert evaluate(window, """(() => {
    const choice = document.getElementById('setting-font-size');
    choice.value = '18'; choice.dispatchEvent(new Event('change', {bubbles: true}));
    document.getElementById('app-settings').close(); return true;
})()""")
wait_for(lambda: PREFERENCES.exists() and json.loads(PREFERENCES.read_text())["fontSize"] == 18, "persisted settings")
window.present()
window.web.grab_focus()
wid = subprocess.check_output(["xdotool", "search", "--onlyvisible", "--name", "Smoke 文档.md"], text=True).splitlines()[-1]
press("windowfocus", "--sync", wid)
x, y = evaluate(window, """(() => {
    const block = [...document.querySelectorAll('[data-type="code-block"]')].find(b =>
      b.querySelector('.vditor-wysiwyg__pre > code')?.textContent.includes('void review()'));
    const button = block.querySelector('button.code-copy');
    button.scrollIntoView({block:'center',behavior:'auto'});
    const r = button.getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2];
})()""")
offset_x, offset_y = window.web.translate_coordinates(window, 0, 0)
clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
clipboard.set_text("before copy", -1)
press("mousemove", "--window", wid, str(round(offset_x + x)), str(round(offset_y + y)), "click", "1")
wait_for(lambda: evaluate(window, """!!document.querySelector('.code-copy[aria-label="已复制"]')"""), "copy acknowledgement")
assert clipboard.wait_for_text() == code, "Clipboard must contain precisely one copy with the original line breaks"
assert evaluate(window, """(() => {
    const area = document.querySelector('.vditor-wysiwyg [contenteditable=true],.vditor-wysiwyg[contenteditable=true]');
    area.focus();
    const range = document.createRange(); range.selectNodeContents(area.lastElementChild); range.collapse(false);
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); return true;
})()""")
press("key", "End", "space")
press("type", "--delay", "8", marker)
wait_for(lambda: marker in window.current, "native keyboard editing")
press("key", "ctrl+s")
wait_for(lambda: marker.encode() in document.read_bytes(), "Ctrl+S wrote the file")
saved = document.read_bytes()
assert saved.startswith(codecs.BOM_UTF8) and b"\r\n" in saved and b"\n" not in saved.replace(b"\r\n", b"")
assert saved.count(b"void review()") == 1, "Copy must not insert a second code block"
press("key", "ctrl+w")
wait_for(lambda: not app.get_windows(), "Ctrl+W closed the saved document")
reopened = open_file()
assert evaluate(reopened, f"document.querySelector('.vditor-wysiwyg').innerText.includes({json.dumps(marker)})")
wait_for(lambda: evaluate(reopened, "document.documentElement.style.getPropertyValue('--document-size') === '18px'"), "preferences after reopen")
reopened.close()
wait_for(lambda: not app.get_windows(), "close reopened document")
app.release()
print("PASS installed Linux desktop: CLI open, editable table, local image, settings, Ctrl+S, BOM/CRLF, Ctrl+W and reopen.")
