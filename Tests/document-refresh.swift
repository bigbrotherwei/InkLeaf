import AppKit
import WebKit

@main
enum VerifyDocumentRefresh {
    struct Failure: Error { let reason: String }
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            do {
                try await run()
                print("PASS · 重新加载原文件与显示器窗口归属")
                exit(0)
            } catch { print("FAIL ·", error); exit(1) }
        }
        app.run()
    }

    @MainActor static func run() async throws {
        let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        setenv("INKLEAF_HISTORY_DIR", dir.appendingPathComponent("versions").path, 1)
        let suite = dir.lastPathComponent
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let url = dir.appendingPathComponent("海岸记录.md")
        let article = (0..<140).map { "第 \($0) 段 沙滩观测" }.joined(separator: "\n\n")
        try Data(article.utf8).write(to: url)
        let doc = MarkdownDocument()
        doc.fileURL = url
        try doc.read(from: url, ofType: "Markdown")
        var docs = [MarkdownDocument]()
        defer { for d in docs.reversed() { d.close() } }
        func open(_ document: MarkdownDocument, on screen: NSScreen) -> EditorWindow {
            docs.append(document)
            let editor = EditorWindow(document: document, resources: root, readingDefaults: defaults,
                                      joinOpenDocuments: true, initialScreen: screen)
            document.addWindowController(editor)
            editor.window?.setFrameAutosaveName("")
            // Separate Finder requests must work without a shared batch.
            DocumentOpenBatch(on: screen).display(document)
            return editor
        }
        let screens = NSScreen.screens
        let first = open(MarkdownDocument(), on: screens[0])
        let host = first.window!
        let frame = host.frame
        try await Task.sleep(nanoseconds: 180_000_000)
        let originalSpaceVisible = host.isOnActiveSpace
        let second = screens.last!
        // A hidden host drops out of orderedWindows, just like an editor in
        // a different Space. Its selected tab still owns the workspace.
        host.orderOut(nil)
        let pageDoc = MarkdownDocument()
        let page = open(pageDoc, on: second)
        guard page.window === host, page.tabGroup === first.tabGroup else {
            throw Failure(reason: "多次打开未复用已有窗口")
        }
        if screens.count > 1 {
            guard !host.isVisible, host.frame == frame else {
                throw Failure(reason: "跨屏打开不应唤起另一屏的隐藏窗口")
            }
            DocumentOpenBatch(on: screens[0]).display(pageDoc)
        }
        guard host.isVisible, page.tabGroup.members.count == 2 else {
            throw Failure(reason: "同屏重开没有显示原窗口或重复创建标签")
        }
        print("PASS · 隐藏窗口复用、跨屏后台打开与同屏重开")
        let sheet = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 220, height: 90),
                             styleMask: [.titled], backing: .buffered, defer: false)
        host.beginSheet(sheet, completionHandler: nil)
        let deferredDoc = MarkdownDocument()
        let deferred = open(deferredDoc, on: screens[0])
        guard host.attachedSheet === sheet, page.tabGroup.selected === page, deferred.tabGroup === page.tabGroup,
              deferred.window?.isVisible == false else { throw Failure(reason: "弹窗期间另开了文档窗口") }
        host.endSheet(sheet)
        for _ in 0..<100 where host.attachedSheet != nil || deferred.window !== host {
            try await Task.sleep(nanoseconds: 30_000_000)
        }
        guard deferred.window === host else { throw Failure(reason: "弹窗结束后没有显示新文档") }
        DocumentOpenBatch(on: screens[0]).display(pageDoc)
        guard page.window === host && page.tabGroup.members.count == 3 else {
            throw Failure(reason: "重开已有的后台标签没有复用窗口")
        }
        print("PASS · 弹窗期间打开文档和重新选择已有标签")
        deferredDoc.close()
        docs.removeLast()
        // A deliberately detached document remains an independent target.
        if screens.count > 1 {
            page.detachTab(nil)
            let area = second.visibleFrame
            page.window!.setFrame(NSRect(x:area.midX - 380, y:area.midY - 260, width:760, height:520), display:true)
        }
        let destination = page.window!
        host.makeKeyAndOrderFront(nil)
        let editor = open(doc, on: second)
        guard editor.window === destination, destination.screen == second,
              page.tabGroup === editor.tabGroup, editor.tabGroup.selected === editor else {
            throw Failure(reason: "再次打开没有加入同屏窗口")
        }
        if screens.count > 1 {
            guard host !== destination, host.frame == frame, host.isVisible,
                  first.tabGroup.selected === first, host.screen == screens[0] else {
                throw Failure(reason: "打开文件影响了另一显示器的窗口")
            }
        }
        let web = editor.web
        func wait(_ message: String, _ matches: () async throws -> Bool) async throws {
            for _ in 0..<140 {
                if try await matches() { return }
                try await Task.sleep(nanoseconds: 35_000_000)
            }
            throw Failure(reason: message)
        }
        try await wait("文档没有就绪") {
            (try? await web.evaluateJavaScript("window.ink?.ready && window.ink.snapshot().length > 500")) as? Bool == true
        }
        if screens.count > 1 {
            guard host.frame == frame, host.screen == screens[0], destination.screen == second,
                  first.tabGroup.selected === first, !originalSpaceVisible || host.isOnActiveSpace else {
                throw Failure(reason: "打开完成后另一显示器的窗口或空间发生了变化")
            }
            print("PASS · 不同屏幕独立、同一屏幕合并，原屏可见 \(originalSpaceVisible)")
        }
        func js(_ code: String) async throws -> Any? {
            try await web.callAsyncJavaScript("const body = editor.vditor.wysiwyg.element;" + code,
                                             arguments: [:], in: nil, contentWorld: .page)
        }
        guard let refresh = (destination as? DocumentHostWindow)?.tabBar.subviews.compactMap({ $0 as? NSButton }).first(where: {
            $0.identifier?.rawValue == "reloadDocument"
        }), !refresh.isHidden, refresh.isEnabled else { throw Failure(reason:"缺少刷新按钮") }
        func reload() { refresh.performClick(nil) }
        func press(_ key: String, code: UInt16) throws {
            destination.makeFirstResponder(web)
            for type in [NSEvent.EventType.keyDown, .keyUp] {
                guard let event = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: .control,
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: destination.windowNumber,
                    context: nil, characters: key, charactersIgnoringModifiers: key, isARepeat: false, keyCode: code)
                    else { throw Failure(reason: "无法发送快捷键") }
                if type == .keyDown { destination.firstResponder?.keyDown(with: event) }
                else { destination.firstResponder?.keyUp(with: event) }
            }
        }
        _ = try await js("""
            if (!get("editor").classList.contains("with-outline")) editor.vditor.toolbar.elements.outline.firstElementChild.click();
            body.scrollTop = 1200;
            window.outlineBeforeNotice = get("document-outline").getBoundingClientRect().toJSON();
            return true
            """)
        let newer = "潮位变化\n\n" + article
        let data = Data([0xff, 0xfe]) + newer.replacingOccurrences(of: "\n", with: "\r\n").data(using: .utf16LittleEndian)!
        try data.write(to: url, options: .atomic)
        _ = try await js("post('checkFile')")
        try await wait("外部修改提示未出现") {
            try await js("return !get('external-file').hidden") as? Bool == true
        }
        guard try await js("""
            const panel = get("document-outline").getBoundingClientRect();
            const notice = get("external-file").getBoundingClientRect();
            const content = body.parentElement.getBoundingClientRect();
            const handle = get("outline-divider").getBoundingClientRect();
            return panel.width > 0 && panel.top === outlineBeforeNotice.top && panel.bottom === outlineBeforeNotice.bottom &&
                handle.top === panel.top && notice.left >= panel.right && notice.bottom <= content.top &&
                body.scrollTop === 1200;
            """) as? Bool == true else { throw Failure(reason:"重新加载提示挤动了大纲或遮挡正文") }
        _ = try await js("get('external-file').querySelector('button').click()")
        guard doc.text == article else { throw Failure(reason:"提示时改写了文档") }
        try press("r", code: 15)
        try await wait("外部修改未加载") { doc.text == newer && !editor.reloading }
        guard try await js("return body.scrollTop > 1200 && window.ink.snapshot().startsWith('潮位变化')") as? Bool == true,
              try doc.data(ofType: "Markdown") == data, !doc.isDocumentEdited else {
            throw Failure(reason: "原文件编码、阅读位置或保存状态丢失")
        }
        _ = try await js("""
        body.focus(); getSelection().collapse(body.querySelector('p').firstChild, 0);
        document.execCommand('insertText', false, '草稿'); return true;
        """)
        try await wait("草稿没有同步") { doc.isDocumentEdited }
        let draft = doc.text
        guard try await js("return !window.ink.reloadFromDisk('过期版本', '旧内容')") as? Bool == true else {
            throw Failure(reason: "加载时覆盖了新输入的内容")
        }
        try Data("新的观测结果".utf8).write(to: url)
        for discard in [false, true] {
            reload()
            try await wait("没有未保存提示 · \(discard)") { destination.attachedSheet != nil }
            destination.endSheet(destination.attachedSheet!, returnCode: discard ? .alertSecondButtonReturn : .alertFirstButtonReturn)
            try await wait("未关闭提示") { destination.attachedSheet == nil && !editor.reloading }
            if !discard {
                guard doc.text == draft, doc.isDocumentEdited else { throw Failure(reason: "取消后草稿丢失") }
            }
        }
        try await wait("未放弃草稿") { doc.text == "新的观测结果" && !doc.isDocumentEdited }
        guard try await js("window.ink.history('undo'); return window.ink.snapshot() === '新的观测结果'") as? Bool == true else {
            throw Failure(reason: "撤销还原了刷新前的旧内容")
        }
        for bytes in [Data([0, 99]), nil] {
            if let bytes { try bytes.write(to: url) }
            else { try FileManager.default.removeItem(at: url) }
            reload()
            try await wait("读取失败时没有提示") { destination.attachedSheet != nil }
            destination.endSheet(destination.attachedSheet!, returnCode: .alertFirstButtonReturn)
            try await wait("读取失败后未恢复") { !editor.reloading && destination.attachedSheet == nil }
            guard doc.text == "新的观测结果",
                  try await js("return window.ink.snapshot() === '新的观测结果'") as? Bool == true else {
                throw Failure(reason: "读取失败导致原文丢失")
            }
        }
        try Data().write(to: url)
        reload()
        try await wait("外部清空后没有重新加载空文档") { doc.text.isEmpty && !editor.reloading }
        guard try await js("return !window.ink.snapshot() && !body.textContent.trim()") as? Bool == true else {
            throw Failure(reason: "空文档仍显示旧内容")
        }
        doc.fileType = "Markdown"
        _ = try await js("body.focus(); document.execCommand('insertText', false, '新记录'); return true")
        try await wait("刷新后无法编辑") { doc.isDocumentEdited }
        try press("s", code: 1)
        try await wait("刷新后无法正常保存") {
            try !doc.isDocumentEdited && String(contentsOf: url, encoding: .utf8).contains("新记录")
        }
        guard try await js("return document.querySelector('#saved-notice').textContent === '已保存'") as? Bool == true else {
            throw Failure(reason: "保存提示没有恢复")
        }
        _ = try await js("get('open-history').click()")
        try await wait("未列出历史") {
            try await js("return get('local-history').querySelectorAll('nav button').length > 2") as? Bool == true
        }
        _ = try await js("get('local-history').querySelectorAll('nav button')[1].click()")
        try await wait("无法预览之前的空白版本") {
            try await js("return !get('local-history').querySelector('.ws-confirm').disabled") as? Bool == true
        }
        _ = try await js("get('local-history').querySelector('.ws-confirm').click()")
        try await wait("恢复没有标记为未保存") { doc.text.isEmpty && doc.isDocumentEdited }
        let store = LocalVersions(url)
        guard try String(contentsOf:url,encoding:.utf8).contains("新记录"),
              store.read(store.ids[0])?.contains("新记录") == true, store.read("../outside") == nil
        else { throw Failure(reason:"恢复意外覆盖或未备份当前版本") }
        for n in 0..<32 { try store.record("测试记录 \(n)", "save") }
        guard store.ids.count == 30 else { throw Failure(reason:"未限制历史数量") }
        let neighbor = LocalVersions(dir.appendingPathComponent("邻近文档.md"))
        try neighbor.record("另一份", "save")
        let untouched = try Data(contentsOf:url)
        let before = try await js("return window.ink.snapshot()") as? String
        let unrelated = dir.appendingPathComponent("versions/说明.md")
        try Data("保留".utf8).write(to:unrelated)
        let usage = try store.storage()
        guard usage["current"] == 30, usage["all"] == 31, usage["allBytes"]! > usage["currentBytes"]! else {
            throw Failure(reason:"本地历史统计不符 \(usage)")
        }
        _ = try await js("get('open-history').click()")
        try await wait("打开历史") { try await js("return get('local-history').open") as? Bool == true }
        _ = try await js("get('manage-history').click()")
        try await wait("历史管理未显示占用") {
            try await js("""
                const storage = get('history-storage');
                return storage.open && storage.querySelector('[data-scope=current]:enabled')?.parentNode.textContent.includes('30 份')
                """) as? Bool == true
        }
        _ = try await js("get('history-storage').querySelector('[data-scope=current]').click()")
        guard store.ids.count == 30, try await js("return get('history-storage').textContent.includes('无法恢复')") as? Bool == true
        else { throw Failure(reason:"未等待确认就清理") }
        _ = try await js("get('history-storage').querySelector('.ws-foot button').click()")
        guard store.ids.count == 30 else { throw Failure(reason:"取消清理移除了历史") }
        func clear(_ scope: String, remaining: Int) async throws {
            _ = try await js("get('history-storage').querySelector('[data-scope=\(scope)]').click()")
            guard let point = try await js("""
                const r = get("history-storage").querySelector(".ws-foot button:last-child").getBoundingClientRect();
                return [r.left+r.width/2,r.top+r.height/2]
                """) as? [Double], let host=editor.window else { throw Failure(reason:"找不到确认按钮") }
            let target=web.convert(NSPoint(x:point[0],y:web.isFlipped ? point[1] : web.bounds.height-point[1]),to:nil)
            for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
                if let e=NSEvent.mouseEvent(with:type,location:target,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,
                        windowNumber:host.windowNumber,context:nil,eventNumber:1,clickCount:1,pressure:1) {
                    // Deliver native input directly when the test window is in
                    // the background. Ordering it front could switch Spaces.
                    if host.isKeyWindow { host.sendEvent(e) }
                    else if type == .leftMouseDown { web.mouseDown(with:e) }
                    else { web.mouseUp(with:e) }
                    // WebKit forwards a synthetic press asynchronously. Sending
                    // both events in the same turn can deliver mouseup first.
                    if type == .leftMouseDown { try await Task.sleep(nanoseconds: 50_000_000) }
                }
            }
            try await wait("未清理 \(scope)") {
                let result = try store.storage()
                return result["all"] == remaining
            }
            try await wait("未更新历史占用") {
                try await js("return get('history-storage').querySelector('[data-scope=all]').parentNode.textContent.includes('\(remaining) 份')") as? Bool == true
            }
        }
        try await clear("current",remaining:1)
        guard store.ids.isEmpty, neighbor.ids.count == 1 else { throw Failure(reason:"误清其他文档") }
        try await clear("all",remaining:0)
        guard neighbor.ids.isEmpty, try Data(contentsOf:url)==untouched, try String(contentsOf:unrelated,encoding:.utf8)=="保留",
              try await js("return window.ink.snapshot()") as? String == before else {throw Failure(reason:"清理影响了原文、草稿或无关文件")}
        _ = try await js("get('history-storage').close();get('local-history').close()")
        print("PASS · 历史占用、确认和取消、仅清当前与清全部、保留原件和编辑内容")
        doc.updateChangeCount(.changeCleared)
        let tabs = editor.tabGroup
        guard tabs.members.contains(page) else { throw Failure(reason:"没有同窗口文档") }
        tabs.join(editor,to:page)
        guard let group = editor.workspaceGroup, page.workspaceGroup === group else { throw Failure(reason:"分组失败") }
        editor.editGroup(nil)
        try await wait("分组设置未打开") { try await js("return get('tab-groups').open") as? Bool == true }
        _ = try await js("""
            const d=get('tab-groups'); d.querySelector('input').value='航行笔记';
            d.querySelectorAll('.ws-colors button')[1].click(); d.querySelector('.ws-confirm').click()
            """)
        try await wait("修改分组失败") { editor.workspaceGroup?.name == "航行笔记" && page.workspaceGroup?.color == 1 }
        tabs.assign(id:group.id,name:"",color:0,keys:[])
        guard page.workspaceGroup == nil && editor.workspaceGroup == nil else { throw Failure(reason:"取消分组失败") }
        print("PASS · 外部变化提示、本地历史恢复与分组编辑")
    }
}
