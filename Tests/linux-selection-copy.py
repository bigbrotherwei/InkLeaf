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


def check_image_clicks(page, wid, dx, dy, scale, clipboard, markdown):
    xdo("key", "--delay", "3", "ctrl+a", "ctrl+c")
    wait(lambda: clipboard.wait_for_text() == markdown, "full copy before scrolling to a picture")
    image_state = """(() => {
      const body=editor.vditor.wysiwyg.element, image=body.querySelector('img[alt="SampleI0000"]');
      const viewport=body.getBoundingClientRect(), rect=image.getBoundingClientRect();
      const top=Math.max(rect.top,viewport.top)+14, bottom=Math.min(rect.bottom,viewport.bottom)-14;
      const x=rect.left+rect.width/3, y=(top+bottom)/2;
      return {point:bottom>top+16 && document.elementFromPoint(x,y)===image ? [x,y] : null,
              scroll:body.scrollTop, above:rect.bottom<viewport.top+32,
              wheel:[viewport.left+viewport.width*.56,viewport.top+viewport.height*.58],
              selected:!getSelection().isCollapsed};
    })()"""
    def move(point):
        xdo("mousemove","--window",wid,str(round(dx+point[0]*scale)),str(round(dy+point[1]*scale)))
    initial = evaluate(page, image_state)
    move(initial["wheel"])
    for _ in range(35):
        state = evaluate(page, image_state)
        assert state["selected"], "scrolling cleared the document selection"
        if state["point"] and state["scroll"] != initial["scroll"]:
            break
        xdo("click", "4" if state["above"] else "5")
        wait(lambda: evaluate(page, "editor.vditor.wysiwyg.element.scrollTop") != state["scroll"],
             "native wheel moves the document to the image", 3)
    else:
        raise AssertionError(("image did not enter viewport through native scrolling",state))
    # Observe release and two paint frames so the first check cannot pass before
    # the click reaches WebKit.
    evaluate(page, """(() => {
      window.imageReleasePainted=false;
      const released=() => requestAnimationFrame(() => requestAnimationFrame(() => {window.imageReleasePainted=true}));
      for (const type of ['pointerup','mouseup']) window.addEventListener(type,released,{capture:true,once:true});
      return true;
    })()""")
    move(state["point"])
    xdo("mousedown","1","mouseup","1")
    wait(lambda: evaluate(page, "window.imageReleasePainted"), "first image release was painted", 4)
    first_click = time.monotonic()
    assert evaluate(page, "getSelection().isCollapsed && !document.querySelector('#image-settings[open],#diagram-viewer[open]')"), \
        "first image click must clear the selection without opening settings or the viewer"
    state = evaluate(page, image_state)
    assert state["point"], "first click scrolled the picture away"
    xdo("key", "ctrl+c")
    wait(clipboard.wait_is_image_available, "copy clicked picture to GTK clipboard", 5)
    picture = clipboard.wait_for_image()
    assert picture and (picture.get_width(), picture.get_height()) == (640, 360)
    # Keep the copy click and the following double-click distinct in GTK's
    # click counter, even if the clipboard operation is unusually fast.
    interval = Gtk.Settings.get_default().get_property("gtk-double-click-time") / 1000
    wait(lambda: time.monotonic() > first_click + interval + .05, "end of single-click interval")
    state = evaluate(page, image_state)
    assert state["point"], "picture moved out of view after copy"
    move(state["point"])
    evaluate(page, """(() => {
      window.pictureClicks = [];
      for (const name of ['click','dblclick']) window.addEventListener(name, e => {
        window.pictureClicks.push([e.type,e.detail,e.target.tagName,Math.round(e.timeStamp)]);
      },true);
      return true;
    })()""")
    xdo("click", "--repeat", "2", "--delay", "75", "1")
    try:
        wait(lambda: evaluate(page, "!!document.querySelector('#diagram-viewer[open]')"), "double click opens preview", 5)
    finally:
        print("GTK picture clicks", evaluate(page, "window.pictureClicks"), flush=True)
    evaluate(page, """document.querySelector('#diagram-viewer [data-view=settings]').click(); true""")
    wait(lambda: evaluate(page, """document.getElementById('image-settings').open &&
      document.getElementById('image-alt').value==='SampleI0000'"""), "preview opens settings for this image", 5)
    print("PASS native scroll to picture, clear selection, copy PNG, zoom and open settings", flush=True)


def check_heading_whitespace():
    path = folder / "Garden-heading-whitespace.md"
    lead = "".join("Garden bed %d.\n\n" % i for i in range(32))
    tail = "".join("Seed tray %d.\n\n" % i for i in range(14))
    source = ("# Garden log\n\n" + lead + "## Orchard notes\n\n### Afternoon observations\n\n"
              "| Tree | Count |\n| --- | --- |\n| Plum | 3 |\n\n" + tail + "End of the log.\n")
    path.write_text(source, encoding="utf-8")
    page = app.open_document(path)
    wait(lambda: page.ready and evaluate(page, "!!editor.vditor.wysiwyg.element.querySelector('table')"),
         "headings above table in the short document")
    host = page.get_toplevel()
    tools = host.notebook.get_action_widget(Gtk.PackType.END)
    refresh = next(b for b in tools.get_children() if isinstance(b, Gtk.Button) and b.get_label() == "刷新")
    assert refresh.get_mapped(), "Refresh must be visible"
    source += "\nLanterns lit.\n"
    path.write_text(source, encoding="utf-8")
    refresh.clicked()
    wait(lambda: "Lanterns lit." in page.current and not page.saving, "GTK refresh of current file")
    assert evaluate(page, "window.ink.snapshot().includes('Lanterns lit.')")
    assert path.read_text(encoding="utf-8") == source
    print("PASS GTK header button reloads the current file", flush=True)
    page.present()
    page.web.grab_focus()
    wid = subprocess.check_output(["xdotool","search","--onlyvisible","--name",path.name],text=True).splitlines()[-1]
    xdo("windowfocus","--sync",wid)
    dx,dy = page.web.translate_coordinates(host,0,0)
    clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
    point = wait(lambda: evaluate(page, """(() => {
      const link=document.querySelectorAll('#document-outline [role=link]')[1];
      if (!link?.getClientRects().length) return null;
      const b=editor.vditor.wysiwyg.element, box=link.getBoundingClientRect();
      b.focus(); getSelection().collapse(b.querySelector('h1').firstChild,0);
      return [box.left+62, box.top+box.height/2, innerWidth];
    })()"""), "visible outline link")
    scale = page.web.get_allocated_width()/point[2]
    xdo("key", "ctrl+a")
    wait(lambda: evaluate(page, "!getSelection().isCollapsed"), "full selection before outline")
    xdo("mousemove","--window",wid,str(round(dx+point[0]*scale)),str(round(dy+point[1]*scale)),"click","1")
    wait(lambda: evaluate(page, """getSelection().isCollapsed && editor.vditor.wysiwyg.element.scrollTop>150 &&
        document.querySelector('#document-outline [aria-current]')?.textContent.includes('Orchard')"""),
        "first click navigates to selected section", 3)
    for area, marker in (("h2-right","orchid"),("gap","fern"),("h3-right","poppy")):
        evaluate(page, """(() => { const b=editor.vditor.wysiwyg.element; b.focus();
          getSelection().collapse(b.querySelector('h1').firstChild,0); b.scrollTop=0; return true; })()""")
        expected = evaluate(page,"window.ink.snapshot()")
        clipboard.set_text("Awaiting heading copy", -1)
        xdo("key","--delay","3","ctrl+a","ctrl+c")
        wait(lambda: clipboard.wait_for_text()==expected,"full copy before heading "+area)
        scroll_state = """(() => {
          const b=editor.vditor.wysiwyg.element, v=b.getBoundingClientRect(), h=b.querySelector('h2').getBoundingClientRect();
          const table=b.querySelector('table').getBoundingClientRect();
          return {scroll:b.scrollTop,visible:h.top>v.top+8 && table.top<v.bottom-24, above:h.top<v.top+8,
                  scale:innerWidth,x:v.left+v.width*.57,y:v.top+v.height*.53,selected:!getSelection().isCollapsed};
        })()"""
        initial = evaluate(page,scroll_state)
        scale = page.web.get_allocated_width()/initial["scale"]
        xdo("mousemove","--window",wid,str(round(dx+initial["x"]*scale)),str(round(dy+initial["y"]*scale)))
        # Wait after each notch so an accelerated wheel cannot carry the next
        # heading under the point after its geometry has been measured.
        rest = """(() => {
          const b=editor.vditor.wysiwyg.element; let last=b.scrollTop, since=performance.now();
          window.headingScrollRested=false;
          function inspect(now) {
            if (last!==b.scrollTop) {last=b.scrollTop; since=now;}
            if (now-since>=140) window.headingScrollRested=true; else requestAnimationFrame(inspect);
          }
          requestAnimationFrame(inspect); return true;
        })()"""
        for _ in range(55):
            state = evaluate(page,scroll_state)
            assert state["selected"], ("full selection lost before the first click",area,state)
            if state["visible"] and state["scroll"]!=initial["scroll"]:
                break
            xdo("click","4" if state["above"] else "5")
            wait(lambda: evaluate(page,"editor.vditor.wysiwyg.element.scrollTop")!=state["scroll"],
                 "native wheel moved after full copy before heading "+area,3)
            evaluate(page,rest)
            wait(lambda: evaluate(page,"window.headingScrollRested"),"wheel stopped at the heading",5)
        else:
            raise AssertionError(("native wheel did not reach heading",area,state))
        spot = evaluate(page,"""(() => {
          const body=editor.vditor.wysiwyg.element, h2=body.querySelector('h2'), h3=body.querySelector('h3');
          const upper=h2.getBoundingClientRect(), lower=h3.getBoundingClientRect(), r=document.createRange();
          const title=AREA==='h3-right' ? h3 : h2, titleBox=title.getBoundingClientRect();
          r.selectNodeContents(title); const text=r.getBoundingClientRect();
          const right=AREA!=='gap', x=Math.min(titleBox.right-18,text.right+120);
          const y=right ? titleBox.top+titleBox.height/2 : (upper.bottom+lower.top)/2;
          const hit=document.elementFromPoint(x,y);
          const target=right ? title.contains(hit) && x>text.right+10 : hit===body && y>upper.bottom && y<lower.top;
          window.headingPress=null;
          const press=e=>{
            if (window.headingPress) return;
            window.headingPress={tag:e.target.tagName,expected:right?title.contains(e.target):e.target===body,
                                 scroll:body.scrollTop,x:e.clientX,y:e.clientY};
          };
          for(const t of ['pointerdown','mousedown']) window.addEventListener(t,press,{capture:true,once:true});
          return {x,y,target,hit:hit?.tagName,scale:innerWidth,table:body.querySelector('table').textContent,
                  text:body.innerText,selected:!getSelection().isCollapsed,gap:lower.top-upper.bottom};
        })()""".replace("AREA",json.dumps(area)))
        assert spot["target"] and spot["selected"], (area,spot)
        scale = page.web.get_allocated_width()/spot["scale"]
        xdo("mousemove","--window",wid,str(round(dx+spot["x"]*scale)),str(round(dy+spot["y"]*scale)),
            "mousedown","1","mouseup","1")
        press = wait(lambda: evaluate(page,"window.headingPress"),"native press on the measured "+area,5)
        assert press["expected"] and abs(press["scroll"]-state["scroll"])<2, (area,spot["hit"],state["scroll"],press)
        print("Heading first native press",area,press,flush=True)
        wait(lambda: evaluate(page,"""(() => {
          const s=getSelection(), b=editor.vditor.wysiwyg.element;
          return s.isCollapsed && b.contains(s.focusNode) && document.activeElement===b;
        })()"""),"heading "+area+" click clears full selection",5)
        xdo("type","--clearmodifiers","--delay","4",marker)
        typed = wait(lambda: evaluate(page,"""(() => {
          const b=editor.vditor.wysiwyg.element, marker=MARKER;
          if (!b.innerText.includes(marker)) return null;
          return {h2:b.querySelector('h2').textContent,h3:b.querySelector('h3').textContent,text:b.innerText,
                  table:b.querySelector('table').textContent};
        })()""".replace("MARKER",json.dumps(marker))), "type after clicking the heading "+area,5)
        assert typed["table"]==spot["table"] and typed["text"].replace(marker,"",1)==spot["text"], (area,typed)
        allowed = [typed["h2"],typed["h3"]] if area=="gap" else [typed[area[:2]]]
        assert any(marker in heading for heading in allowed), (area,typed)
        print("PASS full copy, native scroll, click and type in heading whitespace",area,
              "scrolled",state["scroll"]-initial["scroll"],"CSS px",flush=True)
    host.destroy()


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
    evaluate(page, "window.copyMeasuring=false; true")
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
    evaluate(page, """(() => {
      const nativeSet=DataTransfer.prototype.setData;
      DataTransfer.prototype.setData=function(type,value) {
        if (type==='text/plain') window.lastPlainCopy=value;
        return nativeSet.apply(this,arguments);
      };
      return true;
    })()""")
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
    submitted = evaluate(page, "window.lastPlainCopy || null")
    evaluate(page, """window.ink.flush().then(text=>{window.flushedAfterCopy=text}); true""")
    updated = wait(lambda: evaluate(page,"window.flushedAfterCopy || null"),"latest saved Markdown after the second copy")
    details = {label:[len(value),value[-28:]] if value is not None else None for label,value in
               (("submitted",submitted),("clipboard",copied_after_edit),("flushed",updated))}
    print("Edited copy at DOM write, clipboard, and later flush",count,json.dumps(details),flush=True)
    assert submitted is not None and submitted == copied_after_edit, ("native clipboard differs from submitted Markdown",details)
    assert updated.count(inserted)==1 and seq.findall(updated)==expected and path.read_text()==source
    print("Markdown clipboard fidelity",count,dict(originalExact=actual==source,editedExact=copied_after_edit==updated,
          originalChars=len(source),clipboardChars=len(actual),editedChars=len(updated)),flush=True)
    assert actual == source, ("first copy differs from original Markdown",len(actual),len(source))
    if copied_after_edit != updated:
        mismatch = next((i for i,(a,b) in enumerate(zip(copied_after_edit,updated)) if a!=b),
                        min(len(copied_after_edit),len(updated)))
        extent = slice(max(0,mismatch-24),mismatch+42)
        raise AssertionError(("second copy differs from current Markdown",len(copied_after_edit),len(updated),mismatch,
                              copied_after_edit[extent],updated[extent]))
    assert times["clickToPaint"] < 500 and times["clickToPixels"] < 650, ("copy blocked next click",times)
    # A second, partial drag after a full copy must still use the ordinary text
    # selection. Moving the mouse after release must not extend the dragged word.
    points = evaluate(page, """(() => {
      const p=editor.vditor.wysiwyg.element.querySelectorAll(':scope > p')[1], node=p.firstChild;
      p.scrollIntoView({block:'center'});
      const r=document.createRange(); r.setStart(node,12); r.setEnd(node,18);
      const box=r.getBoundingClientRect(), y=box.top+box.height/2;
      return [box.left+1, box.right-1,y,p.contains(document.elementFromPoint(box.left+1,y))];
    })()""")
    assert points[3], ("partial drag source is not visible",points)
    x1,x2 = (str(round(dx + x*scale)) for x in points[:2])
    row_y = str(round(dy + points[2]*scale))
    xdo("mousemove", "--window", wid, x1, row_y, "mousedown", "1", "mouseup", "1")
    wait(lambda: evaluate(page, """getSelection().isCollapsed &&
      editor.vditor.wysiwyg.element.querySelectorAll(':scope > p')[1].contains(getSelection().focusNode)"""),
      "ordinary caret before dragging a partial word", 5)
    xdo("mousemove", "--window", wid, x2, row_y, "mousedown", "1")
    xdo("mousemove", "--window", wid, x1, row_y)
    xdo("mouseup", "1")
    partial = wait(lambda: evaluate(page, """(() => {
      const s=getSelection(), p=editor.vditor.wysiwyg.element.querySelectorAll(':scope > p')[1];
      return p.contains(s.anchorNode) && p.contains(s.focusNode) && !s.isCollapsed ? s.toString() : null;
    })()"""), "native partial text drag", 8)
    assert len(partial) <= 8 and partial in probe_line, partial
    target_point = evaluate(page,"""(() => {
      const node=editor.vditor.wysiwyg.element.querySelectorAll(':scope > p')[2].firstChild;
      const r=document.createRange(); r.setStart(node,16); r.setEnd(node,17);
      const rect=r.getBoundingClientRect(); return [rect.left,rect.top+rect.height/2];
    })()""")
    xdo("mousemove", "--window", wid, str(round(dx+target_point[0]*scale)), str(round(dy+target_point[1]*scale)),
        "key", "--delay", "3", "ctrl+c")
    wait(lambda: clipboard.wait_for_text()==partial, "copy just the selected word after mouse release", 8)
    xdo("mousedown","1","mouseup","1")
    wait(lambda: evaluate(page, """getSelection().isCollapsed &&
         editor.vditor.wysiwyg.element.querySelectorAll(':scope > p')[2].contains(getSelection().focusNode)"""),
         "ordinary click after copying a partial selection", 8)
    print("PASS ordinary mouse release and partial clipboard",count,flush=True)
    if count == "reported":
        check_image_clicks(page,wid,dx,dy,scale,clipboard,updated)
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
    check_heading_whitespace()
    assert not failures, failures
    print("PASS complete clipboard, prompt selection repaint and typing only at the clicked caret",flush=True)
finally:
    app.release()
    scratch.cleanup()
