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
        win.setContentSize(NSSize(width: 940, height: 650))
        webEditor.showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
        win.makeKeyAndOrderFront(nil)
        let web = webEditor.web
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
    }
}
