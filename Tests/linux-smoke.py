"""Drive the installed editor over its normal D-Bus and keyboard entry points in Xvfb."""
import base64
import codecs
import json
import re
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


def wait_for_diagram(window):
    ready = """(() => {
      const svg = document.querySelector('.language-mermaid > svg');
      const box = svg?.getBoundingClientRect();
      return !!box && box.width > 0 && box.height > 0 && svg.querySelectorAll('.nodes .node').length === 2 &&
        [...svg.querySelectorAll('.edgePaths path')].some(path => path.getTotalLength() > 0);
    })()"""
    try:
        wait_for(lambda: evaluate(window, ready), "painted Mermaid nodes and edge")
    except AssertionError:
        error = evaluate(window, "document.querySelector('.language-mermaid small')?.textContent || typeof window.mermaid")
        print("Mermaid renderer:", error, flush=True)
        raise


def press(*args):
    subprocess.run(["xdotool", *args], check=True)


def focus_document(window):
    window.present()
    window.web.grab_focus()
    wid = subprocess.check_output(["xdotool", "search", "--onlyvisible", "--name", "Smoke 文档.md"], text=True).splitlines()[-1]
    press("windowfocus", "--sync", wid)
    return wid


def check_file_drop(window):
    files = [scratch / "Drop A.md", scratch / "Drop B.markdown"]
    for path in files:
        path.write_text("# " + path.stem)
    source = Gtk.Window(type=Gtk.WindowType.POPUP)
    source.set_default_size(90, 50)
    source.move(0, 0)
    button = Gtk.Button(label="Drag files")
    source.add(button)
    button.drag_source_set(Gdk.ModifierType.BUTTON1_MASK, [Gtk.TargetEntry.new("text/uri-list", 0, 0)], Gdk.DragAction.COPY)
    button.connect("drag-data-get", lambda widget, context, data, info, time: data.set_uris([p.as_uri() for p in files]))
    target = focus_document(window)
    source.show_all()
    source.get_display().sync()
    press("mousemove", "35", "22", "mousedown", "1")
    try:
        for x, y in [(55, 24), (80, 26), (150, 90), (350, 240), (380, 242)]:
            coords = ["--window", target, str(x), str(y)] if x >= 150 else [str(x), str(y)]
            press("mousemove", *coords)
            # GTK needs a main-loop turn for the Xdnd position and selection exchange.
            deadline = time.monotonic() + 0.10
            wait_for(lambda: time.monotonic() >= deadline, "GTK drag motion")
        wait_for(lambda: window.drag_files[1] == files, "native file-manager drag data", timeout=5)
        press("mousemove", "--window", target, "410", "242")
        deadline = time.monotonic() + 0.10
        wait_for(lambda: time.monotonic() >= deadline, "final drag position")
    finally:
        press("mouseup", "1")
    try:
        wait_for(lambda: set(files) <= {w.document.path for w in app.get_windows() if w.ready}, "open both dropped documents")
    finally:
        source.destroy()
    for opened in app.get_windows():
        if opened.document.path in files:
            opened.close()
    wait_for(lambda: app.get_windows() == [window], "close dropped documents")
    print("PASS dragging two Markdown files opens two documents", flush=True)


def check_export(window):
    original_choose, original_alert = window.choose, window.alert
    errors = []
    window.alert = lambda message, *args: errors.append(message)
    try:
        for format in ("html", "pdf"):
            output = scratch / ("Articles." + format)
            window.choose = lambda action, title, name: output
            window.export_document(format)
            wait_for(lambda: errors or output.is_file(), format.upper() + " export", timeout=80)
            assert not errors, errors
            if format == "html":
                html = output.read_text()
                assert all(part in html for part in (marker, "<table", "data:image/svg+xml", "data:image/png")), html[:1000]
                assert "void review()" in re.sub("<[^>]+>", "", html)
                assert "contenteditable=" not in html
            else:
                pdf = output.read_bytes()
                assert pdf.startswith(b"%PDF-") and len(re.findall(rb"/Type\s*/Page\b", pdf)) >= 2
    finally:
        window.choose, window.alert = original_choose, original_alert
    print("PASS exported standalone HTML and paginated PDF", flush=True)


def check_wheel_over_table_divider(window):
    wid = focus_document(window)
    offset_x, offset_y = window.web.translate_coordinates(window, 0, 0)
    area = "document.querySelector('.vditor-wysiwyg > .vditor-reset')"
    handle = "document.getElementById('table-column-resize')"
    original_top = evaluate(window, f"{area}.scrollTop")
    original_text = evaluate(window, "window.ink.snapshot()")
    x, y, start, remaining = evaluate(window, f"""(() => {{
        const body = {area}, cell = body.querySelector('table tbody td');
        cell.scrollIntoView({{block:'center'}});
        const r = cell.getBoundingClientRect();
        return [r.right - 2, r.top + r.height / 2, body.scrollTop,
                body.scrollHeight - body.clientHeight - body.scrollTop];
    }})()""")
    assert remaining > 100, "Fixture must have room to scroll below the table"
    press("mousemove", "--window", wid, str(round(x + offset_x)), str(round(y + offset_y)))
    wait_for(lambda: evaluate(window, f"!{handle}.hidden"), "hover table divider for wheel test", timeout=5)
    x = evaluate(window, f"{handle}.getBoundingClientRect().left + {handle}.offsetWidth / 2")
    press("mousemove", "--window", wid, str(round(x + offset_x)), str(round(y + offset_y)), "click", "5")
    try:
        wait_for(lambda: evaluate(window, f"{area}.scrollTop") > start + 10, "wheel down over the table divider", timeout=5)
        end = evaluate(window, f"{area}.scrollTop")
    finally:
        evaluate(window, f"{area}.scrollTop = {original_top}; true")
    assert abs(evaluate(window, f"{area}.scrollTop") - original_top) <= 1
    assert evaluate(window, "window.ink.snapshot()") == original_text
    print("PASS wheel down over a column divider: document scrollTop", start, "→", end, flush=True)


def check_table_edge_resize(window):
    wid = focus_document(window)
    offset_x, offset_y = window.web.translate_coordinates(window, 0, 0)
    table = "document.querySelector('.vditor-reset table[data-block]')"
    handle = "document.getElementById('table-column-resize')"
    start_x, y, end_x = evaluate(window, f"""(() => {{
        const table = {table};
        table.scrollIntoView({{block:'center'}});
        table.scrollLeft = table.scrollWidth;
        const box = table.rows[1].lastElementChild.getBoundingClientRect();
        return [Math.min(box.right, table.getBoundingClientRect().right) - 5,
                box.top + box.height / 2, innerWidth - 3];
    }})()""")
    def move(x):
        press("mousemove", "--window", wid, str(round(offset_x + x)), str(round(offset_y + y)))

    def dimensions():
        return evaluate(window, f"[{table}.scrollWidth, {table}.scrollLeft]")

    def growth_since(before):
        now = dimensions()
        return now if all(after - prior >= 32 for after, prior in zip(now, before)) else None

    move(start_x)
    wait_for(lambda: evaluate(window, f"!{handle}.hidden"), "hover last column divider", timeout=5)
    press("mousedown", "1")
    try:
        wait_for(lambda: evaluate(window, f"{handle}.hasAttribute('data-dragging')"), "resize started", timeout=5)
        move(end_x)
        # No mouse movement is sent between measurements. Both the underlying
        # grid and the table's scrolling viewport must advance more than once.
        arrived = dimensions()
        held = wait_for(lambda: growth_since(arrived), "stationary right-edge resize", timeout=5)
        continued = wait_for(lambda: growth_since(held), "continued stationary right-edge resize", timeout=5)
    finally:
        press("mouseup", "1")

    wait_for(lambda: evaluate(window, f"!{handle}.hasAttribute('data-dragging')"), "resize released", timeout=5)
    released = dimensions()
    time.sleep(0.25)
    stopped = dimensions()
    assert all(abs(a - b) <= 2 for a, b in zip(released, stopped)), (released, stopped)
    print("PASS stationary table resize (scrollWidth, scrollLeft):", arrived, held, continued, "released", stopped, flush=True)
    evaluate(window, "window.ink.history('undo'); true")
    wait_for(lambda: window.current == window.document.saved and evaluate(window,
             "!document.querySelector('.vditor-reset table [data-ink-width]')"), "undo the resize", timeout=5)


scratch = Path(sys.argv[1])
document = scratch / "Smoke 文档.md"
marker = "linux-installed-editor-change"
image = scratch / "pixel.png"
image.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jDUEAAAAASUVORK5CYII="))
code = "void review() {\n  return;\n}"
original = ("# 已安装的轻页\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n"
            "~~~mermaid\nflowchart LR\nA --> B\n~~~\n\n![Pixel](pixel.png)\n\n"
            f"~~~cpp\n{code}\n~~~\n\n" + "\n\n".join(f"Observation {number}." for number in range(40))
            + "\n\nLast paragraph.\n").replace("\n", "\r\n")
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
wait_for_diagram(window)
report = evaluate(window, Path(__file__).with_name("linux-web.js").read_text())
print("WebKit web QA:", report, flush=True)
assert evaluate(window, """(() => {
    const button = document.getElementById('open-settings');
    if (!button?.getClientRects().length) return false;
    button.click();
    return document.getElementById('app-settings').open;
})()""")
installed_version = subprocess.check_output(["dpkg-query", "-W", "-f=${Version}", "inkleaf"], text=True)
wait_for(lambda: evaluate(window, "document.getElementById('settings-version').textContent") == "当前版本 " + installed_version,
         "settings show the installed package version")
assert evaluate(window, """(() => {
    const choice = document.getElementById('setting-font-size');
    choice.value = '18'; choice.dispatchEvent(new Event('change', {bubbles: true}));
    document.getElementById('app-settings').close(); return true;
})()""")
wait_for(lambda: PREFERENCES.exists() and json.loads(PREFERENCES.read_text())["fontSize"] == 18, "persisted settings")
wid = focus_document(window)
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
check_export(window)
focus_document(window)
press("key", "ctrl+s")
wait_for(lambda: marker.encode() in document.read_bytes(), "Ctrl+S wrote the file")
saved = document.read_bytes()
assert saved.startswith(codecs.BOM_UTF8) and b"\r\n" in saved and b"\n" not in saved.replace(b"\r\n", b"")
assert saved.count(b"void review()") == 1, "Copy must not insert a second code block"
press("key", "ctrl+w")
wait_for(lambda: not app.get_windows(), "Ctrl+W closed the saved document")
reopened = open_file()
wait_for_diagram(reopened)
assert evaluate(reopened, f"document.querySelector('.vditor-wysiwyg').innerText.includes({json.dumps(marker)})")
wait_for(lambda: evaluate(reopened, "document.documentElement.style.getPropertyValue('--document-size') === '18px'"), "preferences after reopen")
check_wheel_over_table_divider(reopened)
check_table_edge_resize(reopened)
check_file_drop(reopened)
assert document.read_bytes() == saved
reopened.close()
wait_for(lambda: not app.get_windows(), "close reopened document")
app.release()
print("PASS desktop file and clipboard operations: CLI open, local image, settings, code copy, Ctrl+S, BOM/CRLF, Ctrl+W and reopen.", flush=True)
assert not report["failures"], report
print("PASS installed Linux desktop and WebKit layout.")
