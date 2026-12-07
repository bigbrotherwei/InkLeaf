"""Compare a baseline source tree with the checkout or installed DEB on the same X11 desktop."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]


def check_input_guards(inkleaf):
    # GDK source/delta fixtures exercise cases XTest's virtual wheel cannot produce.
    source, direction, mask = inkleaf.Gdk.InputSource, inkleaf.Gdk.ScrollDirection, inkleaf.Gdk.ModifierType
    for device, modifiers, axis, dx, dy, expected_dy in (
        (source.MOUSE, 0, direction.SMOOTH, 0, .35, .7),
        (source.TOUCHPAD, 0, direction.SMOOTH, 0, .35, .35),
        (source.TRACKPOINT, 0, direction.SMOOTH, 0, -1, -1),
        (source.MOUSE, mask.CONTROL_MASK, direction.UP, 0, 0, 0),
        (source.MOUSE, mask.SHIFT_MASK, direction.DOWN, 0, 0, 0),
        (source.MOUSE, 0, direction.RIGHT, 0, 0, 0),
        (source.MOUSE, 0, direction.SMOOTH, 1, -1, -1),
    ):
        event = SimpleNamespace(state=modifiers, direction=axis, delta_x=dx, delta_y=dy,
                                get_source_device=lambda: SimpleNamespace(get_source=lambda: device))
        inkleaf.scale_document_wheel(event)
        assert (event.direction, event.delta_x, event.delta_y) == (axis, dx, expected_dy), (device, modifiers, axis)
    print("PASS input fixtures for smooth mouse, touchpad, trackpoint, Ctrl, Shift, horizontal and diagonal", flush=True)


def measure(root, output, guards, installed):
    sys.path.insert(0, "/usr/lib/inkleaf" if installed else str(root / "Linux"))
    with tempfile.TemporaryDirectory(prefix="inkleaf-wheel-") as scratch:
        scratch = Path(scratch)
        for key in ("CONFIG", "DATA", "CACHE"):
            os.environ["XDG_" + key + "_HOME"] = str(scratch / key)
        import inkleaf
        from inkleaf import Gdk, GLib
        if guards:
            check_input_guards(inkleaf)
        if not installed:
            inkleaf.ASSETS = scratch / "app"
            for folder in ("Web", "Vendor"):
                shutil.copytree(root / folder, inkleaf.ASSETS / folder)
            (inkleaf.ASSETS / "version").write_text("wheel-test")
        source = scratch / "WheelDistance.md"
        paragraphs = ["Inspection paragraph %d" % n for n in range(350)]
        columns = 18
        table = "\n".join("|" + "|".join(row) + "|" for row in (
            ["Column %d" % n for n in range(columns)], ["---"] * columns,
            ["Value %d" % n for n in range(columns)]))
        source.write_text("\n\n".join(paragraphs[:175] + [table] + paragraphs[175:]), encoding="utf-8")
        app = inkleaf.InkLeaf()
        app.register(None)
        app.hold()
        page = app.open_document(source)
        context = GLib.MainContext.default()
        gtk_events = []

        def observe_scroll(_widget, event):
            if event.type == Gdk.EventType.SCROLL:
                device = event.get_source_device()
                has_direction, direction = event.get_scroll_direction()
                smooth, dx, dy = event.get_scroll_deltas()
                gtk_events.append({
                    "source": device.get_source().value_nick if device else None,
                    "direction": direction.value_nick if has_direction else "smooth",
                    "delta": [dx, dy] if smooth else None,
                })
            return False

        # GtkWidget::event precedes its specialized scroll-event handlers.
        page.web.connect("event", observe_scroll)

        def wait(test, label, timeout=15):
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                while context.pending():
                    context.iteration(False)
                if test():
                    return
                time.sleep(.01)
            raise AssertionError("Timed out: " + label)

        def js(expression):
            results = []
            page.script(expression, lambda obj, err: results.append((obj, err)))
            wait(lambda: results, "JavaScript result")
            obj, err = results[0]
            if err:
                raise AssertionError(str(err))
            return json.loads(obj.to_json(0))

        def settle(seconds):
            until = time.monotonic() + seconds
            wait(lambda: time.monotonic() >= until, "wheel animation")

        def xdo(*args):
            command = ["xdotool", *args]
            process = subprocess.Popen(command)
            wait(lambda: process.poll() is not None, " ".join(command))
            if process.returncode:
                raise subprocess.CalledProcessError(process.returncode, command)

        try:
            wait(lambda: page.ready and js("!!window.ink?.ready"), "ready source editor", 50)
            page.present()
            page.web.grab_focus()
            wid = subprocess.check_output(["xdotool", "search", "--onlyvisible", "--name", "WheelDistance.md"],
                                          text=True).splitlines()[-1]
            xdo("windowfocus", "--sync", wid)
            js("""
                window.area = editor.vditor.wysiwyg.element;
                window.grid = area.querySelector('table[data-block]');
                var sheet = document.createElement('style');
                sheet.textContent = 'table[data-block] :is(th, td) { min-width: 150px !important }';
                document.head.appendChild(sheet);
                window.observedWheel = [];
                document.addEventListener('wheel', e => observedWheel.push({
                    target:e.target.tagName, editable:e.target.isContentEditable,
                    delta:[e.deltaX,e.deltaY], mode:e.deltaMode
                }), {capture:true, passive:true});
                true
            """)
            settle(.5)
            assert js("grid.scrollWidth - grid.clientWidth > 500 && area.scrollHeight > 4000")

            def move(xy):
                dx, dy = page.web.translate_coordinates(page.get_toplevel(), 0, 0)
                xdo("mousemove", "--window", wid, str(round(xy[0] + dx)), str(round(xy[1] + dy)))

            results = {}
            for button, count, name in ((5, 1, "down"), (4, 1, "up"), (5, 3, "three_down"), (5, 1, "margin_down"),
                                        (7, 1, "table_right"), (5, 1, "table_down")):
                if name.startswith("table_"):
                    xy = js("""
                        grid.scrollIntoView({block:'center'}); grid.scrollLeft = 0;
                        var r = grid.rows[1].cells[0].getBoundingClientRect();
                        [r.left + r.width / 2, r.top + r.height / 2]
                    """)
                else:
                    xy = js("""
                        area.scrollTop = 1500;
                        var rect = area.getBoundingClientRect();
                        [rect.left + rect.width / 2, rect.top + rect.height / 2]
                    """)
                    if name == "margin_down":
                        xy[0] = js("area.getBoundingClientRect().left + 5")
                move(xy)
                settle(.12)
                hit = getattr(page.web, "over_editable", None)
                start = js("[area.scrollTop, grid.scrollLeft]")
                gtk_events.clear()
                xdo("click", "--repeat", str(count), "--delay", "110", str(button))
                settle(.8)
                end = js("[area.scrollTop, grid.scrollLeft]")
                print(name, "point", xy, "GTK editable", hit, "GDK", gtk_events,
                      "DOM", js("observedWheel.splice(0)"), flush=True)
                delta_y, delta_x = (b - a for a, b in zip(start, end))
                if button == 7:
                    assert abs(delta_y) <= 1 and delta_x > 0, (name, start, end)
                    results[name] = delta_x
                else:
                    assert abs(delta_x) <= 1 and delta_y * (1 if button == 5 else -1) > 0, (name, start, end)
                    results[name] = delta_y
            assert js("window.ink.snapshot()") == source.read_text(), "Wheel input changed the document"
            output.write_text(json.dumps(results))
            print("Measured wheel distance in CSS pixels:", results, flush=True)
        finally:
            page.get_toplevel().destroy()
            app.release()


def compare(baseline, candidate, installed):
    with tempfile.TemporaryDirectory() as directory:
        results = []
        for label, root in (("baseline", baseline), ("candidate", candidate)):
            output = Path(directory) / (label + ".json")
            print("Testing", label, "installed DEB" if installed and label == "candidate" else root, flush=True)
            command = [sys.executable, "-B", __file__, "--measure", str(root), "--output", str(output)]
            if label == "candidate":
                command.append("--check-input-guards")
                if installed:
                    command.append("--installed")
            subprocess.run(command, check=True, timeout=100)
            results.append(json.loads(output.read_text()))
    before, after = results
    for name, old in before.items():
        ratio = after[name] / old
        print("%s: %g -> %g CSS px (%.2fx)" % (name, old, after[name], ratio), flush=True)
        if name == "table_right":
            assert abs(after[name] - old) <= max(2, .05 * old), (name, ratio)
        else:
            assert 1.75 <= ratio <= 2.25, (name, ratio)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline-root", type=Path, default=ROOT / "baseline")
    parser.add_argument("--source-root", type=Path, default=ROOT)
    parser.add_argument("--measure", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--installed", action="store_true", help="Test the installed DEB as the candidate")
    parser.add_argument("--check-input-guards", action="store_true")
    args = parser.parse_args()
    if args.measure:
        measure(args.measure.resolve(), args.output, args.check_input_guards, args.installed)
    else:
        compare(args.baseline_root.resolve(), args.source_root.resolve(), args.installed)
