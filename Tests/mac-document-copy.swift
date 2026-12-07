import AppKit
import WebKit

@_silgen_name("usePrivateCopyPasteboard")
private func usePrivateCopyPasteboard()

private struct Failure: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

struct CheckError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

@main
enum Verify {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            do { try await withTestMouse { try await run() }; print("PASS · Mac 文档全选、系统剪贴板和复制后的原生点击输入"); exit(0) }
            catch { print("FAIL ·", error.localizedDescription); exit(1) }
        }
        app.run()
    }

    @MainActor static func run() async throws {
        let root = URL(fileURLWithPath: CommandLine.arguments[1])
        let template = URL(fileURLWithPath: CommandLine.arguments[2])
        let source = try String(contentsOf: template, encoding: .utf8)
        let baseline = CommandLine.arguments.contains("--baseline")
        let draft = MarkdownDocument()
        draft.fileURL = template
        try draft.read(from: Data(source.utf8), ofType: "Markdown")
        let webEditor = EditorWindow(document: draft, resources: root)
        draft.addWindowController(webEditor)
        guard let win = webEditor.window else { throw Failure("Missing window") }
        let portrait = CommandLine.arguments.contains("--portrait")
        win.setContentSize(portrait ? NSSize(width:1080,height:1920) : NSSize(width:940,height:650))
        webEditor.showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
        win.makeKeyAndOrderFront(nil)
        let web = webEditor.web
        if portrait { print("Mac portrait editor viewport",web.bounds.size) }
        win.makeFirstResponder(web)
        defer { draft.close() }
        func js(_ value: String, _ args: [String:Any] = [:]) async throws -> Any? {
            try await web.callAsyncJavaScript(value, arguments: args, in: nil, contentWorld: .page)
        }
        func wait(_ value: String) async throws {
            let limit = ProcessInfo.processInfo.systemUptime + 8
            while try await js("return " + value) as? Bool != true {
                if ProcessInfo.processInfo.systemUptime >= limit {
                    let info = try await js("""
                        const s=getSelection(), r=editor.vditor.wysiwyg.element;
                        return {collapsed:s.isCollapsed, anchor:s.anchorNode?.parentElement?.outerHTML.slice(0,140),
                            focus:s.focusNode?.parentElement?.outerHTML.slice(0,140), scroll:r.scrollTop, seen:window.testSeen || []};
                        """)
                    throw Failure(value + " · " + String(describing:info))
                }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
        }
        let menu = NSMenu()
        menu.addItem(withTitle:"全选", action:#selector(NSResponder.selectAll(_:)), keyEquivalent:"a")
        menu.addItem(withTitle:"复制", action:#selector(NSText.copy(_:)), keyEquivalent:"c")
        func key(_ char: String, _ code: UInt16, _ flags: NSEvent.ModifierFlags = []) throws {
            for type: NSEvent.EventType in [.keyDown, .keyUp] {
                guard let event = NSEvent.keyEvent(with:type, location:.zero, modifierFlags:flags,
                    timestamp:ProcessInfo.processInfo.systemUptime, windowNumber:win.windowNumber, context:nil,
                    characters:char, charactersIgnoringModifiers:char, isARepeat:false, keyCode:code)
                else { throw Failure("Could not create key event") }
                if type == .keyDown && flags == .command {
                    for item in menu.items { item.target = web }
                    guard menu.performKeyEquivalent(with:event) else { throw Failure("Menu rejected Cmd+" + char) }
                } else { win.sendEvent(event) }
            }
        }
        func point(at selector: String, blank: Bool = false) async throws -> [CGFloat] {
            guard let xy = try await js("""
                const n=editor.vditor.wysiwyg.element.querySelector(selector), b=n.getBoundingClientRect();
                return [blank ? b.right-16 : b.left+12,b.top+Math.min(10,b.height/2)];
                """,["selector":selector,"blank":blank]) as? [CGFloat] else { throw Failure("Missing target " + selector) }
            return xy.map { $0 * web.pageZoom }
        }
        func click(at point: [CGFloat]) async throws {
            let view = try await deliveredMouse(.leftMouseDown, in:web, at:point)
            _ = try await deliveredMouse(.leftMouseUp, in:web, at:point, capturedBy:view)
        }

        let realBoard = NSPasteboard.general
        usePrivateCopyPasteboard()
        let board = NSPasteboard.general
        guard board.name != realBoard.name else { throw Failure("Test needs a private pasteboard") }
        defer { board.releaseGlobally() }
        try await wait("window.ink?.ready === true && editor.vditor.wysiwyg.element.lastElementChild?.textContent.includes('LastParagraph')")
        try await wait("editor.vditor.wysiwyg.element.querySelectorAll('img').length === 20 && [...editor.vditor.wysiwyg.element.querySelectorAll('img')].every(i => i.naturalWidth >= 800)")
        let first = ":scope > p:nth-of-type(1)", target = ":scope > p:nth-of-type(2)"
        let selector = "editor.vditor.wysiwyg.element.querySelector(':scope > p:nth-of-type(2)')"
        let caret = "getSelection().isCollapsed && " + selector + ".contains(getSelection().focusNode)"
        let all = "!getSelection().isCollapsed && getSelection().containsNode(editor.vditor.wysiwyg.element.querySelector('h1'), true)"
        try await click(at:try await point(at:first))
        try await wait("getSelection().anchorNode?.parentElement?.closest('p')?.textContent.includes('FirstParagraph') === true")

        // Measure serialization inside the actual system copy event, independently
        // of initial rendering and the serialization from subsequent edits.
        _ = try await js("""
            window.copyCosts = {};
            for (const [object,key] of [[Range.prototype,'cloneContents'],[editor.vditor.lute,'VditorDOM2Md']]) {
              const previous = object[key];
              object[key] = function(...args) {
                if (window.event?.type !== 'copy') return previous.apply(this,args);
                const now=performance.now();
                try { return previous.apply(this,args); } finally {
                  window.copyCosts[key]=(window.copyCosts[key]||0)+performance.now()-now;
                }
              };
            }
            return true;
            """)
        let ink = try await point(at:target)
        let margin = try await point(at:target, blank:true)
        func selectAndCopy() async throws {
            try key("a",0,.command)
            try await wait(all)
            try key("c",8,.command)
        }
        func headingCases() async throws {
            try await checkHeadingCopy(in:web,source:source,selectAndCopy:selectAndCopy) { try key("z",6) }
        }
        if CommandLine.arguments.contains("--heading-only") { try await headingCases(); return }
        let start = ProcessInfo.processInfo.systemUptime
        let before = board.changeCount
        try await selectAndCopy()
        try await click(at:ink)
        try await wait(caret)
        let collapsed = ProcessInfo.processInfo.systemUptime
        try key("z",6)
        try await wait(selector + ".textContent.includes('z')")
        let typed = ProcessInfo.processInfo.systemUptime
        guard board.changeCount != before, let copied = board.string(forType:.string) else { throw Failure("Copy did not reach private pasteboard") }
        let costs = try await js("return window.copyCosts")
        print(String(format:"%@ · %d bytes · select+copy→caret %.0f ms · →typed %.0f ms",template.lastPathComponent,copied.utf8.count,
                     (collapsed-start)*1000,(typed-start)*1000), "synchronous copy", costs ?? "")
        if !baseline && copied != source { throw Failure("Full copy changed Markdown syntax, images, or trailing newline") }

        // Queue a second native character immediately before Select All/Copy.
        // The current editor text must win over any debounced cached value.
        try key("q",12)
        let again = ProcessInfo.processInfo.systemUptime
        try await selectAndCopy()
        try await click(at:margin)
        try await wait(caret)
        let finished = ProcessInfo.processInfo.systemUptime
        guard let current = try await js("return await window.ink.flush()") as? String,
              let latest = board.string(forType:.string),
              let targetText = try await js("return " + selector + ".textContent") as? String,
              targetText.contains("zq"), current.contains(targetText), latest.contains(targetText) else {
            throw Failure("Copy lost the latest edit or typing landed outside the clicked paragraph")
        }
        print(String(format:"%@ · edited select+copy→blank %.0f ms",template.lastPathComponent,(finished-again)*1000))
        if !baseline && current != latest { throw Failure("Copy after editing differs from the current Markdown") }
        // Start inside a long table, copy the document, then click another
        // table while the previous scroll is still moving content under it.
        func revealCell(table: Int, row: Int) async throws -> [CGFloat] {
            guard let point = try await js("""
                const b=editor.vditor.wysiwyg.element, cell=b.querySelectorAll("table")[table].rows[row].cells[1];
                cell.scrollIntoView({block:"center"});
                await new Promise(r=>setTimeout(r,35));
                const box=cell.getBoundingClientRect(), x=box.left+10, y=box.top+box.height/2;
                if (document.elementFromPoint(x,y)?.closest("td,th")!==cell) throw Error("Test cell not visible");
                return [x,y];
                """,["table":table,"row":row]) as? [CGFloat] else { throw Failure("Missing table click point") }
            return point.map { $0 * web.pageZoom }
        }
        try await click(at:try await revealCell(table:2,row:9))
        try await selectAndCopy()
        let fixedPoint = try await revealCell(table:4,row:10)
        try await wait(all)
        // The real pointer can be elsewhere on the test host while AppKit
        // sends its synthetic mouse down/up. Model only a stationary press.
        _ = try await js("""
            window.stationaryEvents=new AbortController();
            for (const type of ["pointermove","mousemove"])
                window.addEventListener(type,e=>e.stopImmediatePropagation(),{capture:true,signal:stationaryEvents.signal});
            return true;
            """)
        let receiverAtRest = try await deliveredMouse(.leftMouseDown,in:web,at:fixedPoint)
        _ = try await js("""
            const b=editor.vditor.wysiwyg.element, t=b.querySelectorAll("table")[4];
            b.scrollTop+=t.rows[10].getBoundingClientRect().height;
            await new Promise(r=>setTimeout(r,35));
            if (document.elementFromPoint(x,y)?.closest("tr")!==t.rows[11]) throw Error("Scroll did not move one row");
            return true;
            """,["x":fixedPoint[0]/web.pageZoom,"y":fixedPoint[1]/web.pageZoom])
        _ = try await deliveredMouse(.leftMouseUp,in:web,at:fixedPoint,capturedBy:receiverAtRest)
        let plainClick = """
            await new Promise(r=>setTimeout(r,35));
            stationaryEvents.abort();
            return {collapsed:getSelection().isCollapsed, cells:tableSelection.cells().length,
                    menuHidden:document.querySelector(".table-axis-menu").hidden};
            """
        let stationary = try await js(plainClick) as? [String:Any]
        guard stationary?["collapsed"] as? Bool == true, stationary?["cells"] as? Int == 0,
              stationary?["menuHidden"] as? Bool == true else {
            throw Failure("A stationary click during scrolling selected cells or left the document highlighted: " + String(describing:stationary))
        }
        // Leave room beside one of the fixture's full-resolution illustrations.
        _ = try await js("editor.vditor.wysiwyg.element.querySelectorAll('img')[8].width=240;return true")
        for blank in [true,false] {
            try await click(at:try await revealCell(table:2,row:9))
            try await selectAndCopy()
            guard let xy = try await js("""
                const b=editor.vditor.wysiwyg.element, img=b.querySelectorAll("img")[8];
                img.scrollIntoView({block:"center"});
                await new Promise(r=>setTimeout(r,35));
                const rect=img.getBoundingClientRect(), y=rect.top+rect.height/2;
                const x=blank ? rect.right+14 : rect.left+rect.width/2, hit=document.elementFromPoint(x,y);
                if(blank ? !img.parentElement.contains(hit) || hit===img : hit!==img) throw Error("Unexpected image hit");
                return [x,y];
                """,["blank":blank]) as? [CGFloat] else { throw Failure("Missing image target") }
            let imagePoint = xy.map { $0 * web.pageZoom }
            try await wait(all)
            if blank {
                try await click(at:imagePoint)
            } else {
                // The first click on an image deliberately stops propagation
                // at window capture. Observe its result before sending mouseup.
                let imageView = try mouse(.leftMouseDown,in:web,at:imagePoint)
                try await wait("getSelection().isCollapsed")
                _ = try await deliveredMouse(.leftMouseUp,in:web,at:imagePoint,capturedBy:imageView)
            }
            try await wait("getSelection().isCollapsed && !document.querySelector('dialog[open]')")
            if !blank {
                try await click(at:imagePoint)
                try await wait("!!document.querySelector('#image-settings[open]')")
                _ = try await js("document.querySelector('#image-settings').close();return true")
            }
        }
        let scopeDoc = "Before body\n\n```c\nint paper = 3;\n```\n\n| Stem | Sun |\n| --- | --- |\n| Fern | Lake |\n| Pine | Hill |\n\nAfter body\n"
        _ = try await js("window.ink.load(s); return true",["s":scopeDoc])
        try await wait("!!editor.vditor.wysiwyg.element.querySelector('.vditor-wysiwyg__preview code')")
        try await click(at:try await point(at:".vditor-wysiwyg__preview code"))
        try await wait("editor.vditor.wysiwyg.element.querySelector('.vditor-wysiwyg__pre code').contains(getSelection().focusNode)")
        for modifiers: NSEvent.ModifierFlags in [.control,.command] {
            try key("a",0,modifiers)
            try await wait("getSelection().toString() === 'int paper = 3;'")
        }
        try key("c",8,.command)
        _ = try await js("return true")
        for _ in 0..<50 where board.string(forType:.string)?.trimmingCharacters(in:.newlines) != "int paper = 3;" {
            try await Task.sleep(nanoseconds:20_000_000)
        }
        guard board.string(forType:.string)?.trimmingCharacters(in:.newlines) == "int paper = 3;" else { throw Failure("Code selection escaped the block") }
        let a = try await point(at:"table tbody tr:first-child td:first-child")
        let b = try await point(at:"table tbody tr:last-child td:last-child")
        let receiver = try await deliveredMouse(.leftMouseDown,in:web,at:a)
        _ = try await deliveredMouse(.leftMouseDragged,in:web,at:b,capturedBy:receiver)
        _ = try await deliveredMouse(.leftMouseUp,in:web,at:b,capturedBy:receiver)
        try await wait("tableSelection.cells().length === 4")
        try key("c",8,.command)
        _ = try await js("return true")
        guard board.string(forType:.string) == "Fern\tLake\nPine\tHill" else { throw Failure("Table selection was not copied as TSV") }
        try await headingCases()
    }
}
