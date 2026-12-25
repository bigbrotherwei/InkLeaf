"""Drive the installed editor over its normal D-Bus and keyboard entry points in Xvfb."""
import base64
import codecs
import json
import os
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
    window = wait_for(lambda: app.find_page(document), "desktop document tab")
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
    # An export dialog can disappear during xdotool's global X_QueryTree scan.
    # Focus this editor's own X11 window directly instead.
    from gi.repository import GdkX11
    wid = str(GdkX11.X11Window.get_xid(window.get_toplevel().get_window()))
    press("windowfocus", "--sync", wid)
    return wid


def center(widget):
    host = widget.get_toplevel()
    _, wx, wy = host.get_window().get_origin()
    x, y = widget.translate_coordinates(host, widget.get_allocated_width() // 2, widget.get_allocated_height() // 2)
    return wx + x, wy + y


def drag_tab(page, destination, within=False):
    def settle():
        deadline = time.monotonic() + 0.12
        wait_for(lambda: time.monotonic() >= deadline, "GTK drag motion")

    sx, sy = center(page.caption)
    dx, dy = center(destination.caption) if hasattr(destination, "caption") else destination
    print(f"Dragging {page.title} from {(sx, sy)} to {(dx, dy)}", flush=True)
    press("mousemove", str(sx), str(sy), "mousedown", "1")
    try:
        # Leave the notebook header vertically before entering the other
        # window. Horizontal movement within a header just reorders tabs.
        steps = [(sx, sy + 96), (sx, sy + 110), (dx, dy + 12), (dx, dy)]
        if within:
            steps = [(sx + (dx - sx) * i // 8, sy) for i in range(1, 9)]
        for x, y in steps:
            settle()
            press("mousemove", str(x), str(y))
        settle()
    finally:
        press("mouseup", "1")
    settle()


def check_tab_transfer(host, page, sibling):
    screen = host.get_screen()
    width = screen.get_width() // 2 - 30
    desktop = (screen.get_width() - 8, screen.get_height() - 8)
    original_size = host.get_size()

    def place(window, x):
        window.move(x, 12)
        window.resize(width, 450)
        wait_for(lambda: abs(window.get_size()[0] - width) <= 2 and abs(window.get_position()[0] - x) <= 2,
                 "side-by-side document windows")

    place(host, 10)
    page.present()
    # A live JS object, an unsaved edit and a viewport inside the document
    # cover state that would be lost by reopening the file in a new WebView.
    original_web = page.web
    assert evaluate(page, """(() => {
      const body = editor.vditor.wysiwyg.element, target = body.querySelectorAll('p')[35];
      window.tabTransferBody = body; body.focus(); getSelection().collapse(target.firstChild, 2);
      document.execCommand('insertText', false, 'unsaved transfer');
      return true;
    })()""")
    wait_for(lambda: "unsaved transfer" in page.current, "unsaved document before tab drag")
    # Vditor can replace the paragraph during insertText. Scroll the live
    # editor after input has settled, as a user scrolling after typing would.
    wait_for(lambda: evaluate(page, "window.tabTransferBody.scrollHeight - window.tabTransferBody.clientHeight > 1200"),
             "scrollable live editor before the drag")
    top = evaluate(page, "window.tabTransferBody.scrollTop = 720; window.tabTransferBody.scrollTop")
    assert top == 720, top

    for attempt in range(2):
        drag_tab(page, desktop)
        child = wait_for(lambda: page.get_toplevel() if page.get_toplevel() in app.workspaces() and
                         page.get_toplevel() is not host else None, "detached document window")
        place(child, width + 38)
        assert child.active_page is page and len(app.workspaces()) == 2
        # Dropping a single remaining tab on the desktop keeps that same window.
        if attempt == 0:
            drag_tab(page, desktop)
            assert page.get_toplevel() is child and len(app.workspaces()) == 2
        drag_tab(page, sibling)
        wait_for(lambda: app.workspaces() == [host] and host.active_page is page, "rejoined tab and closed empty source")
        assert page.web is original_web and app.find_page(page.document.path) is page
        assert evaluate(page, "window.tabTransferBody === editor.vditor.wysiwyg.element && window.ink.snapshot().includes('unsaved transfer')")
        after = evaluate(page, "window.tabTransferBody.scrollTop")
        assert abs(after - top) <= 3, (top, after)
    evaluate(page, "window.ink.history('undo'); true")
    wait_for(lambda: "unsaved transfer" not in page.current, "undo survives detaching and merging")
    assert page.current == page.document.saved and "unsaved transfer" not in page.document.path.read_text()
    host.resize(*original_size)
    print("PASS native GTK tab drag, rejoin, reading position, unsaved edit and undo", flush=True)


def check_file_drop(window):
    files = [scratch / "Drop A.md", scratch / "Drop B.markdown"]
    for path in files:
        path.write_text("# " + path.stem + ("\n\n" + "\n\n".join(f"Paragraph {i}" for i in range(80)) if path == files[0] else ""))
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
        wait_for(lambda: set(files) <= {w.document.path for w in app.pages() if w.ready}, "open both dropped documents")
    finally:
        source.destroy()
    assert app.workspaces() == [window.get_toplevel()]
    assert len(app.pages()) == 3
    first = app.find_page(files[0])
    assert app.open_document(files[0]) is first and len(app.pages()) == 3
    host = first.get_toplevel()
    assert host.active_page is first
    focus_document(window)
    press("key", "ctrl+Tab")
    wait_for(lambda: host.active_page is first, "Ctrl+Tab switches to next document")
    second = app.find_page(files[1])
    host.edit_group(first, 200)
    wait_for(lambda: evaluate(first, "document.getElementById('tab-groups').open"), "native group editor")
    evaluate(first, """(() => {
      const d=document.getElementById('tab-groups');
      d.querySelector('input').value='沿海路线';
      d.querySelectorAll('.ws-pages input')[2].click();
      d.querySelectorAll('.ws-colors button')[2].click();
      d.querySelector('.ws-confirm').click(); return true;
    })()""")
    wait_for(lambda: first.group and first.group is second.group, "tab group membership")
    assert first.group["color"] == 2 and first.group["name"] == "沿海路线"
    assert host.group_overlay and first.group_tint == second.group_tint
    first.chip.clicked()
    wait_for(lambda: not second.get_visible(), "collapse grouped tabs")
    host.cycle(1)
    wait_for(lambda: second.get_visible() and host.active_page is second, "switch into folded group")
    host.assign_group(dict(id=first.group["id"], name="", keys=[], color=0))
    assert not first.group and not second.group
    first.present()
    drag_tab(second, first, within=True)
    wait_for(lambda: first.group and first.group is second.group, "native drag to group tabs", timeout=5)
    host.assign_group(dict(id=first.group["id"], name="", keys=[], color=0))
    print("PASS GTK drag to group, fold, open, ungroup", flush=True)
    first.present()
    check_tab_transfer(host, first, second)
    # This button was constructed by a previous owner of the tab.
    host.notebook.get_tab_label(first).get_children()[-1].clicked()
    wait_for(lambda: first not in app.pages(), "close transferred document")
    second.present()
    app.close_page(second)
    wait_for(lambda: app.pages() == [window], "close dropped tabs, keeping original editor")
    print("PASS dragging two Markdown files opens adjacent tabs, reuse, keyboard switch and detach", flush=True)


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
    offset_x, offset_y = window.web.translate_coordinates(window.get_toplevel(), 0, 0)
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
    offset_x, offset_y = window.web.translate_coordinates(window.get_toplevel(), 0, 0)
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
os.environ["INKLEAF_HISTORY_DIR"] = str(scratch / "snapshots")
document = scratch / "Smoke 文档.md"
marker = "linux-installed-editor-change"
image = scratch / "pixel.png"
image.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jDUEAAAAASUVORK5CYII="))
code = "void review() {\n  return;\n}"
original = ("# 已安装的轻页\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n"
            "~~~mermaid\nflowchart LR\nA --> B\n~~~\n\n![Pixel](pixel.png)\n\n"
            f"~~~cpp\n{code}\n~~~\n\n" + "\n\n".join(f"Observation {number}." for number in range(40))
            + "\n\nLast paragraph.\n").replace("\n", "\r\n")
if "--code-edit-only" in sys.argv:
    def sample(extra):
        return "~~~json\n" + json.dumps(dict(lantern="amber", ribbon="linen", swatches=extra),
                                          indent=2) + "\n~~~"
    filler = "\n\n".join("Studio page %d" % i for i in range(25))
    original = "\n\n".join(["# Paper studio", filler, sample(["green"]), filler,
                             sample(["indigo " * 80] + ["blue"] * 40), filler]) + "\n"
document.write_bytes(codecs.BOM_UTF8 + original.encode())
if "--large-text" in sys.argv:
    Gtk.Settings.get_default().set_property("gtk-xft-dpi", 120 * 1024)
app = InkLeaf()
app.register(None)
app.hold()
print(f"Python {sys.version.split()[0]}, WebKitGTK {WebKit2.get_major_version()}.{WebKit2.get_minor_version()}."
      f"{WebKit2.get_micro_version()} (GI {WEBKIT_API})", flush=True)
window = open_file()
if "--freeze-only" in sys.argv:
    # Xvfb has no window manager here. Focus the installed window before
    # measuring the caption, and let the initial WebKit layout finish.
    focus_document(window)
    wait_for(lambda: window.caption.get_mapped() and evaluate(window,
             "document.hasFocus() && document.fonts.status === 'loaded'"), "visible GTK tab")
    deadline = time.monotonic() + 0.35
    wait_for(lambda: time.monotonic() >= deadline, "GTK tab layout")
    x, y = center(window.caption)
    host = window.get_toplevel()
    press("mousemove", str(x - 3), str(y), "sleep", "0.1", "mousemove", str(x), str(y))
    try:
        wait_for(lambda: evaluate(window, "document.querySelector('#document-tab-tip:not([hidden]) strong')?.textContent || ''")
                 == document.name, "GTK tab shows the full filename", timeout=6)
    except AssertionError:
        print("Tab hover", (x, y), center(window.caption), "native hit", bool(host.hover_tab),
              evaluate(window, "[document.hasFocus(), document.visibilityState, typeof ink.tabTip, "
                       "document.querySelector('#document-tab-tip')?.outerHTML]"), flush=True)
        raise
    press("mousemove", str(x), str(y + 100))
    wait_for(lambda: evaluate(window, "document.querySelector('#document-tab-tip').hidden"), "dismiss GTK tab tip")
    script = Path(__file__).with_name("table-freeze.js").read_text()
    evaluate(window, "(async()=>{" + script + "})().then(ok=>window.freezeTest={ok},"
                     "e=>window.freezeTest={error:String(e)}); true")
    result = wait_for(lambda: evaluate(window, "window.freezeTest || null"), "frozen table", timeout=25)
    assert result.get("ok") is True, result
    print("PASS tab tooltip, frozen rows and columns in WebKitGTK", flush=True)
    window.get_toplevel().destroy()
    app.release()
    sys.exit(0)
if "--parity-only" in sys.argv:
    evaluate(window, Path(__file__).with_name("desktop-parity.js").read_text())
    result = wait_for(lambda: evaluate(window, "window.desktopParity"), "cross-platform document", timeout=25)
    print("Desktop parity:", json.dumps(result, sort_keys=True), flush=True)
    assert result and "error" not in result and all(value is True for value in result.values()), result
    window.get_toplevel().destroy()
    app.release()
    sys.exit(0)
if "--code-edit-only" in sys.argv:
    if "--zoom" in sys.argv:
        window.web.set_zoom_level(1.3)
    print("Test DPI", Gtk.Settings.get_default().get_property("gtk-xft-dpi") / 1024,
          "WebView zoom", window.web.get_zoom_level(), flush=True)
    evaluate(window, Path(__file__).with_name("code-edit-metrics.js").read_text())
    wid = focus_document(window)
    dx, dy = window.web.translate_coordinates(window.get_toplevel(), 0, 0)
    problems = []
    for i in (0, 1):
        evaluate(window, f"editor.vditor.wysiwyg.element.querySelectorAll('[data-type=code-block]')[{i}]"
                         ".scrollIntoView({block:'start'}); true")
        wait_for(lambda: evaluate(window, f"codeEditMetrics({i}, false).visible > 10"), "visible preview")
        def metrics(editing):
            return evaluate(window, f"codeEditMetrics({i}, {str(editing).lower()})")
        preview = metrics(False)
        pt = preview["painted"]
        scale = window.web.get_allocated_width() / evaluate(window, "innerWidth")
        x = str(round(dx + (pt["left"] + 3) * scale))
        y = str(round(dy + (pt["top"] + pt["glyphHeight"] / 2) * scale))
        press("mousemove", "--window", wid, x, y, "click", "1")
        wait_for(lambda: metrics(True)["selected"], "caret inside code after real click")
        # Allow the legacy highlighter and the gutter observer to finish painting.
        until = time.monotonic() + .5
        wait_for(lambda: time.monotonic() >= until, "code paint")
        edit = metrics(True)
        print("Code block", i, "preview", preview, "editing", edit, flush=True)
        for key in ("glyphWidth", "glyphHeight", "spacing"):
            for layer in ("painted", "raw"):
                if abs(edit[layer][key] - preview["painted"][key]) > 1:
                    problems.append((i, layer, key, preview["painted"][key], edit[layer][key]))
        press("click", "5")
        until = time.monotonic() + .65
        wait_for(lambda: time.monotonic() >= until, "wheel settles")
        moved = metrics(True)
        print("Wheel", i, {k: moved[k] for k in ("scroll","inner","parentScroll","top","painted","mirrorInner")}, flush=True)
        if i == 0:
            if abs(moved["scroll"] - edit["scroll"]) < 8:
                problems.append((i, "short block did not pass wheel to document"))
        else:
            if abs(edit["height"] - preview["height"]) > 2:
                problems.append((i, "code viewport grew on click", preview["height"], edit["height"]))
            if max(moved["inner"] - edit["inner"], moved["parentScroll"] - edit["parentScroll"]) < 8:
                problems.append((i, "long code block did not scroll internally"))
        if abs(moved["painted"]["top"] - moved["raw"]["top"]) > 1:
            problems.append((i, "painted code detached from editable glyphs on scroll"))
        if i == 1:
            if moved["inner"] > edit["inner"]:
                press("click", "4")
                wait_for(lambda: metrics(True)["inner"] < moved["inner"] - 5, "reverse inner wheel")
                # Use real wheel events throughout, then let the next one reach the document.
                end = edit["content"] - edit["visible"]
                for _ in range(30):
                    if metrics(True)["inner"] >= end - 1:
                        break
                    press("click", "5")
                wait_for(lambda: metrics(True)["inner"] >= end - 1, "last line of code")
                boundary = metrics(True)
                press("click", "5")
                wait_for(lambda: metrics(True)["scroll"] > boundary["scroll"] + 5, "wheel beyond final code line")
                print("Reached end of code", boundary["inner"], "of", end, flush=True)
            press("type", "q")
            wait_for(lambda: "q" in evaluate(window, "window.ink.snapshot()"), "typing after scrolling")
    window.get_toplevel().destroy()
    app.release()
    assert not problems, problems
    print("PASS code preview, caret, paint and native scroll", flush=True)
    sys.exit(0)
assert evaluate(window, "Boolean(document.querySelector('.vditor-reset table td'))")
wait_for(lambda: evaluate(window, "Boolean(document.querySelector('.vditor-reset img')?.naturalWidth)"), "relative image")
if "--wheel-only" in sys.argv:
    check_wheel_over_table_divider(window)
    window.get_toplevel().destroy()
    app.release()
    sys.exit(0)
links = Path(__file__).with_name("link-panel.js").read_text()
evaluate(window, """(async () => {
    const doc = window.ink.snapshot();
    try { return await (async () => {""" + links + """})(); }
    finally { window.ink.load(doc); }
})().then(ok => window.linkCheck = {ok}, error => window.linkCheck = {error: String(error)}); true""")
link_check = wait_for(lambda: evaluate(window, "window.linkCheck || null"), "editing and cancelling links")
assert link_check == {"ok": True}, link_check
print("PASS link drafts, empty confirmations and undo in WebKitGTK", flush=True)
evaluate(window, Path(__file__).with_name("document-scroll.js").read_text())
scroll = wait_for(lambda: evaluate(window, "window.inkScrollReport || null"), "long document scroll", timeout=45)
assert "error" not in scroll, scroll
print("Document scroll:", json.dumps(scroll), flush=True)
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
checks = []
native_check = app.updater.check
app.updater.check = lambda host, automatic=False: checks.append((host, automatic))
try:
    assert evaluate(window, """(() => {
        document.getElementById('settings-tab-updates').click();
        const auto = document.getElementById('settings-automatic');
        if (!auto.getClientRects().length || auto.checked || document.getElementById('settings-check').textContent !== '检查更新') return false;
        document.getElementById('settings-check').click();
        auto.click(); return true;
    })()""")
    wait_for(lambda: (window.get_toplevel(), False) in checks and app.updater.automatic, "integrated update and persisted preference")
    assert json.loads(app.updater.config.read_text())["automatic"]
    evaluate(window, "document.getElementById('settings-automatic').click(); document.getElementById('settings-tab-general').click(); true")
    wait_for(lambda: not app.updater.automatic, "automatic update preference switched off")
finally:
    app.updater.check = native_check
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
offset_x, offset_y = window.web.translate_coordinates(window.get_toplevel(), 0, 0)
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
saved += "\r\n\r\n潮汐记录已更新\r\n".encode()
document.write_bytes(saved)
wait_for(lambda: evaluate(window, "!document.getElementById('external-file').hidden"), "external change banner")
assert "潮汐记录已更新" not in window.current
assert evaluate(window, """(() => {
  const panel = document.getElementById('document-outline').getBoundingClientRect();
  const notice = document.getElementById('external-file').getBoundingClientRect();
  const top = editor.vditor.toolbar.element.getBoundingClientRect().bottom;
  return (!panel.width || (panel.top === top && notice.left >= panel.right)) &&
    notice.bottom <= editor.vditor.wysiwyg.element.parentElement.getBoundingClientRect().top;
})()""")
press("key", "ctrl+r")
wait_for(lambda: "潮汐记录已更新" in window.current and not window.saving, "Ctrl+R after external change")
assert window.current == window.document.saved and document.read_bytes() == saved
assert evaluate(window, "window.ink.snapshot().includes('潮汐记录已更新')")
tools = window.get_toplevel().notebook.get_action_widget(Gtk.PackType.END)
refresh = next(b for b in tools.get_children() if isinstance(b, Gtk.Button) and b.get_label() == "刷新")
saved += "\r\n灯塔亮灯\r\n".encode()
document.write_bytes(saved)
refresh.clicked()
wait_for(lambda: "灯塔亮灯" in window.current and not window.saving, "reload button on current tab")
assert evaluate(window, "window.ink.snapshot().includes('灯塔亮灯')")
assert document.read_bytes() == saved
evaluate(window, "document.getElementById('open-history').click(); true")
wait_for(lambda: evaluate(window, "document.querySelectorAll('#local-history nav button').length >= 3"), "local versions")
evaluate(window, "document.querySelectorAll('#local-history nav button')[1].click(); true")
wait_for(lambda: evaluate(window, "!document.querySelector('#local-history .ws-confirm').disabled"), "previous version available")
evaluate(window, "document.getElementById('manage-history').click(); true")
wait_for(lambda: evaluate(window, "!document.querySelector('#history-storage [data-scope=current]').disabled"), "history size")
wid = focus_document(window)
x, y = evaluate(window, """(() => {
    const box = document.getElementById('history-storage');
    box.querySelector('[data-scope=all]').click();
    box.querySelector('.ws-foot button').click();
    box.querySelector('[data-scope=current]').click();
    const r = box.querySelector('.ws-foot button:last-child').getBoundingClientRect();
    return [r.x+r.width/2,r.y+r.height/2];
})()""")
ox, oy = window.web.translate_coordinates(window.get_toplevel(), 0, 0)
press("mousemove", "--window", wid, str(round(ox+x)), str(round(oy+y)), "click", "1")
wait_for(lambda: evaluate(window, "document.querySelectorAll('#local-history nav button').length===1 && document.querySelector('#history-storage [role=status]').textContent.includes('已清理')"), "history cleanup")
evaluate(window, "document.getElementById('history-storage').close(); document.getElementById('local-history').close(); true")
assert document.read_bytes() == saved
print("PASS image viewer, Ctrl-click and current-file history cleanup", flush=True)
focus_document(window)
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
# Titlebar close and upgrade share the same review. Respect a later Cancel
# even after another page's discard, including pages in a detached window.
other = scratch / "Other.md"
other.write_text("# Original", encoding="utf-8")
second = app.open_document(other)
wait_for(lambda: second.ready, "second tab ready")
host = reopened.get_toplevel()
assert host is second.get_toplevel()
label = host.notebook.get_tab_label(second)
target = host.create_drag_window(host.notebook, second, 64, 64)
host.notebook.detach_tab(second)
target.append_page(second, label)
assert second.get_toplevel() is not host
for page, value in [(reopened, "latest editor revision"), (second, "second editor revision")]:
    evaluate(page, "window.ink.load(" + json.dumps("# " + value) + "); true")
reviewed = []
def decide(prompt, *choices):
    assert "保存对「" in prompt
    reviewed.append(prompt)
    return Gtk.ResponseType.NO if len(reviewed) == 1 else Gtk.ResponseType.CANCEL
reopened.alert = second.alert = decide
host.close()
wait_for(lambda: len(reviewed) == 2 and not app.reviewing, "cancel quit after first review")
assert len(app.pages()) == 2 and len(app.workspaces()) == 2
assert "latest editor revision" in evaluate(reopened, "window.ink.snapshot()")
assert "second editor revision" in evaluate(second, "window.ink.snapshot()")
assert document.read_bytes() == saved and other.read_text() == "# Original"
# Direct an update through the normal pre-install review; a failed install
# releases all surfaces and retains the same live editors and unsaved changes.
reviewed.clear()
contexts = []
assert app.prepare_update(host, contexts.append)
wait_for(lambda: len(reviewed) == 2 and not app.reviewing, "cancel upgrade")
assert not contexts
second.alert = reopened.alert = lambda *args: Gtk.ResponseType.NO
assert app.prepare_update(host, contexts.append)
wait_for(lambda: bool(contexts), "prepared update")
assert app.reviewing and contexts[0]() == [([str(other)], 0), ([str(document)], 0)]
assert all(not w.get_child().get_sensitive() for w in app.workspaces())
app.release_update_review()
assert all(w.get_child().get_sensitive() for w in app.workspaces())
reopened.alert = second.alert = lambda *args: Gtk.ResponseType.YES
host.close()
wait_for(lambda: not app.workspaces(), "close quits all windows after saving all documents")
assert "latest editor revision" in document.read_text(encoding="utf-8-sig")
assert "second editor revision" in other.read_text()
print("PASS native close/upgrade preserves both tabs on cancel, then saves all and exits", flush=True)
app.release()
print("PASS desktop file and clipboard operations: CLI open, local image, settings, code copy, Ctrl+S, BOM/CRLF, Ctrl+W and reopen.", flush=True)
assert not report["failures"], report
print("PASS installed Linux desktop and WebKit layout.")
