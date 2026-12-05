#!/usr/bin/python3
import base64
import json
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
try:
    gi.require_version("WebKit2", "4.1")
    WEBKIT_API = "4.1"
except ValueError:
    gi.require_version("WebKit2", "4.0")
    WEBKIT_API = "4.0"
gi.require_version("Soup", "3.0" if WEBKIT_API == "4.1" else "2.4")
from gi.repository import Gdk, Gio, GLib, Gtk, Soup, WebKit2

from document import Document, write_atomically


ASSETS = Path("/usr/share/inkleaf")
PAGE = "inkdoc://local/.inkleaf-editor.html"
RELEASES = "https://github.com/bigbrotherwei/InkLeaf/releases"
PREFERENCES = Path(GLib.get_user_config_dir()) / "inkleaf" / "settings.json"
IMAGE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
               ".webp": "image/webp", ".avif": "image/avif", ".bmp": "image/bmp", ".svg": "image/svg+xml"}
ASSET_TYPES = {**IMAGE_TYPES, ".css": "text/css", ".js": "text/javascript", ".woff": "font/woff",
               ".woff2": "font/woff2", ".ttf": "font/ttf"}


def child_file(directory, name):
    directory = directory.resolve()
    path = (directory / name.lstrip("/")).resolve()
    if directory not in path.parents or not path.is_file():
        raise ValueError("文件不存在")
    return path


def serve_resource(request, _data=None):
    try:
        url = urlsplit(request.get_uri())
        if url.scheme == "inkui" and url.netloc == "bundle":
            path = child_file(ASSETS, unquote(url.path))
            mime = ASSET_TYPES[path.suffix.lower()]
        elif request.get_uri() == PAGE:
            path, mime = ASSETS / "Web/index.html", "text/html; charset=utf-8"
        elif url.scheme == "inkdoc" and url.netloc == "local":
            document = request.get_web_view().get_toplevel().document
            if not document.path:
                raise ValueError("请先保存文档")
            path = child_file(document.path.parent, unquote(url.path))
            mime = IMAGE_TYPES[path.suffix.lower()]
        else:
            raise ValueError("未知地址")
        stream = Gio.File.new_for_path(str(path)).read(None)
        length = path.stat().st_size
        if not hasattr(request, "finish_with_response"):
            request.finish(stream, length, mime)
            return
        response = WebKit2.URISchemeResponse.new(stream, length)
        headers = Soup.MessageHeaders.new(Soup.MessageHeadersType.RESPONSE)
        headers.append("Access-Control-Allow-Origin", "*")
        headers.append("Content-Type", mime)
        headers.append("X-Content-Type-Options", "nosniff")
        response.set_http_headers(headers)
        response.set_content_type(mime)
        response.set_status(200, "OK")
        request.finish_with_response(response)
    except (AttributeError, GLib.Error, KeyError, OSError, ValueError):
        request.finish_error(GLib.Error.new_literal(Gio.io_error_quark(), "未找到此资源", Gio.IOErrorEnum.NOT_FOUND))


def read_preferences():
    try:
        prefs = json.loads(PREFERENCES.read_text(encoding="utf-8"))
        return prefs if isinstance(prefs, dict) else {}
    except (ValueError, OSError):
        return {}


class EditorWindow(Gtk.ApplicationWindow):
    def __init__(self, app, document):
        super().__init__(application=app)
        self.document = document
        self.current = document.saved
        self.ready = False
        self.pending = None
        self.zoom = 100
        self.set_default_size(1120, 780)
        self.set_icon_name("inkleaf")
        layout = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        self.add(layout)
        self.accels = Gtk.AccelGroup()
        self.add_accel_group(self.accels)
        bar = Gtk.MenuBar()
        menu = Gtk.Menu()
        file_item = Gtk.MenuItem.new_with_label("文件")
        file_item.set_submenu(menu)
        bar.append(file_item)
        for title, keys, action in (("新建", "<Primary>n", app.new_document),
                                    ("打开…", "<Primary>o", self.open_file),
                                    ("保存", "<Primary>s", lambda: self.flush("save")),
                                    ("另存为…", "<Primary><Shift>s", lambda: self.flush("saveAs")),
                                    ("关闭", "<Primary>w", self.close)):
            item = Gtk.MenuItem.new_with_label(title)
            key, mods = Gtk.accelerator_parse(keys)
            item.add_accelerator("activate", self.accels, key, mods, Gtk.AccelFlags.VISIBLE)
            item.connect("activate", lambda _, callback=action: callback())
            menu.append(item)
        edit_menu = Gtk.Menu()
        edit_item = Gtk.MenuItem.new_with_label("编辑")
        edit_item.set_submenu(edit_menu)
        bar.append(edit_item)
        for title, keys, script in (("查找…", "<Primary>f", "window.ink.find.open(false)"),
                                    ("替换…", "<Primary>h", "window.ink.find.open(true)"),
                                    ("设置…", "<Primary>comma", "window.ink.settings.open()")):
            item = Gtk.MenuItem.new_with_label(title)
            key, mods = Gtk.accelerator_parse(keys)
            item.add_accelerator("activate", self.accels, key, mods, Gtk.AccelFlags.VISIBLE)
            item.connect("activate", lambda _, source=script: self.ready and self.script(source))
            edit_menu.append(item)
        layout.pack_start(bar, False, False, 0)
        manager = WebKit2.UserContentManager.new()
        manager.connect("script-message-received::leaf", self.on_message)
        manager.register_script_message_handler("leaf")
        bridge = (Path(__file__).with_name("clipboard.js")).read_text(encoding="utf-8")
        manager.add_script(WebKit2.UserScript.new(bridge, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                           WebKit2.UserScriptInjectionTime.START, [PAGE], None))
        self.web = WebKit2.WebView(web_context=app.context, user_content_manager=manager)
        self.web.connect("decide-policy", self.policy)
        self.web.connect("web-process-terminated", self.web_terminated)
        layout.pack_end(self.web, True, True, 0)
        self.connect("delete-event", self.closing)
        self.refresh()
        self.show_all()
        self.web.load_uri(PAGE)

    def script(self, source, callback=None):
        current_api = hasattr(self.web, "evaluate_javascript")

        def complete(web, task, _data):
            try:
                result = (web.evaluate_javascript_finish(task) if current_api else
                          web.run_javascript_finish(task).get_js_value())
            except GLib.Error as error:
                callback(None, error)
            else:
                callback(result, None)

        finished = complete if callback else None
        if current_api:
            self.web.evaluate_javascript(source, -1, None, None, None, finished, None)
        else:
            self.web.run_javascript(source, None, finished, None)

    def refresh(self):
        title = self.document.path.name if self.document.path else "未命名"
        saved = self.current == self.document.saved
        self.set_title(("" if saved else "● ") + title + " — 轻页")
        if self.ready:
            state = None if not self.document.path and saved else saved
            self.script(f"window.ink.setDocumentInfo({json.dumps(title)}, {json.dumps(state)}, {self.zoom})")

    def policy(self, web, decision, kind):
        if kind in (WebKit2.PolicyDecisionType.NAVIGATION_ACTION, WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION):
            if kind == WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION or decision.get_navigation_action().get_request().get_uri() != PAGE:
                decision.ignore()
                return True
        return False

    def web_terminated(self, web, reason):
        self.ready = False
        self.pending = None
        self.alert("编辑器已停止，可重新打开文档。")

    def alert(self, message, choices=(("确定", Gtk.ResponseType.OK),)):
        dialog = Gtk.MessageDialog(transient_for=self, modal=True, message_type=Gtk.MessageType.INFO, text=message)
        for label, response in choices:
            dialog.add_button(label, response)
        answer = dialog.run()
        dialog.destroy()
        return answer

    def choose(self, action, title, name=None, images=False):
        save = action == Gtk.FileChooserAction.SAVE
        dialog = Gtk.FileChooserDialog(title=title, transient_for=self, action=action)
        dialog.add_buttons("取消", Gtk.ResponseType.CANCEL, "保存" if save else "打开", Gtk.ResponseType.OK)
        if self.document.path:
            dialog.set_current_folder(str(self.document.path.parent))
        if save:
            dialog.set_do_overwrite_confirmation(True)
            dialog.set_current_name(name or "未命名.md")
        if images:
            formats = Gtk.FileFilter()
            formats.set_name("图片")
            for mime in set(IMAGE_TYPES.values()) - {"image/svg+xml"}:
                formats.add_mime_type(mime)
            dialog.add_filter(formats)
        answer = dialog.run()
        path = dialog.get_filename() if answer == Gtk.ResponseType.OK else None
        dialog.destroy()
        return Path(path).resolve() if path else None

    def open_file(self):
        path = self.choose(Gtk.FileChooserAction.OPEN, "打开 Markdown 文档")
        if path:
            self.get_application().open_document(path)

    def insert_image(self):
        path = self.choose(Gtk.FileChooserAction.OPEN, "插入图片", images=True)
        if path:
            try:
                mime = IMAGE_TYPES.get(path.suffix.lower())
                if not mime or mime == "image/svg+xml":
                    raise ValueError("请选择 PNG、JPEG、GIF、WebP、AVIF 或 BMP 图片。")
                uri = f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode("ascii")
                self.script(f"window.ink.insertImage({json.dumps(uri)}, {json.dumps(path.stem)})")
            except (OSError, ValueError) as error:
                self.alert(str(error))

    def on_message(self, manager, js):
        if self.web.get_uri() != PAGE:
            return
        message = json.loads(js.get_js_value().to_json(0))
        kind = message.get("type")
        if kind == "copyCode":
            token, text = message.get("id"), message.get("text")
            if type(token) is not int:
                return
            copied = False
            if isinstance(text, str) and "\0" not in text:
                try:
                    clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
                    clipboard.set_text(text, -1)
                    clipboard.store()
                    copied = True
                except (GLib.Error, UnicodeError):
                    pass
            self.script(f"window.inkLeafClipboard.finish({token}, {json.dumps(copied)})")
        elif kind == "boot":
            self.ready = True
            self.script(f"window.ink.load({json.dumps(self.current)})")
            self.refresh()
            self.web.grab_focus()
        elif kind == "edit":
            self.current = message["value"]
            self.refresh()
        elif kind == "save":
            self.flush("save")
        elif kind == "flushed" and self.pending:
            operation, self.pending = self.pending, None
            self.current = message["value"]
            self.finish_operation(operation)
        elif kind == "flushError" and self.pending:
            self.pending = None
            self.alert("无法保存文档。" + str(message.get("message", "")))
        elif kind == "image":
            self.insert_image()
        elif kind in ("link", "settingsCheckUpdates"):
            url = RELEASES if kind == "settingsCheckUpdates" else message.get("url", "")
            if urlsplit(url).scheme in ("https", "http", "mailto"):
                try:
                    Gtk.show_uri_on_window(self, url, Gdk.CURRENT_TIME)
                except GLib.Error as error:
                    self.alert(error.message)
        elif kind in ("zoomIn", "zoomOut", "zoomReset"):
            self.zoom = 100 if kind == "zoomReset" else max(50, min(200, self.zoom + (10 if kind == "zoomIn" else -10)))
            self.web.set_zoom_level(self.zoom / 100)
            self.refresh()
        elif kind == "settingsGet":
            metadata = {"version": (ASSETS / "version").read_text().strip(), "updates": "releases"}
            self.script(f"window.ink.settings.apply({json.dumps(read_preferences())}, {json.dumps(metadata)})")
        elif kind == "settingsSave" and isinstance(message.get("value"), dict):
            try:
                PREFERENCES.parent.mkdir(parents=True, exist_ok=True)
                write_atomically(PREFERENCES, json.dumps(message["value"]).encode("utf-8"))
            except OSError as error:
                self.alert("无法保存设置。" + str(error))

    def flush(self, operation):
        if not self.ready or self.pending:
            return
        self.pending = operation
        self.script("""window.ink.flush().then(
            value => window.webkit.messageHandlers.leaf.postMessage({type:'flushed', value}),
            error => window.webkit.messageHandlers.leaf.postMessage({type:'flushError', message:String(error)}))""")

    def finish_operation(self, operation):
        if operation == "close":
            if self.current == self.document.saved:
                self.destroy()
                return
            answer = self.alert("保存对文档的修改？", (("取消", Gtk.ResponseType.CANCEL),
                                ("放弃修改", Gtk.ResponseType.NO), ("保存", Gtk.ResponseType.YES)))
            if answer == Gtk.ResponseType.NO:
                self.destroy()
                return
            if answer != Gtk.ResponseType.YES:
                return
        destination = self.document.path
        if not destination or operation == "saveAs":
            destination = self.choose(Gtk.FileChooserAction.SAVE, "保存 Markdown 文档",
                                      destination.name if destination else None)
        if destination:
            try:
                if self.document.externally_changed(destination):
                    answer = self.alert("磁盘上的文件已更改。要覆盖它吗？", (("取消", Gtk.ResponseType.CANCEL),
                                        ("覆盖", Gtk.ResponseType.YES)))
                    if answer != Gtk.ResponseType.YES:
                        return
                self.document.save(destination, self.current)
                self.refresh()
                if operation == "close":
                    self.destroy()
                else:
                    self.script("window.ink.showSavedNotice()")
            except (OSError, UnicodeError) as error:
                self.alert("保存失败。" + str(error))

    def closing(self, *_):
        if self.ready:
            self.flush("close")
            return True
        return False


class InkLeaf(Gtk.Application):
    def __init__(self):
        super().__init__(application_id="io.github.bigbrotherwei.InkLeaf", flags=Gio.ApplicationFlags.HANDLES_OPEN)

    def do_startup(self):
        Gtk.Application.do_startup(self)
        self.context = WebKit2.WebContext.get_default()
        security = self.context.get_security_manager()
        for scheme in ("inkui", "inkdoc"):
            self.context.register_uri_scheme(scheme, serve_resource)
            security.register_uri_scheme_as_secure(scheme)
            security.register_uri_scheme_as_cors_enabled(scheme)

    def new_document(self):
        return EditorWindow(self, Document())

    def open_document(self, path):
        for window in self.get_windows():
            if window.document.path == Path(path).resolve():
                window.present()
                return window
        try:
            return EditorWindow(self, Document(path))
        except (OSError, ValueError) as error:
            window = self.get_active_window() or self.new_document()
            window.alert("打开失败。" + str(error))
            return window

    def do_activate(self):
        self.new_document().present()

    def do_open(self, files, count, hint):
        for item in files:
            if item.get_path():
                self.open_document(item.get_path()).present()


if __name__ == "__main__":
    sys.exit(InkLeaf().run(sys.argv))
