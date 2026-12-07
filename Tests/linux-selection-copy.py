"""Measure real Ctrl+A/C and the very next click in the installed Ubuntu editor."""
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import threading
import time
import zlib
from pathlib import Path

# Keep the user's settings and clipboard manager out of this disposable test.
scratch = tempfile.TemporaryDirectory()
folder = Path(scratch.name)
os.environ.update(XDG_CONFIG_HOME=str(folder / "config"), XDG_CACHE_HOME=str(folder / "cache"),
                  GDK_BACKEND="x11", GTK_USE_PORTAL="0", GSETTINGS_BACKEND="memory",
                  WEBKIT_DISABLE_COMPOSITING_MODE="1", LIBGL_ALWAYS_SOFTWARE="1")
sys.path.insert(0, "/usr/lib/inkleaf")
from inkleaf import Gdk, GLib, Gtk, InkLeaf, WebKit2

seq = re.compile(r"Sample[A-Z]\d{4}")
note = "Amber booklet margin. "
start_line = "SampleA0001 Warm breeze across the garden."
probe_line = "SampleA0002 Sunlit meadow under the evening sky."
target_line = "SampleA0003 Paper kites above the lake."
inserted = "qzxy"
app = InkLeaf()
app.register(None)
app.hold()
loop = GLib.MainContext.default()


def wait(test, label, timeout=30):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        while loop.pending():
            loop.iteration(False)
        answer = test()
        if answer:
            return answer
        time.sleep(.006)
    raise AssertionError("Timed out: " + label)


def evaluate(page, script):
    reply = []
    page.script(script, lambda value, error: reply.append((value, error)))
    value, error = wait(lambda: reply and reply[0], "WebKit scripting", 60)
    assert not error, error
    raw = value.to_json(0)
    return json.loads(raw) if raw is not None else None


def fixture(count):
    blocks = ["# SampleA0000", start_line, probe_line, target_line]
    for i in range(count):
        blocks.extend(["## SampleH%04d" % i, ("SampleP%04d " % i) + note * 4])
        if i % 4 == 0:
            blocks.extend(["| Column | Entry |\n| --- | --- |\n| SampleT%04d | SampleU%04d |" % (i, i),
                           "```json\n{\n  \"lantern\": \"SampleC%04d\"\n}\n```" % i])
    blocks.append("SampleZ9999 All pages accounted for.")
    return "\n\n".join(blocks) + "\n"


def reported_fixture():
    # Match the reported 21,385 characters and 365 physical lines, including 20
    # independent local pictures and eight 20-row tables with 3–6 columns.
    blocks = ["# SampleA0000", start_line, probe_line, target_line]
    def png_chunk(name, data):
        return struct.pack(">I",len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data) & 0xffffffff)
    def image(index):
        width,height = 640,360
        stripes = [b"\0" + bytes((65 + index * 6, 75 + k * 22, 190 - k * 10)) * width for k in range(5)]
        raw = b"".join(stripes[(row // 25) % len(stripes)] for row in range(height))
        name = "garden-swatch-%02d.png" % index
        (folder/name).write_bytes(b"\x89PNG\r\n\x1a\n" +
            png_chunk(b"IHDR",struct.pack(">2I5B",width,height,8,2,0,0,0)) +
            png_chunk(b"IDAT",zlib.compress(raw)) + png_chunk(b"IEND",b""))
        return "![SampleI%04d](%s)" % (index,name)
    cell = picture = 0
    for i,width in enumerate((3,4,5,6,4,5,3,6)):
        blocks.extend(["## SampleH%04d" % i, "SampleP%04d 田野里的观察记录。" % i])
        rows = [["栏目" + str(j) for j in range(width)], ["---"] * width]
        for _ in range(19):
            rows.append(["SampleT%04d" % (cell+j) for j in range(width)])
            cell += width
        blocks.append("\n".join("| " + " | ".join(row) + " |" for row in rows))
        for _ in range(3 if i < 4 else 2):
            blocks.append(image(picture))
            picture += 1
        blocks.append("```json\n{\n  \"lantern\": \"SampleC%04d\"\n}\n```" % i)
    lines = "\n\n".join(blocks).splitlines()
    garden = "春日整理的画册记录了海湾、草地与花圃的光线，方便下次比对同一位置的颜色。"
    fillers = []
    while len(lines) < 363:
        if len(lines) % 2:
            lines.append("")
        else:
            fillers.append(len(lines))
            lines.append("SampleN%04d " % len(fillers))
    lines.extend(["", "SampleZ9999 All pages accounted for."])
    remaining = 21385 - len("\n".join(lines) + "\n")
    assert remaining >= 0 and fillers
    per_line,extra = divmod(remaining,len(fillers))
    for i,n in enumerate(fillers):
        size = per_line + (i < extra)
        lines[n] += (garden * (size // len(garden) + 1))[:size]
    result = "\n".join(lines) + "\n"
    assert len(result)==21385 and len(result.splitlines())==365 and picture==20
    return result


def xdo(*args):
    subprocess.run(["xdotool", *args], check=True, timeout=10)


def run_case(count):
    path = folder / ("Garden-%s.md" % count)
    source = reported_fixture() if count == "reported" else fixture(count)
    path.write_text(source, encoding="utf-8")
    page = app.open_document(path)
    wait(lambda: page.ready, "open test document", 90)
    wait(lambda: evaluate(page, "!!editor.vditor.wysiwyg.element.querySelector('p:last-child') && "
                          "editor.vditor.wysiwyg.element.querySelector('p:last-child').textContent.includes('SampleZ9999')"), "full document", 60)
    if count == "reported":
        wait(lambda: evaluate(page, """(() => { const imgs=editor.vditor.wysiwyg.element.querySelectorAll('img');
          return imgs.length===20 && [...imgs].every(img=>img.naturalWidth===640); })()"""), "twenty local pictures loaded", 60)
    host = page.get_toplevel()
    page.present()
    page.web.grab_focus()
    wid = subprocess.check_output(["xdotool", "search", "--onlyvisible", "--name", path.name], text=True).splitlines()[-1]
    xdo("windowfocus", "--sync", wid)
    dx, dy = page.web.translate_coordinates(host, 0, 0)
    clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
    clipboard.set_text("Initial clipboard", -1)

    copy_started = threading.Event()
    manager = page.web.get_user_content_manager()
    manager.connect("script-message-received::selectionCopyProbe", lambda *_: copy_started.set())
    assert manager.register_script_message_handler("selectionCopyProbe")

    geometry = evaluate(page, """(() => {
      const body = editor.vditor.wysiwyg.element;
      const [source, probe, target] = [...body.querySelectorAll(':scope > p')].slice(0,3);
      body.focus(); getSelection().collapse(source.firstChild,10); body.scrollTop = 0;
      const box=(node, start, end) => {
        const range=document.createRange();
        range.setStart(node.firstChild,start); range.setEnd(node.firstChild,end);
        const r=range.getBoundingClientRect(); return [r.left,r.top,r.width,r.height];
      };
      const targetRect=box(target,16,17), x=targetRect[0]+targetRect[2]*.16, y=targetRect[1]+targetRect[3]/2;
      const point=document.caretRangeFromPoint(x,y);
      const events=window.copyTimes={};
      for (const [name,key] of [['keydown','a'],['keydown','c'],['copy','copy'],['mousedown','down'],['click','click']]) {
        window.addEventListener(name,event=>{
          if (window.copyMeasuring && (name!=='keydown' || (event.ctrlKey && event.key.toLowerCase()===key))) {
            events[key]=Date.now();
            if (key==='c' || key==='copy') {
              events.fullRange=!getSelection().isCollapsed;
              if (key==='c') window.webkit.messageHandlers.selectionCopyProbe.postMessage(true);
            }
            if (key==='click') {
              events.hitTarget=target.contains(event.target);
              function inspect(){
                const s=getSelection();
                if (s.isCollapsed && target.contains(s.focusNode)) {
                  events.collapsed=Date.now(); events.offset=s.focusOffset;
                  requestAnimationFrame(()=>{events.frame=Date.now()});
                } else if (Date.now()-events.click<7000) requestAnimationFrame(inspect);
              }
              requestAnimationFrame(inspect);
            }
          }
        },true);
      }
      return {probe:box(probe,1,28), target:[x,y], offset:point.startOffset,
              hit:target.contains(point.startContainer), scale:innerWidth,
              tables:body.querySelectorAll('table').length, images:body.querySelectorAll('img').length,
              rows:body.querySelectorAll('tbody tr').length, code:body.querySelectorAll('[data-type="code-block"]').length};
    })()""")
    assert geometry["hit"] and geometry["rows"] and geometry["code"], geometry
    print("Document metrics",count,dict(chars=len(source),lines=len(source.splitlines()),tables=geometry["tables"],
                                         images=geometry["images"],tableRows=geometry["rows"]),flush=True)
    scale = page.web.get_allocated_width() / geometry["scale"]
    pt_x, pt_y = round(dx + geometry["target"][0]*scale), round(dy + geometry["target"][1]*scale)
    box = geometry["probe"]
    def pixels():
        pix = Gdk.pixbuf_get_from_window(host.get_window(), round(dx+box[0]*scale), round(dy+box[1]*scale),
                                        round(box[2]*scale), round(box[3]*scale))
        return bytes(pix.get_pixels())
    def change(base, current):
        return sum(abs(a-b)>22 for a,b in zip(base,current))/len(base)
    def setup_caret():
        evaluate(page, """(() => { const body=editor.vditor.wysiwyg.element; body.focus();
          getSelection().collapse(body.querySelector(':scope > p').firstChild, 10); return true; })()""")

    # Calibrate the visible text highlight in a different paragraph. This is
    # before the measured operation and uses no copy. The measured keys run without delays.
    setup_caret()
    at_source = "getSelection().isCollapsed && getSelection().focusNode?.parentElement?.textContent.includes('SampleA0001')"
    wait(lambda: evaluate(page, at_source), "initial caret")
    unselected = pixels()
    xdo("key", "--delay", "3", "ctrl+a")
    wait(lambda: not evaluate(page, "getSelection().isCollapsed"), "select-all calibration")
    wait(lambda: change(unselected, pixels()) > .08, "visible native selection")
    selected = pixels()
    setup_caret()
    wait(lambda: evaluate(page, at_source) and change(unselected,pixels())<.04, "visual control reset")
    evaluate(page, "window.copyMeasuring=true; true")
    send = {}
    def send_events():
        try:
            send["begin"] = time.time()*1000
            xdo("key", "--delay", "3", "ctrl+a", "ctrl+c")
            # GTK forwards keyboard shortcuts and pointer events on separate paths. Trigger
            # the click as soon as the web process receives C, while its copy is still running.
            if not copy_started.wait(12):
                raise AssertionError("Ctrl+C did not reach the WebView")
            send["click"] = time.time()*1000
            xdo("mousemove", "--window", wid, str(pt_x), str(pt_y), "mousedown", "1", "mouseup", "1")
        except Exception as error:
            send["error"] = str(error)
    events = threading.Thread(target=send_events)
    events.start()
    try:
        wait(lambda: evaluate(page, "window.copyTimes.frame || false"), "clicked caret painted", 10)
    except AssertionError:
        print("Selection timeout", count, send, evaluate(page, "window.copyTimes"), flush=True)
        raise
    events.join(10)
    assert "error" not in send, send
    diag = evaluate(page, "window.copyTimes")
    visual = wait(lambda: time.time()*1000 if change(unselected, pixels()) < .04 else None, "original pixels after copy", 4)
    copy_stamp = diag.get("copy", diag["c"])
    times = dict(selectToCopy=copy_stamp-diag["a"], copyToMouseDown=diag["down"]-copy_stamp,
                 keyCToCaret=diag["collapsed"]-diag["c"],
                 clickToCaret=round(diag["collapsed"]-send["click"]), clickToPaint=round(diag["frame"]-send["click"]),
                 clickToPixels=round(visual-send["click"]), selectionPixelChange=round(change(unselected,selected),3))
    print("Native selection timeline",count,json.dumps(dict(times,fullRange=diag["fullRange"],hit=diag["hitTarget"])),flush=True)
    assert diag["fullRange"] and diag["hitTarget"] and abs(diag["offset"]-geometry["offset"])<=1, (diag, geometry)
    actual = clipboard.wait_for_text()
    assert actual, "empty system clipboard"
    xdo("type", "--clearmodifiers", "--delay", "4", inserted)
    wait(lambda: evaluate(page, "editor.vditor.wysiwyg.element.querySelectorAll(':scope > p')[2].textContent.includes('qzxy')"), "type in clicked paragraph")
    target = evaluate(page, "editor.vditor.wysiwyg.element.querySelectorAll(':scope > p')[2].textContent")
    assert target == target_line[:diag["offset"]] + inserted + target_line[diag["offset"]:], target
    # Exercise real copy again before asking the editor to serialize its current state.
    xdo("key", "--delay", "3", "ctrl+a", "ctrl+c")
    def edited_clipboard():
        value = clipboard.wait_for_text()
        return value if value and inserted in value else None
    copied_after_edit = wait(edited_clipboard, "system clipboard after typing and copying again", 15)
    # All distinct headings, prose, table cells and code must appear exactly once, in input order.
    expected = seq.findall(source)
    copied = seq.findall(actual)
    print("Selection-copy", count, json.dumps(dict(times, copiedTokens=len(copied), expectedTokens=len(expected),
                                                   clipboardBytes=len(actual.encode())),sort_keys=True),flush=True)
    assert copied == expected, (len(copied),len(expected),copied[:9],copied[-5:])
    assert actual.count(note.strip()) == source.count(note.strip()) and all(x in actual for x in (start_line,probe_line,target_line))
    if count == "reported":
        assert all("garden-swatch-%02d.png" % i in actual for i in range(20))
    updated = evaluate(page, "window.ink.snapshot()")
    assert updated.count(inserted)==1 and seq.findall(updated)==expected and path.read_text()==source
    print("Markdown clipboard fidelity",count,dict(originalExact=actual==source,editedExact=copied_after_edit==updated,
          originalChars=len(source),clipboardChars=len(actual),editedChars=len(updated)),flush=True)
    assert actual == source, ("first copy differs from original Markdown",len(actual),len(source))
    assert copied_after_edit == updated, ("second copy differs from current Markdown",len(copied_after_edit),len(updated))
    assert times["clickToPaint"] < 500 and times["clickToPixels"] < 650, ("copy blocked next click",times)
    host.destroy()
    return times


try:
    print("WebKitGTK %s.%s.%s" % (WebKit2.get_major_version(),WebKit2.get_minor_version(),WebKit2.get_micro_version()),flush=True)
    failures = []
    for n in ([v if v=="reported" else int(v) for v in sys.argv[1:]] if sys.argv[1:] else (48,"reported",192)):
        try:
            run_case(n)
        except AssertionError as failure:
            print("FAILED selection case", n, str(failure), flush=True)
            failures.append((n,str(failure)))
            for host in app.workspaces():
                host.destroy()
    assert not failures, failures
    print("PASS complete clipboard, prompt selection repaint and typing only at the clicked caret",flush=True)
finally:
    app.release()
    scratch.cleanup()
