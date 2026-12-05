"""Drive the installed editor over its normal D-Bus and keyboard entry points in Xvfb."""
import base64
import codecs
import json
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, "/usr/lib/inkleaf")
from inkleaf import Gio, GLib, InkLeaf, PREFERENCES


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

    def finished(web, task, _):
        try:
            value = web.evaluate_javascript_finish(task)
            result.append((True, json.loads(value.to_json(0))))
        except (GLib.Error, ValueError, TypeError) as error:
            result.append((False, error))

    window.web.evaluate_javascript(script, -1, None, None, None, finished, None)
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
original = "# 已安装的轻页\r\n\r\n| A | B |\r\n| --- | --- |\r\n| 1 | 2 |\r\n\r\n~~~mermaid\r\nflowchart LR\r\nA --> B\r\n~~~\r\n\r\n![Pixel](pixel.png)\r\n\r\nLast paragraph.\r\n"
document.write_bytes(codecs.BOM_UTF8 + original.encode())
app = InkLeaf()
app.register(None)
app.hold()
window = open_file()
assert evaluate(window, "Boolean(document.querySelector('.vditor-reset table td'))")
wait_for(lambda: evaluate(window, "Boolean(document.querySelector('.vditor-reset img')?.naturalWidth)"), "relative image")
diagram_position = Path(__file__).with_name("diagram-toolbar-position.js").read_text()
for label in ("编辑代码", "收起代码"):
    check = diagram_position + "(" + json.dumps(label) + ")"
    wait_for(lambda: evaluate(window, check), "diagram toolbar placement: " + label)
    evaluate(window, "document.querySelector('.diagram-edit-toggle').click(); true")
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
press("key", "ctrl+w")
wait_for(lambda: not app.get_windows(), "Ctrl+W closed the saved document")
reopened = open_file()
assert evaluate(reopened, f"document.querySelector('.vditor-wysiwyg').innerText.includes({json.dumps(marker)})")
wait_for(lambda: evaluate(reopened, "document.documentElement.style.getPropertyValue('--document-size') === '18px'"), "preferences after reopen")
reopened.close()
wait_for(lambda: not app.get_windows(), "close reopened document")
app.release()
print("PASS installed Linux desktop: CLI open, editable table, local image, settings, Ctrl+S, BOM/CRLF, Ctrl+W and reopen.")
