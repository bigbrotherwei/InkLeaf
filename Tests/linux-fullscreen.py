"""Exercise native GTK fullscreen and trusted WebKit keys under a real EWMH window manager."""
import json
import subprocess
import sys
import time

sys.path.insert(0, "/usr/lib/inkleaf")
from inkleaf import Gdk, GLib, InkLeaf
import gi
gi.require_version("GdkX11", "3.0")
from gi.repository import GdkX11


def wait_for(condition, description, timeout=10):
    deadline = time.monotonic() + timeout
    context = GLib.MainContext.default()
    while time.monotonic() < deadline:
        while context.pending():
            context.iteration(False)
        value = condition()
        if value:
            return value
        time.sleep(.025)
    raise AssertionError(description)


def script(source):
    result = []
    def done(value, error):
        result.append((value, error))
    page.script(source, done)
    js, error = wait_for(lambda: result and result[0], "JavaScript bridge")
    assert not error, error
    return json.loads(js.to_json(0))


def key(name):
    subprocess.run(["xdotool", "key", "--clearmodifiers", name], check=True)


def state(flag):
    return bool(host.get_window().get_state() & flag)


app = InkLeaf()
app.register(None)
app.hold()
page = app.new_document()
host = page.get_toplevel()
wait_for(lambda: page.ready and script("window.ink.ready"), "editor startup", timeout=40)
host.present()
page.web.grab_focus()
subprocess.run(["xdotool", "windowactivate", "--sync", str(GdkX11.X11Window.get_xid(host.get_window()))], check=True)
script("document.querySelector('.vditor-wysiwyg [contenteditable=true],.vditor-wysiwyg[contenteditable=true]').focus(); true")
bounds = tuple(host.get_size())
key("F11")
wait_for(host.is_fullscreen, "F11 did not enter native fullscreen")
script("window.ink.find.open(false); true")
key("Escape")
wait_for(lambda: script("document.getElementById('document-find').hidden"), "Escape did not dismiss Find")
assert host.is_fullscreen(), "Escape dismissed the editor panel and window fullscreen together"
key("Escape")
wait_for(lambda: not host.is_fullscreen(), "Escape did not leave native fullscreen")
wait_for(lambda: tuple(host.get_size()) == bounds, "ordinary window dimensions were not restored")

host.maximize()
wait_for(lambda: state(Gdk.WindowState.MAXIMIZED), "WM did not maximize")
key("Escape")
# A round trip through the editor lets any preceding native bridge messages run.
script("true")
assert state(Gdk.WindowState.MAXIMIZED), "Escape disturbed ordinary maximization"
key("F11")
wait_for(host.is_fullscreen, "maximize → fullscreen")
key("Escape")
wait_for(lambda: not host.is_fullscreen() and state(Gdk.WindowState.MAXIMIZED), "fullscreen → maximize")
host.destroy()
app.release()
print("PASS GTK full-screen Escape, Find priority and maximized window restoration", flush=True)
