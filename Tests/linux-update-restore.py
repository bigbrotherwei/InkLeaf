"""Exercise update review and a real exec of the installed GTK app in an isolated X11/D-Bus session."""
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

A = "春季 清单.md"
B = "两种色号.md"
C = "ink notes.md"
DRAFT = "新存的 手记.md"
LATE = "稍后打开.md"


def wait(probe, label, pump=None, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if pump:
            pump()
        result = probe()
        if result:
            return result
        time.sleep(.04)
    raise AssertionError("Timed out: " + label)


def stage_update(folder):
    sys.path.insert(0, "/usr/lib/inkleaf")
    from inkleaf import DocumentWindow, GLib, Gtk, InkLeaf
    import updater
    app = InkLeaf()
    app.register(None)
    app.hold()
    ctx = GLib.MainContext.default()

    def pump():
        while ctx.pending():
            ctx.iteration(False)

    def until(probe, label):
        return wait(probe, label, pump)

    def edit(page, text):
        result = []
        page.script("window.ink.load(" + json.dumps(text) + "); true", lambda value, err: result.append((value, err)))
        until(lambda: result, "load temporary draft")
        assert result[0][1] is None

    window1 = DocumentWindow(app)
    first = app.open_document(folder / A, window1)
    app.open_document(folder / B, window1)
    window2 = DocumentWindow(app)
    third = app.open_document(folder / C, window2)
    draft = app.new_document(window2)
    until(lambda: all(p.ready for p in app.pages()), "editors loaded")
    window1.select(first)
    draft.present()
    edit(first, "# Saved green")
    edit(third, "# Discard violet")
    edit(draft, "# New amber")
    for page in (first, third, draft):
        page.alert = lambda *_: Gtk.ResponseType.CANCEL
    contexts = []
    assert app.prepare_update(window2, contexts.append)
    until(lambda: not app.reviewing, "cancelled update review")
    assert not contexts and len(app.pages()) == 4 and not (folder / DRAFT).exists()
    assert (folder / A).read_text() == "# Green"

    first.alert = draft.alert = lambda *_: Gtk.ResponseType.YES
    third.alert = lambda *_: Gtk.ResponseType.NO
    draft.choose = lambda *_: folder / DRAFT
    alerts = []
    app.updater.dialog = lambda *args: alerts.append(args)
    updater.install_command = lambda _: ["/bin/false"]
    def install(session):
        temporary = tempfile.TemporaryDirectory(dir=folder)
        app.updater.install(temporary, Path(temporary.name) / "sample.deb", session)
    assert app.prepare_update(window2, install)
    until(lambda: alerts and not app.reviewing, "failed installer leaves document windows open")
    assert len(app.pages()) == 4 and (folder / DRAFT).read_text() == "# New amber"
    assert not list(Path(GLib.get_user_runtime_dir()).glob("inkleaf-update-*.json"))
    assert (folder / C).read_text() == "# Lilac" and (folder / A).read_text() == "# Saved green"

    window1.select(first)
    draft.present()
    # Package verification and APT itself have a separate integration test.
    # Replace only the system package command; keep the production exec and desktop entry point.
    updater.install_command = lambda _: ["/bin/true"]
    def finish(session):
        app.open_document(folder / "removed while installing.md")
        app.open_document(folder / LATE)
        app.open_document(folder / B)
        install(session)
    assert app.prepare_update(window2, finish)
    until(lambda: False, "exec of updated binary")


def xdo(*args, check=True):
    r = subprocess.run(["xdotool", *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, check=check, timeout=10)
    return r.stdout.strip()


def windows():
    ids = xdo("search", "--onlyvisible", "--name", " — 轻页$", check=False).split()
    return {wid: xdo("getwindowname", wid, check=False)[:-len(" — 轻页")] for wid in ids}


def title(wid):
    return windows().get(wid)


def cycle(wid, names):
    xdo("windowactivate", "--sync", wid)
    for name in names:
        xdo("key", "--clearmodifiers", "ctrl+Tab")
        wait(lambda: title(wid) == name, "restore tab order: " + name)


def quit_app(proc, wid):
    xdo("windowactivate", "--sync", wid)
    xdo("key", "--clearmodifiers", "ctrl+q")
    assert proc.wait(timeout=20) == 0


def verify(folder):
    env = dict(os.environ, XDG_CONFIG_HOME=str(folder / "config"), XDG_CACHE_HOME=str(folder / "cache"),
               XDG_RUNTIME_DIR=str(folder / "runtime"), GDK_BACKEND="x11", GTK_USE_PORTAL="0",
               GSETTINGS_BACKEND="memory", WEBKIT_DISABLE_COMPOSITING_MODE="1", LIBGL_ALWAYS_SOFTWARE="1")
    Path(env["XDG_RUNTIME_DIR"]).mkdir(mode=0o700)
    for name, text in ((A, "# Green"), (B, "# Blue"), (C, "# Lilac"), (LATE, "# Gold")):
        (folder / name).write_text(text, encoding="utf-8")
    wm = subprocess.Popen(["openbox", "--sm-disable"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    processes = []
    def start(*args):
        p = subprocess.Popen(args, env=env, cwd=folder)
        processes.append(p)
        return p
    try:
        wait(lambda: "_NET_ACTIVE_WINDOW" in subprocess.getoutput("xprop -root _NET_SUPPORTED"), "window manager")
        updated = start(sys.executable, "-B", str(Path(__file__).resolve()), "--stage", str(folder))
        def relaunched():
            if updated.poll() is not None:
                raise AssertionError("Update reviewer exited before restarting")
            args = Path("/proc/%d/cmdline" % updated.pid).read_bytes().split(b"\0")
            return args[args.index(b"--restore-update") + 1].decode() if b"--restore-update" in args else None
        token = wait(relaunched, "new installed editor process", timeout=75)
        wait(lambda: sorted(windows().values()) == sorted([A, DRAFT]), "restored windows and selected tabs")
        assert not list(Path(env["XDG_RUNTIME_DIR"]).glob("inkleaf-update-*.json"))
        by_title = {name: wid for wid, name in windows().items()}
        wait(lambda: xdo("getactivewindow") == by_title[DRAFT], "original frontmost document")
        cycle(by_title[A], [B, A])
        cycle(by_title[DRAFT], [LATE, C, DRAFT])
        quit_app(updated, by_title[DRAFT])
        wait(lambda: not windows(), "restored app quit")
        for args in [[], ["--restore-update", token]]:
            ordinary = start("/usr/bin/inkleaf", *args)
            wait(lambda: list(windows().values()) == ["未命名"], "no stale restore on ordinary or repeated launch")
            quit_app(ordinary, next(iter(windows())))
            wait(lambda: not windows(), "ordinary app quit")
        old = start("/usr/bin/inkleaf", str(folder / A), str(folder / B))
        wait(lambda: list(windows().values()) == [B], "1.1.7 flat-path restart")
        wid = next(iter(windows()))
        cycle(wid, [A, B])
        subprocess.run(["/usr/bin/inkleaf", C], cwd=folder, env=env, check=True, timeout=15)
        wait(lambda: title(wid) == C, "ordinary relative file forwarded to existing primary")
        quit_app(old, wid)
        print("PASS actual GTK update relaunch, two windows and active tabs, save/discard/cancel, "
              "failed install, missing and queued paths, one-use token and 1.1.7 arguments", flush=True)
    finally:
        for p in processes:
            if p.poll() is None:
                p.terminate()
                p.wait(timeout=10)
        wm.terminate()
        wm.wait(timeout=10)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--stage":
        stage_update(Path(sys.argv[2]))
    else:
        with tempfile.TemporaryDirectory() as scratch:
            verify(Path(scratch))
