#!/usr/bin/python3
import base64
import hashlib
import json
import math
import sys
import tempfile
import threading
import uuid
from pathlib import Path
from urllib.parse import unquote, urlsplit

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("GdkPixbuf", "2.0")
try:
    gi.require_version("WebKit2", "4.1")
    WEBKIT_API = "4.1"
except ValueError:
    gi.require_version("WebKit2", "4.0")
    WEBKIT_API = "4.0"
gi.require_version("Soup", "3.0" if WEBKIT_API == "4.1" else "2.4")
from gi.repository import Gdk, GdkPixbuf, Gio, GLib, Gtk, Pango, Soup, WebKit2

from document import Document, LocalVersions, IMAGE_TYPES, parent_image, write_atomically
from updater import DesktopUpdater, take_update_session


ASSETS = Path("/usr/share/inkleaf")
PAGE = "inkdoc://local/.inkleaf-editor.html"
PREFERENCES = Path(GLib.get_user_config_dir()) / "inkleaf" / "settings.json"
ASSET_TYPES = {**IMAGE_TYPES, ".css": "text/css", ".js": "text/javascript", ".woff": "font/woff",
               ".woff2": "font/woff2", ".ttf": "font/ttf"}
MARKDOWN_TYPES = {".md", ".markdown", ".mdown", ".mkd", ".mkdn", ".mdwn"}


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
            document = request.get_web_view().get_parent().document
            if not document.path:
                raise ValueError("请先保存文档")
            prefix = "/.inkleaf-relative/"
            if url.path.startswith(prefix):
                path = parent_image(document.path.parent, unquote(url.path[len(prefix):]))
            else:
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


def scale_document_wheel(event):
    if event.state & Gtk.accelerator_get_default_mod_mask():
        return
    device = event.get_source_device()
    if not device or device.get_source() != Gdk.InputSource.MOUSE:
        return
    direction = event.direction
    if direction in (Gdk.ScrollDirection.UP, Gdk.ScrollDirection.DOWN):
        event.direction = Gdk.ScrollDirection.SMOOTH
        event.delta_x = 0
        event.delta_y = -2 if direction == Gdk.ScrollDirection.UP else 2
    elif direction == Gdk.ScrollDirection.SMOOTH and not event.delta_x:
        event.delta_y *= 2


class FocalEditorWebView(WebKit2.WebView):
    """Match the document wheel step on Ubuntu 20.04 to newer desktops."""

    def __init__(self, **properties):
        super().__init__(**properties)
        self.over_editable = False
        self.connect("mouse-target-changed", self.mouse_target_changed)

    def mouse_target_changed(self, _view, target, _modifiers):
        self.over_editable = target.context_is_editable()

    def do_scroll_event(self, event):
        if self.over_editable:
            scale_document_wheel(event)
        # One native event retains its destination, modifiers and scroll phase.
        return WebKit2.WebView.do_scroll_event(self, event)


class EditorPage(Gtk.Box):
    def __init__(self, app, document, draft_name):
        super().__init__(orientation=Gtk.Orientation.VERTICAL)
        self.app = app
        self.document = document
        self.draft_name = draft_name
        self.tab_key = uuid.uuid4().hex
        self.group = None
        self.checked_stamp = None
        self.current = document.saved
        self.freeze_state = self.freeze_preferences()
        self.ready = False
        self.pending = None
        self.saving = False
        self.export_request = None
        self.drag_files = (None, [])
        self.zoom = 100
        self.caption = Gtk.Label()
        self.caption.set_ellipsize(Pango.EllipsizeMode.END)
        self.caption.set_max_width_chars(24)
        manager = WebKit2.UserContentManager.new()
        manager.connect("script-message-received::leaf", self.on_message)
        manager.register_script_message_handler("leaf")
        bridge = (Path(__file__).with_name("clipboard.js")).read_text(encoding="utf-8")
        manager.add_script(WebKit2.UserScript.new(bridge, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                           WebKit2.UserScriptInjectionTime.START, [PAGE], None))
        focal = GLib.get_os_info("ID") == "ubuntu" and GLib.get_os_info("VERSION_ID") == "20.04"
        view_type = FocalEditorWebView if focal else WebKit2.WebView
        self.web = view_type(web_context=app.context, user_content_manager=manager)
        self.web.connect("decide-policy", self.policy)
        self.web.connect("web-process-terminated", self.web_terminated)
        self.web.connect("drag-data-received", self.read_drag_files)
        self.web.connect("drag-motion", self.drag_motion)
        self.web.connect("drag-drop", self.drop_files)
        self.pack_start(self.web, True, True, 0)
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

    @property
    def title(self):
        return self.document.path.name if self.document.path else self.draft_name

    def freeze_preferences(self, value=None):
        path = self.document.path
        if not path:
            return ""
        try:
            key = hashlib.sha256(str(path.resolve()).encode()).hexdigest()
            target = PREFERENCES.parent / "table-freeze" / key
            if value is None:
                return target.read_text(encoding="utf-8") if target.stat().st_size <= 65536 else ""
            if value:
                target.parent.mkdir(parents=True, exist_ok=True)
                write_atomically(target, value.encode("utf-8"))
            else:
                target.unlink(missing_ok=True)
        except (OSError, UnicodeError):
            # View preferences should never prevent opening or saving the file.
            return ""

    def present(self):
        host = self.get_toplevel()
        host.select(self)
        host.present()

    def refresh(self):
        title = self.title
        saved = self.current == self.document.saved
        self.caption.set_text(("" if saved else "● ") + title)
        host = self.get_toplevel()
        if isinstance(host, DocumentWindow) and host.active_page is self:
            host.set_title(self.caption.get_text() + " — 轻页")
        if self.ready:
            state = None if not self.document.path and saved else saved
            has_file = json.dumps(self.document.path is not None)
            self.script(f"window.ink.setDocumentInfo({json.dumps(title)}, {json.dumps(state)}, {self.zoom}, {has_file})")

    def policy(self, web, decision, kind):
        if kind in (WebKit2.PolicyDecisionType.NAVIGATION_ACTION, WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION):
            if kind == WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION or decision.get_navigation_action().get_request().get_uri() != PAGE:
                decision.ignore()
                return True
        return False

    def web_terminated(self, web, reason):
        self.ready = False
        if self.pending:
            self.complete_snapshot(False)
        if self.export_request and self.export_request[3] is not None:
            GLib.source_remove(self.export_request[3])
            self.export_request = None
        self.alert("编辑器已停止，可重新打开文档。")

    def read_drag_files(self, web, context, x, y, selection, info, timestamp):
        if selection.get_target().name() != "text/uri-list" or Gtk.drag_get_source_widget(context) == web:
            return
        paths = []
        for uri in selection.get_uris() or ():
            path = Gio.File.new_for_uri(uri).get_path()
            if not path or Path(path).suffix.lower() not in MARKDOWN_TYPES or not Path(path).is_file():
                paths = []
                break
            paths.append(Path(path))
        self.drag_files = context, paths
        if paths:
            # WebKit preloads the URI list on drag enter. Claim documents here before its
            # asynchronous drag-status reply can change the cursor back to "unavailable".
            web.stop_emission_by_name("drag-data-received")
            Gdk.drag_status(context, Gdk.DragAction.COPY, timestamp)

    def drag_motion(self, web, context, x, y, timestamp):
        active, paths = self.drag_files
        if context != active or not paths:
            return False
        Gdk.drag_status(context, Gdk.DragAction.COPY, timestamp)
        return True

    def drop_files(self, web, context, x, y, timestamp):
        active, paths = self.drag_files
        if context != active or not paths:
            return False
        self.drag_files = (None, [])
        Gtk.drag_finish(context, True, False, timestamp)
        host = self.get_toplevel()
        def open_files():
            for path in dict.fromkeys(paths):
                self.app.open_document(path, host)
            return False
        GLib.idle_add(open_files)
        return True

    def alert(self, message, choices=(("确定", Gtk.ResponseType.OK),)):
        dialog = Gtk.MessageDialog(transient_for=self.get_toplevel(), modal=True, message_type=Gtk.MessageType.INFO, text=message)
        for label, response in choices:
            dialog.add_button(label, response)
        answer = dialog.run()
        dialog.destroy()
        return answer

    def choose(self, action, title, name=None, images=False):
        save = action == Gtk.FileChooserAction.SAVE
        dialog = Gtk.FileChooserDialog(title=title, transient_for=self.get_toplevel(), action=action)
        dialog.add_buttons("取消", Gtk.ResponseType.CANCEL, "保存" if save else "打开", Gtk.ResponseType.OK)
        if self.document.path:
            dialog.set_current_folder(str(self.document.path.parent))
        if save:
            dialog.set_do_overwrite_confirmation(True)
            dialog.set_current_name(name or "未命名.md")
        if images:
            formats = Gtk.FileFilter()
            formats.set_name("图片")
            for mime in set(IMAGE_TYPES.values()):
                formats.add_mime_type(mime)
            dialog.add_filter(formats)
        answer = dialog.run()
        path = dialog.get_filename() if answer == Gtk.ResponseType.OK else None
        dialog.destroy()
        return Path(path).resolve() if path else None

    def open_export(self, format):
        if self.ready:
            self.script(f"window.ink.openExport({json.dumps(format)})")

    def export_document(self, format, name=None, images=True):
        extensions = {"markdown": ".md", "html": ".html", "pdf": ".pdf"}
        if not self.ready or self.export_request or format not in extensions or type(images) is not bool:
            return
        extension = extensions[format]
        default_name = Path(self.title).stem + ("-导出" if format == "markdown" else "") + extension
        if not isinstance(name, str) or not name.strip() or "/" in name or "\0" in name:
            name = default_name
        path = self.choose(Gtk.FileChooserAction.SAVE, "导出 " + ("Markdown" if format == "markdown" else format.upper()), name)
        if not path:
            return
        if not path.suffix:
            path = path.with_suffix(extension)
            if path.exists() and self.alert("覆盖已有的导出文件？", (("取消", Gtk.ResponseType.CANCEL),
                                             ("覆盖", Gtk.ResponseType.YES))) != Gtk.ResponseType.YES:
                return
        if path.suffix.lower() != extension or self.app.find_page(path) or (
                self.document.path and self.document.path.exists() and path.exists() and path.samefile(self.document.path)):
            self.alert("请选择独立的 " + extension + " 文件，避免覆盖打开的文档。")
            return
        token = uuid.uuid4().hex
        def timeout():
            if self.export_request and self.export_request[0] == token:
                self.export_request = None
                self.alert("导出文档超时，请重试。")
            return False
        timer = GLib.timeout_add_seconds(60, timeout)
        self.export_request = (token, format, path, timer)
        args = ", ".join(json.dumps(arg) for arg in (format, path.stem, images, self.document.export_base(path)))
        self.script(f"""window.ink.exportDocument({args}).then(
           value => window.webkit.messageHandlers.leaf.postMessage({{type:'exported', id:'{token}', value}}),
           error => window.webkit.messageHandlers.leaf.postMessage({{type:'exportError', id:'{token}', message:String(error)}}))""")

    def print_pdf(self, html, destination):
        temporary = tempfile.TemporaryDirectory(dir=str(destination.parent), prefix=".inkleaf-export-")
        output = Path(temporary.name) / "document.pdf"
        frame = Gtk.OffscreenWindow()
        frame.set_default_size(800, 1060)
        page = WebKit2.WebView.new()
        page.get_settings().set_enable_javascript(False)
        frame.add(page)
        frame.show_all()
        job = {"finished": False, "error": None}
        connections = []

        def finish(error=None):
            if job["finished"]:
                return False
            job["finished"] = True
            if job.get("timer"):
                GLib.source_remove(job["timer"])
            try:
                if error:
                    raise OSError(error)
                with output.open("rb") as stream:
                    if stream.read(5) != b"%PDF-":
                        raise OSError("未生成有效的 PDF 文件。")
                output.replace(destination)
            except OSError as problem:
                self.alert("无法导出 PDF。" + str(problem))
            finally:
                for obj, connection in connections:
                    obj.disconnect(connection)
                connections.clear()
                frame.destroy()
                temporary.cleanup()
                self.export_request = None
            return False

        def loaded(view, state):
            if state != WebKit2.LoadEvent.FINISHED or job["finished"] or "operation" in job:
                return
            operation = WebKit2.PrintOperation.new(page)
            job["operation"] = operation
            settings = Gtk.PrintSettings.new()
            settings.set_printer(GLib.dgettext("gtk30", "Print to File"))
            settings.set(Gtk.PRINT_SETTINGS_OUTPUT_FILE_FORMAT, "pdf")
            settings.set(Gtk.PRINT_SETTINGS_OUTPUT_URI, output.as_uri())
            operation.set_print_settings(settings)
            operation.set_page_setup(Gtk.PageSetup.new())
            connections.append((operation, operation.connect("failed", lambda _, error: job.update(error=error.message))))
            connections.append((operation, operation.connect("finished", lambda _: finish(job["error"]))))
            operation.print_()

        def failed(view, stage, uri, error):
            finish(error.message)
            return True
        connections.append((page, page.connect("load-changed", loaded)))
        connections.append((page, page.connect("load-failed", failed)))
        connections.append((page, page.connect("web-process-terminated", lambda *_: finish("PDF 排版进程已退出。"))))
        job["timer"] = GLib.timeout_add_seconds(120, lambda: finish("PDF 排版超时。"))
        page.load_html(html, None)

    def prepare_image_document(self, completed):
        if self.document.path:
            completed(True)
        elif self.app.reviewing or self.saving:
            completed(False)
        else:
            self.saving = True
            def synced(success):
                try:
                    success = success and self.save()
                finally:
                    self.saving = False
                completed(success)
            self.snapshot(synced)

    def insert_image(self):
        source = self.choose(Gtk.FileChooserAction.OPEN, "插入图片", images=True)
        if not source:
            return
        def insert(ready):
            if not ready:
                return
            try:
                path = self.document.selected_image(source)
                self.script(f"window.ink.insertImage({json.dumps(path)}, {json.dumps(source.stem)})")
            except (OSError, ValueError) as error:
                self.alert(str(error))
        self.prepare_image_document(insert)

    def on_message(self, manager, js):
        if self.web.get_uri() != PAGE:
            return
        message = json.loads(js.get_js_value().to_json(0))
        kind = message.get("type")
        if kind in ("copyCode", "copyImage"):
            token = message.get("id")
            if type(token) is not int:
                return
            copied = False
            try:
                clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
                if kind == "copyImage":
                    prefix = "data:image/png;base64,"
                    data = message.get("data")
                    if not isinstance(data, str) or not data.startswith(prefix):
                        raise ValueError("Invalid PNG")
                    png = base64.b64decode(data[len(prefix):], validate=True)
                    if not png.startswith(b"\x89PNG\r\n\x1a\n") or len(png) < 24 or (
                        int.from_bytes(png[16:20], "big") * int.from_bytes(png[20:24], "big") > 32 * 1024 * 1024
                    ):
                        raise ValueError("Invalid PNG size")
                    loader = GdkPixbuf.PixbufLoader.new_with_type("png")
                    loader.write(png)
                    loader.close()
                    clipboard.set_image(loader.get_pixbuf())
                else:
                    text = message.get("text")
                    if not isinstance(text, str) or "\0" in text:
                        raise ValueError("Invalid text")
                    clipboard.set_text(text, -1)
                clipboard.store()
                copied = True
            except (GLib.Error, ValueError, TypeError):
                pass
            self.script(f"window.inkLeafClipboard.finish({token}, {json.dumps(copied)})")
        elif kind == "boot":
            self.ready = True
            self.script(f"window.ink.load({json.dumps(self.current)},null,0,{json.dumps(self.freeze_state)})")
            self.refresh()
            host = self.get_toplevel()
            if isinstance(host, DocumentWindow) and host.active_page is self:
                self.web.grab_focus()
        elif kind == "edit":
            self.current = message["value"]
            self.refresh()
        elif kind == "save":
            self.flush("save")
        elif kind == "tabGroups":
            host = self.get_toplevel()
            if isinstance(host, DocumentWindow) and host.active_page is self:
                host.assign_group(message)
        elif kind == "checkFile" and self.document.path and not self.saving:
            try:
                path = self.document.path
                stat = path.stat()
                stamp = f"{stat.st_ino}-{stat.st_mtime_ns}-{stat.st_size}"
                if self.checked_stamp != stamp:
                    changed = self.document.externally_changed(path)
                    self.checked_stamp = stamp
                    self.script(f"ink.workspace.changed({json.dumps(stamp if changed else None)})")
            except OSError:
                pass
        elif kind == "historyStorage" and self.document.path:
            path = self.document.path

            def report(usage):
                if self.get_toplevel() and self.document.path == path:
                    self.script(f"ink.workspace.historyStorage({json.dumps(usage)})")
                return False

            def measure():
                try:
                    usage = LocalVersions(path).storage(message.get("remove"))
                except OSError:
                    usage = None
                GLib.idle_add(report, usage)

            threading.Thread(target=measure, daemon=True).start()
        elif kind in ("historyList", "historyRead", "historyBackup") and self.document.path:
            store = LocalVersions(self.document.path)
            key = message.get("id")
            if kind == "historyList":
                self.script(f"ink.workspace.historyData({json.dumps(store.ids())})")
            elif kind == "historyRead":
                try:
                    value = store.read(key)
                except (OSError, ValueError):
                    value = None
                self.script(f"ink.workspace.showVersion({json.dumps(key)},{json.dumps(value)})")
            else:
                ok = False
                try:
                    if key in store.ids() and isinstance(message.get("value"), str):
                        store.record(message["value"], "restore")
                        ok = True
                except OSError:
                    pass
                self.script(f"ink.workspace.backedUp({json.dumps(key)},{json.dumps(ok)})")
        elif kind == "reload":
            self.reload_document()
        elif kind == "exportDocument":
            self.export_document(message.get("format"), message.get("name"), message.get("images"))
        elif kind == "exitFullscreen":
            host = self.get_toplevel()
            if isinstance(host, DocumentWindow) and host.active_page is self and host.is_fullscreen():
                host.unfullscreen()
        elif kind in ("exported", "exportError") and self.export_request:
            token, format, path, timer = self.export_request
            if message.get("id") != token or timer is None:
                return
            GLib.source_remove(timer)
            self.export_request = None
            try:
                if kind == "exportError" or not isinstance(message.get("value"), str):
                    raise ValueError(str(message.get("message", "")))
                if format == "pdf":
                    self.export_request = (token, format, path, None)
                    self.print_pdf(message["value"], path)
                elif format == "markdown":
                    write_atomically(path, self.document.encoded(message["value"]))
                else:
                    write_atomically(path, message["value"].encode("utf-8"))
            except (GLib.Error, OSError, ValueError) as error:
                self.export_request = None
                self.alert("无法导出文档。" + str(error))
        elif kind in ("flushed", "flushError") and self.pending:
            if message.get("id") != self.pending[0]:
                return
            ok = kind == "flushed" and isinstance(message.get("value"), str)
            if ok:
                self.current = message["value"]
                self.refresh()
            else:
                self.alert("无法读取最新的编辑内容。" + str(message.get("message", "")))
            self.complete_snapshot(ok)
        elif kind == "image":
            self.insert_image()
        elif kind == "prepareImageDocument":
            ident = json.dumps(message.get("id"))
            self.prepare_image_document(lambda saved: self.script(f"window.ink.imageDocumentReady({ident}, {json.dumps(saved)})"))
        elif kind == "storeImage":
            ident = json.dumps(message.get("id"))
            try:
                path = self.document.transferred_image(message.get("name"), message.get("data"))
                self.script(f"window.ink.imageStored({ident}, {json.dumps(path)})")
            except (ValueError, OSError) as error:
                self.script(f"window.ink.imageStored({ident}, null, {json.dumps(str(error))})")
        elif kind == "settingsCheckUpdates":
            self.app.updater.check(self.get_toplevel())
        elif kind == "settingsAutoUpdates" and isinstance(message.get("enabled"), bool):
            self.app.updater.set_automatic(message["enabled"])
            self.refresh_settings()
        elif kind == "link":
            url = message.get("url", "")
            target = urlsplit(url)
            if target.scheme == "inkdoc" and target.netloc == "local" and self.document.path:
                try:
                    path = child_file(self.document.path.parent, unquote(target.path))
                    if path.suffix.lower() in MARKDOWN_TYPES:
                        self.app.open_document(path, self.get_toplevel())
                except (ValueError, OSError, RuntimeError):
                    self.alert("无法打开文档，请检查链接路径。")
            elif target.scheme in ("https", "http", "mailto"):
                try:
                    Gtk.show_uri_on_window(self.get_toplevel(), url, Gdk.CURRENT_TIME)
                except GLib.Error as error:
                    self.alert(error.message)
        elif kind in ("zoomIn", "zoomOut", "zoomReset"):
            self.zoom = 100 if kind == "zoomReset" else max(50, min(200, self.zoom + (10 if kind == "zoomIn" else -10)))
            self.web.set_zoom_level(self.zoom / 100)
            self.refresh()
        elif kind == "tableFreeze":
            value = message.get("value")
            if isinstance(value, str) and len(value.encode("utf-8")) <= 65536:
                self.freeze_state = value
                self.freeze_preferences(value)
        elif kind == "settingsGet":
            self.refresh_settings()
        elif kind == "settingsSave" and isinstance(message.get("value"), dict):
            try:
                PREFERENCES.parent.mkdir(parents=True, exist_ok=True)
                write_atomically(PREFERENCES, json.dumps(message["value"]).encode("utf-8"))
                for page in self.app.pages():
                    if page.ready:
                        page.refresh_settings()
            except OSError as error:
                self.alert("无法保存设置。" + str(error))

    def refresh_settings(self):
        metadata = {"version": (ASSETS / "version").read_text().strip(),
                    "updates": "desktop", "automaticUpdates": self.app.updater.automatic}
        self.script(f"window.ink.settings.apply({json.dumps(read_preferences())}, {json.dumps(metadata)})")

    def snapshot(self, completed):
        if self.pending:
            completed(False)
            return
        # Until boot, there is no editable surface. If WebKit stopped, current
        # contains the last edit delivered by its message handler.
        if not self.ready:
            completed(True)
            return
        token = uuid.uuid4().hex
        def timeout():
            if self.pending and self.pending[0] == token:
                _, _, callback = self.pending
                self.pending = None
                self.alert("读取编辑内容超时，请重试。")
                callback(False)
            return False
        self.pending = token, GLib.timeout_add_seconds(15, timeout), completed
        self.script(f"""window.ink.flush().then(
            value => window.webkit.messageHandlers.leaf.postMessage({{type:'flushed', id:'{token}', value}}),
            error => window.webkit.messageHandlers.leaf.postMessage({{type:'flushError', id:'{token}', message:String(error)}}))""")

    def complete_snapshot(self, success):
        _, timer, completed = self.pending
        self.pending = None
        GLib.source_remove(timer)
        completed(success)

    def reload_document(self):
        if self.app.reviewing or self.saving or not self.ready:
            return
        path = self.document.path
        if not path:
            self.alert("请先保存当前文档，保存后就可以从磁盘重新加载。")
            return
        self.saving = True

        def synced(success):
            if not success:
                self.saving = False
                return
            expected = self.current
            if expected != self.document.saved and self.alert(
                    f"重新加载「{path.name}」？未保存的修改将丢失，此操作无法撤销。",
                    (("取消", Gtk.ResponseType.CANCEL), ("放弃修改并重新加载", Gtk.ResponseType.YES))
            ) != Gtk.ResponseType.YES:
                self.saving = False
                return
            try:
                fresh = Document(path)
                if fresh.saved != expected:
                    LocalVersions(path).record(expected, "reload")
            except (OSError, ValueError) as error:
                self.saving = False
                self.alert("无法重新加载原文件。" + str(error))
                return

            def applied(result, error):
                self.saving = False
                if error or not result.to_boolean():
                    self.alert("文档有新的编辑或编辑器未就绪，已停止重新加载。")
                    return
                self.checked_stamp = None
                self.document = fresh
                self.current = fresh.saved
                self.refresh()

            self.script(f"window.ink.reloadFromDisk({json.dumps(fresh.saved)}, {json.dumps(expected)})", applied)

        self.snapshot(synced)

    def flush(self, operation):
        if self.app.reviewing or self.saving:
            return
        self.saving = True
        def synced(success):
            try:
                if success and self.save(operation == "saveAs") and self.ready:
                    self.script("window.ink.showSavedNotice()")
            finally:
                self.saving = False
        self.snapshot(synced)

    def save(self, save_as=False):
        destination = self.document.path
        if not destination or save_as:
            destination = self.choose(Gtk.FileChooserAction.SAVE, "保存 Markdown 文档",
                                      self.title if self.document.path else self.title + ".md")
        if not destination:
            return False
        if self.app.find_page(destination) not in (None, self):
            self.alert("这个文件已在另一个标签中打开，请选择其他文件名。")
            return False
        try:
            if self.document.externally_changed(destination):
                answer = self.alert("磁盘上的文件已更改。要覆盖它吗？", (("取消", Gtk.ResponseType.CANCEL),
                                    ("覆盖", Gtk.ResponseType.YES)))
                if answer != Gtk.ResponseType.YES:
                    return False
            if self.document.path == destination and self.document.saved != self.current:
                LocalVersions(destination).record(self.document.saved, "save")
            previous_path = self.document.path
            self.document.save(destination, self.current)
            if previous_path != self.document.path:
                self.freeze_preferences(self.freeze_state)
            self.checked_stamp = None
            self.refresh()
            return True
        except (OSError, UnicodeError) as error:
            self.alert("保存失败。" + str(error))
            return False

    def review_changes(self):
        if self.current == self.document.saved:
            return True
        self.present()
        answer = self.alert("保存对「" + self.title + "」的修改？", (("取消", Gtk.ResponseType.CANCEL),
                            ("放弃修改", Gtk.ResponseType.NO), ("保存", Gtk.ResponseType.YES)))
        return answer == Gtk.ResponseType.NO or (answer == Gtk.ResponseType.YES and self.save())


class DocumentWindow(Gtk.ApplicationWindow):
    def __init__(self, app, monitor=None):
        super().__init__(application=app)
        self.set_default_size(1120, 780)
        self.set_icon_name("inkleaf")
        layout = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        self.add(layout)
        self.notebook = Gtk.Notebook()
        self.notebook.set_scrollable(True)
        self.notebook.set_show_border(False)
        self.notebook.set_group_name("InkLeaf.Documents")
        self.hover_tab = None
        self.notebook.add_events(Gdk.EventMask.POINTER_MOTION_MASK | Gdk.EventMask.LEAVE_NOTIFY_MASK)
        self.notebook.connect("motion-notify-event", self.tab_motion)
        self.notebook.connect("leave-notify-event", self.hide_tab_tip)
        self.connect("focus-out-event", self.hide_tab_tip)
        self.notebook.connect("switch-page", self.switched)
        self.notebook.connect("create-window", self.create_drag_window)
        self.rebuilding = False
        self.group_overlay = None
        self.drop_targets = []
        self.drag_source = None
        self.notebook.connect("page-added", self.page_added)
        self.notebook.connect("button-press-event", self.tab_press)
        self.notebook.connect("button-release-event", self.tab_release)
        self.notebook.connect("page-reordered", self.reordered)
        self.notebook.connect("page-removed", self.page_removed)
        self.notebook.connect("drag-motion", self.tab_drag_motion)
        self.notebook.connect("drag-drop", self.tab_drag_drop)
        self.connect("delete-event", self.on_close)
        self.connect("key-press-event", self.on_key)

        accel = Gtk.AccelGroup()
        self.add_accel_group(accel)
        bar = Gtk.MenuBar()
        def command(menu, title, keys, action):
            item = Gtk.MenuItem.new_with_label(title)
            if keys:
                key, mods = Gtk.accelerator_parse(keys)
                item.add_accelerator("activate", accel, key, mods, Gtk.AccelFlags.VISIBLE)
            item.connect("activate", lambda _: action())
            menu.append(item)
            return item

        def menu(title):
            group = Gtk.Menu()
            item = Gtk.MenuItem.new_with_label(title)
            item.set_submenu(group)
            bar.append(item)
            return group
        files = menu("文件")
        command(files, "新建标签", "<Primary>n", lambda: app.new_document(self))
        command(files, "打开…", "<Primary>o", self.open_files)
        command(files, "重新加载原文件", "<Primary>r", lambda: self.active_page.reload_document())
        command(files, "保存", "<Primary>s", lambda: self.active_page.flush("save"))
        command(files, "另存为…", "<Primary><Shift>s", lambda: self.active_page.flush("saveAs"))
        command(files, "导出为 HTML…", "<Primary><Shift>e", lambda: self.active_page.open_export("html"))
        command(files, "导出为 PDF…", "<Primary><Shift>p", lambda: self.active_page.open_export("pdf"))
        command(files, "关闭当前标签", "<Primary>w", lambda: app.close_page(self.active_page))
        command(files, "退出轻页", "<Primary>q", self.close)
        edit = menu("编辑")
        for title, keys, script in (("查找…", "<Primary>f", "window.ink.find.open(false)"),
                                    ("替换…", "<Primary>h", "window.ink.find.open(true)"),
                                    ("设置…", "<Primary>comma", "window.ink.settings.open()")):
            command(edit, title, keys, lambda js=script: self.active_page.script(js))
        windows = menu("窗口")
        fullscreen_item = command(windows, "进入全屏", "F11", self.toggle_fullscreen)
        windows.connect("show", lambda _: fullscreen_item.set_label("退出全屏" if self.is_fullscreen() else "进入全屏"))
        command(windows, "上一个标签", "<Primary>Page_Up", lambda: self.cycle(-1))
        command(windows, "下一个标签", "<Primary>Page_Down", lambda: self.cycle(1))
        command(menu("帮助"), "检查更新", None, lambda: app.updater.check(self))
        layout.pack_start(bar, False, False, 0)
        layout.pack_start(self.notebook, True, True, 0)
        add = Gtk.Button.new_from_icon_name("list-add-symbolic", Gtk.IconSize.MENU)
        add.set_relief(Gtk.ReliefStyle.NONE)
        add.set_tooltip_text("新建标签")
        add.get_accessible().set_name("新建标签")
        add.connect("clicked", lambda _: app.new_document(self))
        tools = Gtk.Box(spacing=4)
        tools.pack_start(add, False, False, 0)
        open_button = Gtk.Button.new_with_label("打开")
        open_button.set_image(Gtk.Image.new_from_icon_name("document-open-symbolic", Gtk.IconSize.MENU))
        open_button.set_always_show_image(True)
        open_button.set_relief(Gtk.ReliefStyle.NONE)
        open_button.connect("clicked", lambda _: self.open_files())
        tools.pack_start(open_button, False, False, 0)
        reload_button = Gtk.Button.new_with_label("刷新")
        reload_button.set_image(Gtk.Image.new_from_icon_name("view-refresh-symbolic", Gtk.IconSize.MENU))
        reload_button.set_always_show_image(True)
        reload_button.set_relief(Gtk.ReliefStyle.NONE)
        reload_button.set_tooltip_text("重新加载原文件 Ctrl+R")
        reload_button.connect("clicked", lambda _: self.active_page.reload_document() if self.active_page else None)
        tools.pack_start(reload_button, False, False, 0)
        self.notebook.set_action_widget(tools, Gtk.PackType.END)
        tools.show_all()
        if monitor:
            area = monitor.get_workarea()
            width, height = min(1120, area.width), min(780, area.height)
            self.set_default_size(width, height)
            self.move(area.x + (area.width - width) // 2, area.y + (area.height - height) // 2)
        self.show_all()

    @property
    def active_page(self):
        return self.notebook.get_nth_page(self.notebook.get_current_page())

    def on_close(self, *_):
        self.get_application().review_quit(self)
        return True

    def is_fullscreen(self):
        window = self.get_window()
        return bool(window and window.get_state() & Gdk.WindowState.FULLSCREEN)

    def toggle_fullscreen(self):
        if self.is_fullscreen():
            self.unfullscreen()
        else:
            self.fullscreen()

    def on_key(self, _, event):
        if event.keyval == Gdk.KEY_Escape and not (event.state & Gtk.accelerator_get_default_mod_mask()) and self.is_fullscreen():
            focus = self.get_focus()
            page = self.active_page
            if not isinstance(focus, Gtk.MenuShell) and (not page or not focus or
                                                        (focus != page.web and not focus.is_ancestor(page.web))):
                self.unfullscreen()
                return True
        if (event.state & Gtk.accelerator_get_default_mod_mask()) in (
                Gdk.ModifierType.CONTROL_MASK,
                Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.SHIFT_MASK):
            if event.keyval in (Gdk.KEY_Tab, Gdk.KEY_ISO_Left_Tab):
                self.cycle(-1 if event.state & Gdk.ModifierType.SHIFT_MASK else 1)
                return True
        return False

    def cycle(self, delta):
        n = self.notebook.get_n_pages()
        if n:
            index = (self.notebook.get_current_page() + delta) % n
            self.select(self.notebook.get_nth_page(index))

    def switched(self, notebook, page, index):
        self.hide_tab_tip()
        self.set_title(page.caption.get_text() + " — 轻页")
        if self.group_overlay:
            notebook.queue_draw()
        def focus():
            if page.get_toplevel() is self and self.active_page is page and page.ready:
                page.web.grab_focus()
            return False
        GLib.idle_add(focus)

    def select(self, page):
        if page.group and page.group.get("folded"):
            page.group["folded"] = False
            self.draw_groups()
        self.notebook.set_current_page(self.notebook.page_num(page))

    def append(self, page):
        # Reuse the live editor on tab switches and when moving it to a window.
        tab = Gtk.Box(spacing=5)
        page.chip = Gtk.Button()
        page.chip.set_relief(Gtk.ReliefStyle.NONE)
        page.chip.set_focus_on_click(False)
        page.chip.set_no_show_all(True)
        page.chip.set_tooltip_text("单击展开或收起，右键编辑分组")
        page.chip.connect("clicked", lambda _: page.get_toplevel().toggle_group(page))
        page.chip.connect("button-press-event", lambda _, e:
                          page.get_toplevel().edit_group(page, e.x_root) if e.button == 3 else False)
        tab.pack_start(page.chip, False, False, 0)
        tab.pack_start(page.caption, True, True, 0)
        page.group_style = Gtk.CssProvider()
        for widget in (tab, page.chip):
            widget.get_style_context().add_provider(page.group_style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        close = Gtk.Button.new_from_icon_name("window-close-symbolic", Gtk.IconSize.MENU)
        close.set_relief(Gtk.ReliefStyle.NONE)
        close.set_focus_on_click(False)
        close.set_tooltip_text("关闭标签")
        close.get_accessible().set_name("关闭 " + page.title)
        close.connect("clicked", lambda _: page.app.close_page(page))
        tab.pack_end(close, False, False, 0)
        tab.show_all()
        self.notebook.append_page(page, tab)
        self.select(page)

    def edit_group(self, page, root_x):
        current = self.active_page
        if not current or not current.ready:
            return False
        tabs = [dict(key=p.tab_key, group=p.group, title=p.title) for p in self.notebook.get_children()]
        x = (root_x - self.get_position()[0]) * 100 / current.zoom - 30
        data = dict(key=page.tab_key, tabs=tabs, x=x)
        current.script(f"ink.workspace.showGroups({json.dumps(data)})")
        return True

    def assign_group(self, message):
        key, name, color, keys = (message.get(k) for k in ("id", "name", "color", "keys"))
        if not (isinstance(key, str) and isinstance(name, str) and isinstance(keys, list)
                and isinstance(color, int) and 0 <= color < 7 and (name or not keys)):
            return
        pages = self.notebook.get_children()
        if key and not any(p.group and p.group["id"] == key for p in pages):
            return
        group = dict(id=key or uuid.uuid4().hex, name=name[:24], color=color, folded=False)
        for page in pages:
            if page.tab_key in keys:
                page.group = group
            elif page.group and page.group["id"] == key:
                page.group = None
        self.draw_groups()

    def toggle_group(self, page):
        if page.group:
            page.group["folded"] = not page.group["folded"]
            self.draw_groups()

    def paint_groups(self, notebook, cr):
        # Use one coordinate system for the whole row, including the spaces
        # GTK places between native tab labels. Leave offscreen tabs clipped.
        selected = self.active_page
        if not selected:
            return False
        origin = selected.translate_coordinates(notebook, 0, 0)
        if not origin or origin[1] < 22 or cr.clip_extents()[1] >= origin[1]:
            return False
        bottom = origin[1] - 2
        bands = {}
        for page in notebook.get_children():
            group = page.group
            if not group or group["folded"]:
                continue
            tab = notebook.get_tab_label(page)
            if not tab or not tab.get_mapped():
                continue
            at = tab.translate_coordinates(notebook, 0, 0)
            if not at:
                continue
            x, y = at
            end = x + tab.get_allocated_width()
            band = bands.setdefault(group["id"], [page.group_tint, x - 5, end + 5, None])
            band[2] = end + 5
            if page is selected:
                start = page.caption.translate_coordinates(notebook, 0, 0)
                if start:
                    band[3] = (start[0] - 4, end + 1, max(2, y - 3))
        cr.save()
        cr.set_line_width(2)
        cr.set_line_cap(1)  # CAIRO_LINE_CAP_ROUND
        for tint, start, end, active in bands.values():
            cr.set_source_rgb(*tint)
            cr.move_to(start, bottom)
            if active:
                left, right, top = active
                r = min(10, (bottom-top)/2)
                cr.arc_negative(left-4, bottom-4, 4, math.pi/2, 0)
                cr.arc(left+r, top+r, r, math.pi, math.pi*1.5)
                cr.arc(right-r, top+r, r, math.pi*1.5, math.pi*2)
                cr.arc_negative(right+4, bottom-4, 4, math.pi, math.pi/2)
            cr.line_to(end, bottom)
            cr.stroke()
        cr.restore()
        return False

    def draw_groups(self):
        if self.rebuilding:
            return
        self.rebuilding = True
        try:
            pages = self.notebook.get_children()
            order = []
            for p in pages:
                if p not in order:
                    order.extend([q for q in pages if q.group is p.group] if p.group else [p])
            for i, page in enumerate(order):
                if self.notebook.page_num(page) != i:
                    self.notebook.reorder_child(page, i)
                group = page.group
                peers = [p for p in pages if p.group is group]
                folded = group and group["folded"]
                first = self.active_page if folded and self.active_page in peers else peers[0]
                page.set_no_show_all(bool(folded and page is not first))
                page.set_visible(not (folded and page is not first))
                page.chip.set_visible(bool(group and page is first))
                page.caption.set_visible(not folded)
                if not group:
                    page.group_style.load_from_data(b"")
                    continue
                tint, fill = [("#ff9946","#ffe5cc"),("#679bf1","#dceaff"),("#5ab884","#daf4e4"),
                              ("#9975e6","#eee4ff"),("#e978a2","#ffddea"),("#e5b839","#fff2c3"),
                              ("#3eb5c0","#d7f5f6")][group["color"]]
                page.chip.set_label(group["name"] + (f"  {len(peers)}" if folded else ""))
                page.group_tint = tuple(int(tint[i:i+2], 16)/255 for i in (1, 3, 5))
                css = (f"button {{background: {fill}; color: #393c42; font-weight: 400; "
                       "border-radius: 7px; padding: 2px 8px; min-height: 20px; box-shadow: none;}")
                page.group_style.load_from_data(css.encode())
            if any(p.group for p in pages):
                if not self.group_overlay:
                    gi.require_foreign("cairo")
                    self.group_overlay = self.notebook.connect_after("draw", self.paint_groups)
            elif self.group_overlay:
                self.notebook.disconnect(self.group_overlay)
                self.group_overlay = None
            self.notebook.queue_draw()
        finally:
            self.rebuilding = False

    def hide_tab_tip(self, *_):
        if self.hover_tab:
            owner, _ = self.hover_tab
            self.hover_tab = None
            if owner.ready and owner.get_toplevel() is self:
                owner.script("window.ink?.tabTip?.()")
        return False

    def tab_motion(self, notebook, event):
        owner = self.active_page
        if not owner or not owner.ready or event.state & Gdk.ModifierType.BUTTON1_MASK:
            return self.hide_tab_tip()
        sx, sy = self.get_window().get_origin()[1:]
        x, y = int(event.x_root - sx), int(event.y_root - sy)
        for page in notebook.get_children():
            label = page.caption
            if not label.get_mapped():
                continue
            origin = label.translate_coordinates(self, 0, 0)
            if not origin:
                continue
            left, top = origin
            width = label.get_allocated_width()
            if left <= x < left + width and top <= y < top + label.get_allocated_height():
                if self.hover_tab != (owner, page):
                    self.hide_tab_tip()
                    self.hover_tab = (owner, page)
                    folder = page.document.path.parent if page.document.path else None
                    if folder and Path.home() in (folder, *folder.parents):
                        folder = Path("~") / folder.relative_to(Path.home())
                    middle = label.translate_coordinates(owner.web, width // 2, 0)
                    fraction = middle[0] / max(1, owner.web.get_allocated_width()) if middle else 0.5
                    args = json.dumps([page.title, str(folder or ""), fraction])
                    owner.script(f"window.ink?.tabTip?.(...{args})")
                return False
        return self.hide_tab_tip()

    def tab_press(self, notebook, event):
        self.hide_tab_tip()
        self.drop_targets = []
        self.drag_source = None
        sx, sy = self.get_window().get_origin()[1:]
        ox, oy = self.translate_coordinates(notebook, int(event.x_root - sx), int(event.y_root - sy))
        for page in notebook.get_children():
            tab = notebook.get_tab_label(page)
            origin = tab.translate_coordinates(notebook, 0, 0)
            if not origin or not tab.get_mapped():
                continue
            x, y = origin
            end = x + tab.get_allocated_width()
            self.drop_targets.append((x, end, page))
            if x <= ox <= end and y <= oy <= y + tab.get_allocated_height():
                if event.button == 3:
                    return self.edit_group(page, event.x_root)
                if event.button == 1:
                    self.drag_source = page
        return False

    def tab_release(self, notebook, event):
        # Dropping on the near half of a neighbour need not trigger a GTK reorder.
        if event.button == 1 and self.drag_source in notebook.get_children():
            sx, sy = self.get_window().get_origin()[1:]
            x, y = self.translate_coordinates(notebook, int(event.x_root - sx), int(event.y_root - sy))
            first = self.active_page
            if first and 0 <= y < first.translate_coordinates(notebook, 0, 0)[1]:
                self.join_at(notebook, self.drag_source, x)
        self.drag_source = None
        return False

    def reordered(self, notebook, page, index):
        if self.rebuilding:
            return
        # GTK moves tabs during the grab. Hit-test their pre-drag positions.
        pointer = self.get_display().get_default_seat().get_pointer()
        x = notebook.get_window().get_device_position(pointer)[1] - notebook.get_allocation().x
        self.join_at(notebook, page, x)

    def join_at(self, notebook, page, x):
        for start, end, target in self.drop_targets:
            if start <= x <= end and target is not page and target in notebook.get_children():
                if not target.group:
                    target.group = dict(id=uuid.uuid4().hex, name="新分组", color=0, folded=False)
                target.group["folded"] = False
                page.group = target.group
                break
        self.drop_targets = []
        self.drag_source = None
        if page.group:
            GLib.idle_add(self.draw_groups)

    def page_added(self, notebook, page, index):
        notebook.set_tab_reorderable(page, True)
        notebook.set_tab_detachable(page, True)
        GLib.idle_add(self.draw_groups)

    def create_drag_window(self, notebook, page, x, y):
        if notebook.get_n_pages() < 2 or page.app.reviewing:
            return None
        host = DocumentWindow(page.app)
        host.move(x - 32, y - 20)
        host.present()
        return host.notebook

    def page_removed(self, notebook, page, index):
        page.group = None
        if notebook.get_n_pages():
            GLib.idle_add(self.draw_groups)
            return
        # GTK still owns the source notebook until the native drop finishes.
        def finish():
            if self.get_application() and not notebook.get_n_pages():
                self.destroy()
            return False
        GLib.idle_add(finish)

    def tab_over_body(self, context, y):
        if not isinstance(Gtk.drag_get_source_widget(context), Gtk.Notebook):
            return False
        page = self.active_page
        start = page.translate_coordinates(self.notebook, 0, 0) if page else None
        return self.get_application().reviewing or (start is not None and y >= start[1])

    def tab_drag_motion(self, notebook, context, x, y, timestamp):
        if not self.tab_over_body(context, y):
            return False
        Gdk.drag_status(context, Gdk.DragAction(0), timestamp)
        return True

    def tab_drag_drop(self, notebook, context, x, y, timestamp):
        if not self.tab_over_body(context, y):
            return False
        Gtk.drag_finish(context, False, False, timestamp)
        return True

    def open_files(self):
        dialog = Gtk.FileChooserDialog(title="打开 Markdown 文档", transient_for=self,
                                       action=Gtk.FileChooserAction.OPEN)
        dialog.add_buttons("取消", Gtk.ResponseType.CANCEL, "打开", Gtk.ResponseType.OK)
        dialog.set_select_multiple(True)
        active = self.active_page
        if active and active.document.path:
            dialog.set_current_folder(str(active.document.path.parent))
        answer = dialog.run()
        paths = dialog.get_filenames() if answer == Gtk.ResponseType.OK else []
        dialog.destroy()
        for path in paths:
            self.get_application().open_document(path, self)


class InkLeaf(Gtk.Application):
    def __init__(self):
        super().__init__(application_id="io.github.bigbrotherwei.InkLeaf",
                         flags=Gio.ApplicationFlags.HANDLES_OPEN | Gio.ApplicationFlags.HANDLES_COMMAND_LINE)
        self.add_main_option("restore-update", 0, GLib.OptionFlags.HIDDEN, GLib.OptionArg.STRING, "", "TOKEN")
        self.reviewing = False
        self.deferred = []
        self.drafts = 0

    def do_startup(self):
        Gtk.Application.do_startup(self)
        self.context = WebKit2.WebContext.get_default()
        security = self.context.get_security_manager()
        for scheme in ("inkui", "inkdoc"):
            self.context.register_uri_scheme(scheme, serve_resource)
            security.register_uri_scheme_as_secure(scheme)
            security.register_uri_scheme_as_cors_enabled(scheme)

        self.updater = DesktopUpdater(self, self.prepare_update)
        GLib.timeout_add_seconds(8, self.updater.check_automatically)

    def workspaces(self):
        return [host for host in self.get_windows() if isinstance(host, DocumentWindow)]

    def pages(self):
        return [page for host in self.workspaces() for page in host.notebook.get_children()]

    def find_page(self, path):
        path = Path(path).resolve()
        return next((page for page in self.pages() if page.document.path == path), None)

    def workspace(self, host=None):
        active = self.get_active_window()
        if host or isinstance(active, DocumentWindow):
            return host or active
        hosts = self.workspaces()
        return hosts[0] if hosts else DocumentWindow(self)

    def new_document(self, host=None):
        if self.reviewing:
            return
        self.drafts += 1
        name = "未命名" if self.drafts == 1 else "未命名 " + str(self.drafts)
        return self.add_document(Document(), name, host)

    def add_document(self, document, name, host):
        host = self.workspace(host)
        page = EditorPage(self, document, name)
        host.append(page)
        host.present()
        return page

    def open_document(self, path, host=None):
        if self.reviewing:
            self.deferred.append(path)
            return
        existing = self.find_page(path)
        if existing:
            existing.present()
            return existing
        try:
            return self.add_document(Document(path), "", host)
        except (OSError, ValueError) as error:
            host = self.workspace(host)
            page = host.active_page or self.new_document(host)
            page.alert("打开失败。" + str(error))
            return page

    def release_update_review(self):
        self.reviewing = False
        for host in self.workspaces():
            host.get_child().set_sensitive(True)
        pending, self.deferred = self.deferred, []
        for path in pending:
            self.open_document(path)

    def review(self, pages, accepted):
        if self.reviewing:
            return False
        self.reviewing = True
        selection = [(host, host.active_page) for host in self.workspaces()]
        for host, _ in selection:
            host.get_child().set_sensitive(False)
        def proceed(ok=True):
            if not ok:
                self.release_update_review()
                return
            page = next(remaining, None)
            if page is None:
                for host, active in selection:
                    if active:
                        host.select(active)
                accepted()
                return
            def synced(success):
                proceed(success and page.review_changes())
            page.snapshot(synced)
        remaining = iter(pages)

        def start_when_idle():
            if any(p.saving or p.export_request for p in pages):
                return True
            proceed()
            return False

        if start_when_idle():
            GLib.timeout_add(100, start_when_idle)
        return True

    def close_page(self, page):
        if not page:
            return
        def close():
            host = page.get_toplevel()
            page.destroy()
            if not host.notebook.get_n_pages():
                host.destroy()
            self.release_update_review()
        self.review([page], close)

    def review_quit(self, parent):
        def finish():
            for host in self.workspaces():
                host.destroy()
            self.quit()
        self.review(self.pages(), finish)

    def prepare_update(self, parent, success_callback):
        # GTK returns the most recently used window first. Restore it last so it stays in front.
        hosts = list(reversed(self.workspaces()))
        if parent in hosts:
            hosts.remove(parent)
            hosts.append(parent)
        tabs = [(host.notebook.get_children(), host.active_page) for host in hosts]

        def session():
            # Review may have given an untitled document its first path. File opens
            # arriving during the APT installation should also reach the new process.
            windows = []
            for pages, active in tabs:
                saved = [page for page in pages if page.document.path]
                if saved:
                    selected = saved.index(active) if active in saved else 0
                    windows.append(([str(page.document.path) for page in saved], selected))
            if self.deferred:
                if not windows:
                    windows.append(([], 0))
                known = {path for paths, _ in windows for path in paths}
                for path in self.deferred:
                    path = str(Path(path).resolve())
                    if path not in known:
                        windows[-1][0].append(path)
                        known.add(path)
            return windows

        return self.review(self.pages(), lambda: success_callback(session))

    def restore_update(self, windows):
        if self.reviewing:
            self.deferred.extend(path for paths, _ in windows for path in paths)
            return
        for paths, active in windows:
            host = selected = first = None
            for index, path in enumerate(paths):
                try:
                    if not Path(path).is_file():
                        continue
                    page = self.find_page(path)
                    if page is None:
                        doc = Document(path)
                        host = host or DocumentWindow(self)
                        page = self.add_document(doc, "", host)
                except (OSError, ValueError):
                    continue
                if first is None:
                    first = page
                if index == active:
                    selected = page
            if first is not None:
                (selected or first).present()
        if not self.pages():
            self.new_document()

    def do_command_line(self, command):
        token = command.get_options_dict().lookup_value("restore-update", GLib.VariantType.new("s"))
        if token is not None:
            self.restore_update(take_update_session(token.get_string(), GLib.get_user_runtime_dir()))
        else:
            files = [command.create_file_for_arg(arg) for arg in command.get_arguments()[1:]]
            if files:
                self.open(files, "")
            else:
                self.activate()
        return 0

    def do_activate(self):
        self.new_document()

    def workspace_at_pointer(self):
        display = Gdk.Display.get_default()
        seat = display.get_default_seat()
        pointer = seat.get_pointer() if seat else None
        if not pointer or display.get_n_monitors() <= 1:
            return self.workspace()
        _, x, y = pointer.get_position()
        monitor = display.get_monitor_at_point(x, y)
        if not monitor:
            return self.workspace()
        for host in self.workspaces():
            window = host.get_window()
            if window and host.get_visible() and display.get_monitor_at_window(window) == monitor:
                return host
        # Reuse a visible editor on another monitor before opening a new one.
        return self.workspace() if self.workspaces() else DocumentWindow(self, monitor)

    def do_open(self, files, count, hint):
        host = None
        for item in files:
            path = item.get_path()
            if not path:
                continue
            if not self.reviewing and not host and not self.find_page(path):
                host = self.workspace_at_pointer()
            self.open_document(path, host)


if __name__ == "__main__":
    sys.exit(InkLeaf().run(sys.argv))
