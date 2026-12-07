"""Focused source-tree checks for Linux image storage and export. Pass --gtk under Xvfb for WebKit."""
import base64
import codecs
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "Linux"))
from document import Document

PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGIGAAAOAAfXb+R4AAAAAElFTkSuQmCC"


def check_files(scratch):
    folder = scratch / "笔记 #50%"
    folder.mkdir()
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
    from inkleaf import GLib

    # Run the source tree against a normal WebKitGTK resource handler, with no installed package.
    inkleaf.ASSETS = scratch / "app"
    inkleaf.ASSETS.mkdir()
    for name in ("Web", "Vendor"):
        shutil.copytree(ROOT / name, inkleaf.ASSETS / name)
    (inkleaf.ASSETS / "version").write_text("test")
    app = inkleaf.InkLeaf()
    app.register(None)
    app.hold()
    folder = scratch / "笔记 #50%"
    source = folder / "原文.md"
    original = "# 原文\n\n![现场](%E5%9B%BE%20%281%29.png)\n"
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
    target = scratch / "exports"
    target.mkdir()
    for format, extension in (("markdown", ".md"), ("html", ".html"), ("pdf", ".pdf")):
        for images in (False, True):
            output = target / (format + "-" + str(images) + extension)
            page.choose = lambda *args: output
            request = {"type": "exportDocument", "format": format, "images": images, "name": output.name}
            js("window.webkit.messageHandlers.leaf.postMessage(" + json.dumps(request) + "); true")
            wait_for(lambda: output.exists() or alerts, "GTK " + output.name)
            assert not alerts, alerts
            if format == "pdf":
                assert output.read_bytes().startswith(b"%PDF-")
            else:
                content = output.read_text(encoding="utf-8")
                assert (("data:image/png;base64," + PNG) in content) == images, output
                if not images:
                    assert "../" in content
    page.choose = lambda *args: source
    page.export_document("markdown")
    assert len(alerts) == 1 and "独立" in alerts[0]
    assert source.read_text(encoding="utf-8") == original

    # A canceled first save must not leave files, and retrying the same insertion
    # should produce a real relative reference in the newly saved document.
    page = app.new_document()
    wait_for(lambda: page.ready and js("window.ink.ready"), "new document")
    draft = folder / "草稿.md"
    selected = scratch / "图 (1).png"
    page.choose = lambda action, *args, **kwargs: selected if kwargs.get("images") else None
    page.insert_image()
    wait_for(lambda: not page.saving, "canceled first save")
    assert page.document.path is None and not js("window.ink.snapshot().includes('![')")
    page.choose = lambda action, *args, **kwargs: selected if kwargs.get("images") else draft
    page.insert_image()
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
