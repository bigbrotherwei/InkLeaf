"""Focused source-tree checks for Linux image storage and export. Pass --gtk under Xvfb for WebKit."""
import base64
import codecs
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import zlib
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
INSTALLED = "--installed" in sys.argv
sys.path.insert(0, "/usr/lib/inkleaf" if INSTALLED else str(ROOT / "Linux"))
from document import Document, parent_image

def sample_image():
    # Give Poppler a recognizable, non-uniform raster; a solid pixel may be optimized to a fill.
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    rows = b"".join(b"\0" + bytes(v for x in range(64) for v in (4*x, 3*y, x+y)) for y in range(48))
    data = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 64, 48, 8, 2, 0, 0, 0)) +
            chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))
    return base64.b64encode(data).decode("ascii")


PNG = sample_image()
DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMIaXgAAALgAbWLJyRIAAAAAElFTkSuQmCC"


def check_files(scratch):
    folder = scratch / "project" / "笔记 #50%"
    folder.mkdir(parents=True)
    for level, data in [(1, DOT), (2, PNG)]:
        parent = folder.parents[level - 1] / "maps"
        parent.mkdir()
        (parent / "图 #1.png").write_bytes(base64.b64decode(data))
        assert parent_image(folder, f"{level}/maps/图 #1.png").read_bytes() == base64.b64decode(data)
    (scratch / "maps/note.txt").write_bytes(b"not a picture")
    (folder.parent / "maps/link.png").symlink_to(scratch / "maps/图 #1.png")
    for bad in ["2/maps/note.txt", "1/maps/link.png", "1/../maps/图 #1.png", "999/missing.png", "0/maps/图 #1.png"]:
        try:
            parent_image(folder, bad)
        except ValueError:
            continue
        raise AssertionError(bad)
    print("PASS relative parent image resolution, same names, encoded characters and rejected paths", flush=True)
    source = folder / "游记.md"
    original = codecs.BOM_UTF16_LE + "正文\r\n".encode("utf-16-le")
    source.write_bytes(original)
    photo = folder / "图 (1).png"
    photo.write_bytes(base64.b64decode(PNG))
    doc = Document(source)
    assert doc.selected_image(photo) == photo.name
    assert not (folder / "游记.assets").exists()
    external = scratch / photo.name
    external.write_bytes(photo.read_bytes())
    references = {doc.selected_image(external), doc.transferred_image("../图 (1).png", "data:image/png;base64," + PNG)}
    assert len(references) == 2
    for ref in references:
        assert (folder / ref).parent == folder / "游记.assets"
        assert (folder / ref).read_bytes() == photo.read_bytes()
    assert doc.export_base(folder / "副本.md") == ""
    base = doc.export_base(scratch / "exports" / "副本.md")
    assert "#" not in base and "%25" in base
    assert (scratch / "exports" / unquote(base)).resolve() == folder
    assert doc.encoded(doc.saved) == original
    assert doc.encoded("改动\n") == codecs.BOM_UTF16_LE + "改动\r\n".encode("utf-16-le")
    assert source.read_bytes() == original and doc.saved == "正文\n"

    other = folder / "其他.md"
    other.touch()
    (folder / "其他.assets").symlink_to(scratch, target_is_directory=True)
    try:
        Document(other).selected_image(external)
    except OSError:
        pass
    else:
        raise AssertionError("An asset symlink must never redirect image writes")
    print("PASS relative image selection, external copy, pasted image, collision, symlink, export path and encoding", flush=True)


def check_gtk(scratch):
    os.environ["XDG_CONFIG_HOME"] = str(scratch / "config")
    import inkleaf
    from inkleaf import GLib, Gtk

    if not INSTALLED:
        inkleaf.ASSETS = scratch / "app"
        inkleaf.ASSETS.mkdir()
        for name in ("Web", "Vendor"):
            shutil.copytree(ROOT / name, inkleaf.ASSETS / name)
        (inkleaf.ASSETS / "version").write_text("test")
    print("GTK", Gtk.get_major_version(), Gtk.get_minor_version(), "WebKit", inkleaf.WEBKIT_API,
          "app", inkleaf.ASSETS, (inkleaf.ASSETS / "version").read_text().strip(), flush=True)
    app = inkleaf.InkLeaf()
    app.register(None)
    app.hold()
    folder = scratch / "project" / "笔记 #50%"
    source = folder / "原文.md"
    original = "# Coast Report\n\nShoreline observations\n\n![Local photograph](%E5%9B%BE%20%281%29.png)\n"
    source.write_text(original, encoding="utf-8")
    page = app.open_document(source)

    def wait_for(test, label):
        deadline = time.monotonic() + 55
        context = GLib.MainContext.default()
        while time.monotonic() < deadline:
            while context.pending():
                context.iteration(False)
            result = test()
            if result:
                return result
            time.sleep(.02)
        raise AssertionError(label)

    def js(script):
        result = []
        page.script(script, lambda value, error: result.append((value, error)))
        value, error = wait_for(lambda: result and result[0], "JavaScript result")
        assert not error, error
        return json.loads(value.to_json(0))

    alerts = []
    page.alert = lambda message, *args: alerts.append(message)
    wait_for(lambda: page.ready and js("window.ink.ready"), "WebKit startup")
    wait_for(lambda: js("document.querySelector('.vditor-wysiwyg img')?.naturalWidth"), "local image")
    tools = page.get_toplevel().notebook.get_action_widget(Gtk.PackType.END)
    refresh = next(b for b in tools.get_children() if isinstance(b, Gtk.Button) and b.get_label() == "刷新")
    assert refresh.get_mapped()
    samples = js(Path(__file__).with_name("image-refresh.js").read_text())
    photo = folder / "图 (1).png"
    for color in ("blue", "red"):
        photo.write_bytes(base64.b64decode(samples[color]))
        refresh.clicked()
        wait_for(lambda: not page.saving and js(f"imageReloadCheck.ready('{color}')"), "stale photo: " + color)
        assert js("imageReloadCheck.compact()"), "Unexpected space below the image controls"
    photo.write_bytes(base64.b64decode(PNG))
    refresh.clicked()
    wait_for(lambda: not page.saving and js("imageReloadCheck.restored()"), "photo restoration")
    assert source.read_text(encoding="utf-8") == original and not alerts, alerts
    print("PASS GTK native refresh, same-size replacement pixels, open preview and compact footer", flush=True)
    tests = Path(__file__).with_name("relative-images.js").read_text()
    js("(" + tests + ")(..." + json.dumps([DOT, PNG]) + ").then(ok=>window.parentsTest={ok},"
       "e=>window.parentsTest={error:String(e)}); true")
    checked = wait_for(lambda: js("window.parentsTest || null"), "parent image display and export")
    assert checked.get("ok"), checked
    target = scratch / "导出 copies"
    target.mkdir()

    def use_chooser(title, suggested, output, start):
        # Gtk.Dialog.run() owns a nested GLib loop. Drive the mapped dialog and its
        # actual response button from that loop, as opposed to replacing page.choose().
        state = {"phase": "find", "error": None}
        deadline = time.monotonic() + 20

        def operate():
            dialog = next((widget for widget in Gtk.Window.list_toplevels()
                           if isinstance(widget, Gtk.FileChooserDialog) and widget.get_mapped()
                           and widget.get_title() == title), None)
            try:
                if time.monotonic() >= deadline:
                    raise AssertionError("Native chooser timed out: " + title + " (" + state["phase"] + ")")
                if dialog is None:
                    return True
                if state["phase"] == "find":
                    assert dialog.get_action() == Gtk.FileChooserAction.SAVE
                    assert dialog.get_current_name() == suggested, (dialog.get_current_name(), suggested)
                    if output is None:
                        dialog.get_widget_for_response(Gtk.ResponseType.CANCEL).clicked()
                        state["phase"] = "done"
                        return False
                    dialog.set_current_folder(str(output.parent))
                    dialog.set_current_name(output.name)
                    state["phase"] = "select"
                    return True
                button = dialog.get_widget_for_response(Gtk.ResponseType.OK)
                if dialog.get_filename() != str(output) or not button.get_sensitive():
                    return True
                state["phase"] = "done"
                button.clicked()
                return False
            except Exception as error:
                state["error"] = error
                if dialog is not None:
                    dialog.response(Gtk.ResponseType.CANCEL)
                return False

        GLib.timeout_add(50, operate)
        start()
        wait_for(lambda: state["phase"] == "done" or state["error"], title)
        if state["error"]:
            raise state["error"]

    def submit_export(fmt, images, suggested, output):
        def submit():
            assert js(f"""
                (() => {{
                  document.querySelector('button[data-type="ink-export"]').click();
                  const panel = document.querySelector('#export-panel');
                  if (!panel.open) return false;
                  panel.querySelector('input[value="{fmt}"]').click();
                  const toggle = panel.querySelector('#export-images');
                  if (toggle.checked !== {json.dumps(images)}) toggle.click();
                  panel.querySelector('#export-name').value = {json.dumps(suggested)};
                  panel.querySelector('button[type=submit]').click();
                  return !panel.open;
                }})()
            """)
        title = "导出 " + ("Markdown" if fmt == "markdown" else fmt.upper())
        use_chooser(title, suggested, output, submit)

    submit_export("pdf", True, "取消.pdf", None)
    assert page.export_request is None and not list(target.iterdir())
    print("PASS native GTK save window canceled without writing a file", flush=True)
    for fmt, extension in (("markdown", ".md"), ("html", ".html"), ("pdf", ".pdf")):
        for images in (False, True):
            output = target / (fmt + " 最终 " + str(images) + extension)
            submit_export(fmt, images, "审阅稿" + extension, output)
            wait_for(lambda: output.exists() or alerts, "GTK " + output.name)
            assert not alerts, alerts
            if fmt == "pdf":
                text = subprocess.check_output(["pdftotext", str(output), "-"], text=True)
                assert "Shoreline observations" in text, text
                assert ("Local photograph" in text) == (not images), text
                listing = subprocess.check_output(["pdfimages", "-list", str(output)], text=True)
                rasters = [line.split() for line in listing.splitlines() if line.split()[:1] == ["1"]]
                assert any(row[2] == "image" for row in rasters) == images, listing
                print("PASS WebKitGTK PDF text and raster count", len(rasters), "images enabled:", images, flush=True)
            else:
                content = output.read_text(encoding="utf-8")
                assert (("data:image/png;base64," + PNG) in content) == images, output
                if not images:
                    assert "../" in content
    # Leave off .md so the chooser accepts a nonexistent path. The application's
    # extension/overwrite handling then resolves it to the existing open source.
    def confirm(message, *actions):
        alerts.append(message)
        return Gtk.ResponseType.YES
    page.alert = confirm
    submit_export("markdown", True, "冲突.md", source.with_suffix(""))
    assert len(alerts) == 2 and "独立" in alerts[-1], alerts
    assert source.read_text(encoding="utf-8") == original

    # A canceled first save must not leave files, and retrying the same insertion
    # should produce a real relative reference in the newly saved document.
    page = app.new_document()
    wait_for(lambda: page.ready and js("window.ink.ready"), "new document")
    draft = folder / "草稿.md"
    selected = scratch / "图 (1).png"
    choose_file = page.choose
    # Feed only the source photo; exercise the real Save As dialog twice.
    def choose_photo(action, *args, **kwargs):
        if kwargs.get("images"):
            return selected
        return choose_file(action, *args, **kwargs)
    page.choose = choose_photo
    use_chooser("保存 Markdown 文档", page.title + ".md", None, page.insert_image)
    wait_for(lambda: not page.saving, "canceled first save")
    assert page.document.path is None and not js("window.ink.snapshot().includes('![')")
    use_chooser("保存 Markdown 文档", page.title + ".md", draft, page.insert_image)
    wait_for(lambda: page.document.path == draft and bool(page.current) and ".assets/" in page.current, "relative insertion")
    page.flush("save")
    wait_for(lambda: not page.saving, "save image reference")
    assert ".assets/" in draft.read_text(encoding="utf-8") and "data:image/" not in draft.read_text(encoding="utf-8")
    assert len(list((folder / "草稿.assets").glob("*.png"))) == 1
    page.get_toplevel().destroy()
    app.release()
    print("PASS GTK/WebKit six format/image combinations, source protection, untitled image cancellation and retry", flush=True)


with tempfile.TemporaryDirectory() as directory:
    scratch = Path(directory).resolve()
    check_files(scratch)
    if "--gtk" in sys.argv:
        check_gtk(scratch)
