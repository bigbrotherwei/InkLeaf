"""Ubuntu desktop updates from the official GitHub release, installed through APT."""
import hashlib
import json
import os
import re
import stat
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

REPOSITORY = "bigbrotherwei/InkLeaf"
API = "https://api.github.com/repos/" + REPOSITORY + "/releases?per_page=100"
DOWNLOADS = "https://github.com/" + REPOSITORY + "/releases/download/"
VERSION_FILE = Path("/usr/share/inkleaf/version")
MAX_PACKAGE = 128 * 1024 * 1024


def version_tuple(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,8}(?:\.[0-9]{1,8}){2}", value):
        return None
    return tuple(int(part) for part in value.split("."))


def release_notes(body):
    sections = []
    active = False
    for line in body.splitlines():
        if line.startswith("## "):
            heading = line[3:].strip()
            active = heading in ("功能更新", "问题修复")
            if active:
                sections.extend(["", heading])
        elif active and line.startswith("- "):
            sections.append("• " + line[2:].strip())
    return "\n".join(sections).strip()[:5000]


def select_release(releases, current):
    installed = version_tuple(current)
    if installed is None or not isinstance(releases, list):
        raise ValueError("无法识别版本信息。")
    candidates = []
    for release in releases:
        if not isinstance(release, dict) or release.get("draft") or not release.get("published_at"):
            continue
        tag = release.get("tag_name", "")
        version = tag[1:] if isinstance(tag, str) and tag.startswith("v") else ""
        parsed = version_tuple(version)
        if parsed is None or parsed <= installed:
            continue
        name = "InkLeaf-" + version + "-linux-amd64.deb"
        url = DOWNLOADS + tag + "/" + name
        for asset in release.get("assets", []):
            if asset.get("name") != name or asset.get("browser_download_url") != url or asset.get("state") != "uploaded":
                continue
            digest, size = asset.get("digest"), asset.get("size")
            if not isinstance(digest, str) or not re.fullmatch(r"sha256:[a-fA-F0-9]{64}", digest):
                raise ValueError("官方安装包缺少完整性校验信息。")
            if type(size) is not int or not 0 < size <= MAX_PACKAGE:
                raise ValueError("官方安装包大小异常。")
            candidates.append((parsed, dict(version=version, name=name, url=url, digest=digest[7:].lower(),
                                            size=size, notes=release_notes(release.get("body") or ""))))
    return max(candidates, key=lambda item: item[0])[1] if candidates else None


def open_url(url, accept):
    request = Request(url, headers={"User-Agent": "InkLeaf-Updater", "Accept": accept})
    response = urlopen(request, timeout=30)
    location = urlsplit(response.geturl())
    if location.scheme != "https" or location.hostname not in {
            "github.com", "api.github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com",
            "github-releases.githubusercontent.com"}:
        response.close()
        raise ValueError("下载地址与官方发布源不符。")
    return response


def latest_release(current):
    with open_url(API, "application/vnd.github+json") as stream:
        limit = 8 * 1024 * 1024
        data = stream.read(limit + 1)
        if len(data) > limit:
            raise ValueError("版本列表过大。")
    return select_release(json.loads(data), current)


def verified_download(release, directory, progress=None):
    destination = directory / release["name"]
    digest = hashlib.sha256()
    count = 0
    with open_url(release["url"], "application/octet-stream") as response, destination.open("xb") as output:
        while True:
            block = response.read(256 * 1024)
            if not block:
                break
            count += len(block)
            if count > release["size"]:
                raise ValueError("下载大小不符。")
            output.write(block)
            digest.update(block)
            if progress:
                progress(count / release["size"])
    if count != release["size"] or digest.hexdigest() != release["digest"]:
        raise ValueError("安装包校验失败，请重新检查更新。")
    fields = subprocess.check_output(["/usr/bin/dpkg-deb", "--show",
                                      "--showformat=${Package}\n${Version}\n${Architecture}\n", str(destination)], text=True)
    if fields.splitlines() != ["inkleaf", release["version"], "amd64"]:
        raise ValueError("下载文件中的软件名、版本或架构不符。")
    return destination


def install_command(package):
    return ["/usr/bin/pkexec", "/usr/bin/apt-get", "-y", "--no-remove", "install", str(package)]


def restart_with_documents(windows, runtime):
    token = uuid.uuid4().hex
    path = Path(runtime) / ("inkleaf-update-" + token + ".json")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(windows, stream)
        os.execv("/usr/bin/inkleaf", ["inkleaf", "--restore-update", token])
    finally:
        # Only reached on a failed relaunch. The new process consumes the file on success.
        path.unlink(missing_ok=True)


def take_update_session(token, runtime):
    if not re.fullmatch(r"[0-9a-f]{32}", token):
        return []
    path = Path(runtime) / ("inkleaf-update-" + token + ".json")
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, encoding="utf-8") as stream:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                return []
            path.unlink()
            windows = json.load(stream)
        if not isinstance(windows, list):
            return []
        return [(paths, active) for paths, active in windows if isinstance(paths, list)
                and type(active) is int and 0 <= active < len(paths)
                and all(isinstance(p, str) and os.path.isabs(p) and "\0" not in p for p in paths)]
    except (OSError, ValueError, TypeError):
        return []


class DesktopUpdater:
    def __init__(self, app, prepare_update):
        from gi.repository import GLib, Gtk
        from document import write_atomically
        self.app, self.prepare_update = app, prepare_update
        self.glib, self.gtk, self.write = GLib, Gtk, write_atomically
        self.config = Path(GLib.get_user_config_dir()) / "inkleaf" / "updates.json"
        try:
            prefs = json.loads(self.config.read_text())
        except (ValueError, OSError):
            prefs = {}
        self.automatic = isinstance(prefs, dict) and prefs.get("automatic") is True
        checked = prefs.get("lastCheck") if isinstance(prefs, dict) else None
        self.last = checked if type(checked) is int else 0
        self.busy = False

    def save(self):
        self.config.parent.mkdir(parents=True, exist_ok=True)
        self.write(self.config, json.dumps({"automatic": self.automatic, "lastCheck": self.last}).encode())

    def set_automatic(self, enabled):
        self.automatic = bool(enabled)
        self.save()

    def check_automatically(self):
        self.scheduled_check()
        self.glib.timeout_add_seconds(3600, self.scheduled_check)
        return False

    def scheduled_check(self):
        if self.automatic and not self.busy and (self.last > time.time() or time.time() - self.last >= 86400):
            self.check(self.app.get_active_window(), automatic=True)
        return True

    def dialog(self, title, detail="", action=None):
        parent = self.app.get_active_window()
        dialog = self.gtk.MessageDialog(transient_for=parent, modal=True, destroy_with_parent=True,
                                        message_type=self.gtk.MessageType.INFO, text=title)
        if detail:
            dialog.format_secondary_text(detail)
        dialog.add_button("稍后" if action else "确定", self.gtk.ResponseType.CANCEL)
        if action:
            dialog.add_button(action, self.gtk.ResponseType.ACCEPT)
        try:
            return dialog.run() == self.gtk.ResponseType.ACCEPT
        finally:
            dialog.destroy()

    def work(self, task, finished):
        def worker():
            try:
                result, error = task(), None
            except Exception as problem:
                result, error = None, str(problem)
            self.glib.idle_add(finished, result, error)
        threading.Thread(target=worker, daemon=True).start()

    def progress(self, parent, title):
        dialog = self.gtk.Dialog(title=title, transient_for=parent, modal=True, destroy_with_parent=True)
        dialog.add_button("取消", self.gtk.ResponseType.CANCEL)
        bar = self.gtk.ProgressBar()
        bar.set_size_request(260, -1)
        area = dialog.get_content_area()
        area.set_border_width(16)
        area.add(bar)
        cancelled = threading.Event()
        determinate = False

        def tick():
            if not determinate:
                bar.pulse()
            return True

        timer = self.glib.timeout_add(120, tick)
        dialog.connect("destroy", lambda *_: (cancelled.set(), self.glib.source_remove(timer)))
        dialog.connect("response", lambda *_: dialog.destroy())
        dialog.show_all()

        def advance(value):
            if cancelled.is_set():
                raise InterruptedError()
            def draw():
                nonlocal determinate
                determinate = True
                if not cancelled.is_set():
                    bar.set_fraction(value)
                return False
            self.glib.idle_add(draw)

        def finish():
            if cancelled.is_set():
                return False
            dialog.destroy()
            return True

        return advance, finish

    def check(self, parent, automatic=False):
        if self.busy:
            if not automatic:
                self.dialog("正在检查或安装更新")
            return
        self.busy = True
        finish = None if automatic else self.progress(parent, "正在检查轻页更新")[1]
        def checked(release, error):
            self.busy = False
            if finish and not finish():
                return False
            if error:
                if not automatic:
                    self.dialog("无法检查更新", error)
                return False
            self.last = int(time.time())
            try:
                self.save()
            except OSError:
                pass
            if release is None:
                if not automatic:
                    self.dialog("当前已是最新版本", "轻页 " + VERSION_FILE.read_text().strip())
            elif self.dialog("轻页 " + release["version"] + " 可以更新", release["notes"], "下载更新"):
                self.download(release)
            return False
        self.work(lambda: latest_release(VERSION_FILE.read_text().strip()), checked)

    def download(self, release):
        self.busy = True
        advance, finish = self.progress(self.app.get_active_window(), "正在下载轻页 " + release["version"])
        def fetch():
            tmp = tempfile.TemporaryDirectory(prefix="inkleaf-update-")
            try:
                return tmp, verified_download(release, Path(tmp.name), advance)
            except Exception:
                tmp.cleanup()
                raise
        def downloaded(result, error):
            self.busy = False
            if not finish():
                if result:
                    result[0].cleanup()
                return False
            if error:
                self.dialog("无法下载更新", error)
                return False
            tmp, package = result
            if self.dialog("轻页 " + release["version"] + " 已下载", "安装前会处理所有文档的修改。Ubuntu 将请求安装软件所需的授权。", "安装并重启"):
                self.prepare_update(self.app.get_active_window(), lambda session: self.install(tmp, package, session))
            return False
        self.work(fetch, downloaded)

    def install(self, temporary, package, session):
        self.busy = True
        def apply():
            proc = subprocess.run(install_command(package), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            if proc.returncode:
                if proc.returncode in (126, 127):
                    raise OSError("未获得系统安装授权。")
                raise OSError(proc.stdout.strip()[-800:] or "软件包管理器未能完成安装。")
        def completed(_, error):
            temporary.cleanup()
            self.busy = False
            if not error:
                try:
                    restart_with_documents(session(), self.glib.get_user_runtime_dir())
                except OSError as problem:
                    error = "新版已安装，请重新打开轻页。" + str(problem)
            self.app.release_update_review()
            self.dialog("软件更新", error)
            return False
        self.work(apply, completed)
