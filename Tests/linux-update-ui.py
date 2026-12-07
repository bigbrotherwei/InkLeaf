"""Exercise GTK progress, confirmation and restart without modifying the system."""
import os
import sys
import tempfile
import time
from pathlib import Path
from subprocess import CompletedProcess
from unittest.mock import patch
import gi
gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk
sys.path.insert(0, "/usr/lib/inkleaf")
import updater

class Workspace:
    def __init__(self):
        self.parent = Gtk.Window()
        self.parent.show_all()
    def get_active_window(self):
        return self.parent
    def release_update_review(self):
        pass

def wait(test):
    deadline = time.monotonic() + 8
    context = GLib.MainContext.default()
    while time.monotonic() < deadline:
        while context.pending():
            context.iteration(False)
        if test():
            return
        time.sleep(0.01)
    raise AssertionError("update UI did not finish")

with tempfile.TemporaryDirectory() as scratch:
    os.environ["XDG_CONFIG_HOME"] = scratch
    app = Workspace()
    docs = [str(Path(scratch) / "original note.md")]
    Path(docs[0]).write_text("saved")
    reviews, launches, prompts = [], [], []
    def reviewed(parent, complete):
        reviews.append(parent)
        complete(lambda: [(docs, 0)])
    service = updater.DesktopUpdater(app, reviewed)
    assert not service.automatic
    service.set_automatic(True)
    assert updater.DesktopUpdater(app, reviewed).automatic
    def choose(title, detail="", action=None):
        prompts.append((title, action))
        return True
    service.dialog = choose
    release = dict(version="2.3.45", name="new.deb", notes="功能更新\n• 标签\n\n问题修复\n• 保存")
    def fetch(release, folder, progress):
        progress(0.5)
        dest = folder / release["name"]
        dest.write_bytes(b"fixture")
        return dest
    def launch(command, args):
        assert args[:2] == ["inkleaf", "--restore-update"]
        launches.append((command, updater.take_update_session(args[2], GLib.get_user_runtime_dir())))
    with patch.object(updater, "latest_release", return_value=release), patch.object(updater, "verified_download", fetch), \
            patch.object(updater.subprocess, "run") as apt, patch.object(updater.os, "execv", launch):
        apt.return_value = CompletedProcess([], 0, stdout="")
        service.check(app.parent)
        wait(lambda: launches)
        assert launches == [("/usr/bin/inkleaf", [(docs, 0)])]
        assert reviews == [app.parent]
        assert [act for title, act in prompts if act] == ["下载更新", "安装并重启"]
        assert apt.call_args[0][0][:2] == ["/usr/bin/pkexec", "/usr/bin/apt-get"]
    with patch.object(updater, "latest_release", return_value=release):
        reviews.clear()
        service.check(app.parent)
        active = next(w for w in Gtk.Window.list_toplevels() if isinstance(w, Gtk.Dialog) and w.get_visible())
        active.response(Gtk.ResponseType.CANCEL)
        wait(lambda: not service.busy)
        assert not reviews
    app.parent.destroy()
print("PASS update dialog flow, saved-document restart command, manual cancellation and automatic preference")
