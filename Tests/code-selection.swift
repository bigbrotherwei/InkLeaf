import AppKit
import WebKit

extension Verify {
    @MainActor static func checkCodeSelection(in wc: EditorWindow, document: MarkdownDocument, file: URL) async throws {
        let web = wc.web
        guard let window = wc.window else { throw CheckError(message: "找不到代码选区窗口") }
        window.makeFirstResponder(web)
        let payload = "int n = 7;\n  return n;"
        let prefix = "前文\n\n```cpp\n", suffix = "\n```\n\n后文\n\n```c\nkeep();\n```\n"
        let original = prefix + payload + suffix, empty = prefix + suffix
        let base = """
        const body = editor.vditor.wysiwyg.element, sel = getSelection();
        const block = body.querySelector('[data-type=code-block]');
        const source = block?.querySelector('.vditor-wysiwyg__pre > code');
        """
        @discardableResult
        func run(_ script: String, _ args: [String: Any] = [:]) async throws -> Any? {
            try await web.callAsyncJavaScript(base + "\n" + script, arguments: args, in: nil, contentWorld: .page)
        }
        func expect(_ expression: String, _ reason: String, _ args: [String: Any] = [:]) async throws {
            for _ in 0..<35 {
                if try await run("return " + expression, args) as? Bool == true { return }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            throw CheckError(message: reason + " · " + String(describing: try await run("return window.ink.snapshot()")))
        }
        func key(_ char: String, _ code: UInt16, _ flags: NSEvent.ModifierFlags = []) throws {
            for type: NSEvent.EventType in [.keyDown, .keyUp] {
                guard let receiver = window.firstResponder, let event = NSEvent.keyEvent(with: type, location: .zero,
                    modifierFlags: flags, timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: window.windowNumber, context: nil, characters: char, charactersIgnoringModifiers: char,
                    isARepeat: false, keyCode: code) else { throw CheckError(message: "无法发送代码区键盘输入") }
                if type == .keyDown { receiver.keyDown(with: event) } else { receiver.keyUp(with: event) }
            }
        }
        func menuSelectAll(shortcut: Bool = false) throws {
            let menu = NSMenu()
            let item = menu.addItem(withTitle: "全选", action: #selector(NSResponder.selectAll(_:)), keyEquivalent: "a")
            item.target = window.firstResponder
            if shortcut {
                guard let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command,
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                    context: nil, characters: "a", charactersIgnoringModifiers: "a", isARepeat: false, keyCode: 0),
                      menu.performKeyEquivalent(with: event) else { throw CheckError(message: "全选菜单没有响应 ⌘A") }
            } else { menu.performActionForItem(at: 0) }
        }
        func editFirstBlock() async throws {
            try await run("body.focus(); block.querySelector('.vditor-wysiwyg__preview > code').click(); return true")
            try await expect("source.contains(sel.anchorNode)", "不能从预览进入代码")
        }
        let emptyFence = "window.ink.snapshot() === expected && source.classList.contains('language-cpp')"
        for route in ["Control+A", "Command+A", "菜单快捷键", "编辑菜单"] {
            try await run("window.ink.load(original); return true", ["original":original])
            try await editFirstBlock()
            if route == "编辑菜单" || route == "菜单快捷键" { try menuSelectAll(shortcut: route == "菜单快捷键") }
            else { try key("a", 0, route == "Control+A" ? .control : .command) }
            try await expect("sel.toString() === payload && source.contains(sel.anchorNode) && source.contains(sel.focusNode)",
                             route + " 选区越过了代码或包含了末尾占位换行", ["payload":payload])
            let forward = route == "Command+A"
            try key(forward ? "\u{f728}" : "\u{7f}", forward ? 117 : 51, forward ? .function : [])
            try await expect(emptyFence + " && source.contains(sel.anchorNode) && sel.isCollapsed",
                             route + " 删除后没有保留代码语言、光标或周边正文", ["expected":empty])
            if route == "编辑菜单" {
                // Allow the normal deferred syntax highlighter / undo checkpoint to finish.
                try await Task.sleep(nanoseconds: 320_000_000)
            }
            try await run("window.ink.history('undo'); return true")
            try await expect("window.ink.snapshot() === expected", "一次撤销未恢复代码", ["expected":original])
            try await run("window.ink.history('redo'); return true")
            try await expect(emptyFence, "一次重做未保留空代码块", ["expected":empty])
            try key("\u{7f}", 51)
            try key("x", 7)
            try await expect("window.ink.snapshot() === expected", "空块内再次退格后不能继续输入", ["expected":prefix + "x" + suffix])
        }

        try key("a", 0, .control)
        try key("\u{7f}", 51)
        try await expect(emptyFence, "连续全选、退格失败", ["expected":empty])
        try await document.save(to: file, ofType: "Markdown", for: .saveOperation)
        try await run("window.ink.load('重新打开前的占位'); return true")
        try document.read(from: file, ofType: "Markdown")
        try await expect(emptyFence, "保存重开后围栏、语言、其他代码块或正文变化", ["expected":empty])
        try await editFirstBlock()
        try key("y", 16)
        try await expect("window.ink.snapshot() === expected", "重开空块后无法继续写入", ["expected":prefix + "y" + suffix])

        try await run("window.ink.load(original); return true", ["original":original])
        try await editFirstBlock()
        try await run("sel.setBaseAndExtent(source.firstChild, 4, source.firstChild, 5); return true")
        try key("\u{7f}", 51)
        try await expect("window.ink.snapshot() === expected", "普通局部选区删除受影响", [
            "expected":prefix + payload.replacingOccurrences(of: "int n", with: "int ") + suffix
        ])
        try await run("body.focus(); sel.collapse(body.firstElementChild.firstChild, 1); return true")
        try menuSelectAll()
        try await expect("sel.toString().includes('前文') && sel.toString().includes('keep();')", "正文的菜单全选范围异常")
        try await editFirstBlock()
        try await run("""
        block.querySelector('.code-language-toggle').click();
        const search = document.querySelector('.code-language-picker input');
        search.value = 'rust'; search.focus(); search.setSelectionRange(1,1); return true;
        """)
        let searchSelected = "document.activeElement.value === 'rust' && document.activeElement.selectionStart === 0 && document.activeElement.selectionEnd === 4"
        try menuSelectAll()
        try await expect(searchSelected, "语言输入框的编辑菜单全选范围异常")
        try await run("document.activeElement.setSelectionRange(2, 2); return true")
        try key("a", 0, .command)
        try await expect(searchSelected, "语言输入框的 ⌘A 全选范围异常")
        try key("\u{1b}", 53)
        try await expect("document.activeElement === body && source.contains(sel.anchorNode)", "关闭语言选择后没有回到代码")
        try key("a", 0, .control)
        try key("\u{7f}", 51)
        try await expect(emptyFence, "关闭语言选择后不能继续编辑当前代码块", ["expected":empty])

        try await run("window.ink.load(original); return true", ["original":original])
        try await editFirstBlock()
        try await run("""
        block.querySelector('.code-language-toggle').click();
        Array.from(document.querySelectorAll('#code-languages [role=option]')).find(row => row.textContent === 'C').click();
        return true;
        """)
        let changed = original.replacingOccurrences(of: "```cpp\n", with: "```c\n")
        let changedEmpty = empty.replacingOccurrences(of: "```cpp\n", with: "```c\n")
        try await expect("window.ink.snapshot() === expected", "选中 C 后语言没有更新", ["expected":changed])
        try key("a", 0, .control)
        try key("\u{7f}", 51)
        try await expect("window.ink.snapshot() === expected", "更改语言后不能立即清空代码", ["expected":changedEmpty])
        for (step, expected) in [("undo", changed), ("undo", original), ("redo", changed), ("redo", changedEmpty)] {
            try await run("window.ink.history(step); return true", ["step":step])
            try await expect("window.ink.snapshot() === expected", "每次撤销或重做应恰好改变清空、切换语言中的一项", ["expected":expected])
        }
    }
}
