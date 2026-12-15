import AppKit
import WebKit

private struct CheckError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

private final class FullScreenTransition: NSObject {
    var finished = false
    @objc func finish(_ notification: Notification) { finished = true }
}

@main
enum VerifyClose {
    @MainActor static func main() {
        let app = InkLeafApplication.shared
        app.setActivationPolicy(.regular)
        app.activate(ignoringOtherApps: true)
        Task { @MainActor in
            do {
                let project = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
                let resources = project.appendingPathComponent("轻页.app/Contents/Resources")
                let scratch = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
                defer { try? FileManager.default.removeItem(at: scratch) }
                try checkFileDropTypes(in: scratch)
                try await checkDocumentClose(resources: resources, scratch: scratch)
            } catch {
                print("FAIL · \(error.localizedDescription)")
                exit(1)
            }
            exit(0)
        }
        // Closing real AppKit windows and responding to sheets requires its native event loop.
        app.run()
        print("FAIL · 关闭测试提前退出")
        exit(1)
    }

    @MainActor static func checkFileDropTypes(in scratch: URL) throws {
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        let urls = ["甲 #1.MD", "乙.markdown", "丙.mdwn"].map { scratch.appendingPathComponent($0) }
        board.writeObjects(urls as [NSURL])
        guard MarkdownDocument.draggedFiles(from: board) == urls else { throw CheckError(message: "多个 Markdown 文件的拖入顺序或路径有误") }
        for other in [scratch.appendingPathComponent("照片.png"), scratch.appendingPathComponent("目录.md", isDirectory: true)] {
            board.clearContents()
            board.writeObjects([urls[0] as NSURL, other as NSURL])
            guard MarkdownDocument.draggedFiles(from: board) == nil else { throw CheckError(message: "不应接管图像或目录的拖放") }
        }
        board.clearContents()
        board.setString("正文中的文字", forType: .string)
        guard MarkdownDocument.draggedFiles(from: board) == nil else { throw CheckError(message: "接管了普通文字拖放") }
    }

    @MainActor static func checkDocumentClose(resources: URL, scratch: URL) async throws {
        func wait(_ message: String, until condition: () -> Bool) async throws {
            for _ in 0..<160 {
                if condition() { return }
                try await Task.sleep(nanoseconds: 30_000_000)
            }
            throw CheckError(message: message)
        }
        func present(_ doc: MarkdownDocument, join: Bool = true) throws -> EditorWindow {
            let editor = EditorWindow(document: doc, resources: resources, joinOpenDocuments: join)
            doc.addWindowController(editor)
            NSDocumentController.shared.addDocument(doc)
            guard let window = editor.window else { throw CheckError(message: "未创建关闭测试窗口") }
            window.setFrameAutosaveName("")
            editor.showWindow(nil)
            return editor
        }
        func open(_ name: String, join: Bool = true, content: String? = nil) throws -> (MarkdownDocument, EditorWindow, URL) {
            let url = scratch.appendingPathComponent(name + ".md")
            try Data((content ?? name).utf8).write(to: url)
            let doc = MarkdownDocument()
            doc.fileURL = url
            doc.fileType = "Markdown"
            try doc.read(from: url, ofType: "Markdown")
            return (doc, try present(doc, join: join), url)
        }
        func views(_ root: NSView, _ id: String) -> [NSView] {
            if root.identifier?.rawValue == id { return [root] }
            return root.subviews.flatMap { views($0, id) }
        }
        func bar(_ editor: EditorWindow) throws -> NSView {
            guard let window = editor.window, let root = window.contentView else { throw CheckError(message: "当前文档未显示") }
            root.layoutSubtreeIfNeeded()
            window.displayIfNeeded()
            let bars = views(root, "documentTabBar")
            guard bars.count == 1, let bar = bars.first, !bar.visibleRect.isEmpty, window.toolbar == nil,
                  window.tabbingMode == .disallowed, window.tabGroup?.isTabBarVisible != true else {
                throw CheckError(message: "文档窗口应只显示一条标签栏")
            }
            return bar
        }
        func frame(_ view: NSView) -> NSRect { view.convert(view.bounds, to: nil) }
        func button(in tab: NSView, id: String) throws -> NSButton {
            guard let button = views(tab, id).first as? NSButton else { throw CheckError(message: "缺少控件 " + id) }
            return button
        }
        func tabControl(_ editor: EditorWindow, name: String, id: String) throws -> NSButton {
            for tab in views(try bar(editor), "documentTab") {
                let select = try button(in: tab, id: "tabSelect")
                if select.title == name { return try button(in: tab, id: id) }
            }
            throw CheckError(message: "标签栏中未找到 " + name)
        }
        func click(_ button: NSButton) throws {
            guard button.isEnabled, !button.isHiddenOrHasHiddenAncestor, let window = button.window,
                  !button.visibleRect.isEmpty else { throw CheckError(message: "目标按钮不可点击：" + button.title) }
            let rect = button.convert(button.visibleRect.intersection(button.bounds), to: nil)
            // The title may be drawn by a button covering the entire tab, with a separate close hit area.
            let point = NSPoint(x: rect.midX, y: rect.midY)
            guard window.contentView?.superview?.hitTest(point) === button else {
                throw CheckError(message: "鼠标中心未命中真实窗口中的按钮：" + button.title)
            }
            for type in [NSEvent.EventType.leftMouseUp, .leftMouseDown] {
                guard let event = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                    eventNumber: 0, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0) else {
                    throw CheckError(message: "无法生成标签按钮鼠标事件")
                }
                if type == .leftMouseUp { NSApp.postEvent(event, atStart: true) }
                else { window.sendEvent(event) }
            }
        }
        func shown(_ editor: EditorWindow) -> Bool {
            editor.tabGroup.selected === editor && editor.window?.isVisible == true &&
                editor.web.window === editor.window && !editor.web.isHiddenOrHasHiddenAncestor
        }
        func checkStrip(_ editor: EditorWindow, expected: [String], narrow: Bool = false) throws {
            let strip = try bar(editor), rect = frame(strip)
            let tabs = views(strip, "documentTab")
            let labels = try tabs.map { try button(in: $0, id: "tabSelect").title }
            guard labels == expected, abs(rect.height - 68) <= 2, abs(rect.minY - frame(editor.web).maxY) <= 2 else {
                throw CheckError(message: "标签数量、顺序或编辑器边界有误：\(labels), 栏 \(rect), 正文 \(frame(editor.web))")
            }
            let plus = try button(in: strip, id: "newTab"), search = try button(in: strip, id: "find")
            let open = try button(in: strip, id: "openDocument")
            guard !open.visibleRect.isEmpty, frame(plus).maxX <= frame(open).minX + 1,
                  frame(open).maxX <= frame(search).minX + 1, abs(frame(open).midY - frame(search).midY) <= 1,
                  !plus.visibleRect.isEmpty, !search.visibleRect.isEmpty,
                  abs(frame(plus).midY - frame(search).midY) <= 3 else { throw CheckError(message: "新建与查找按钮被遮挡或高度不齐") }
            let toggle = try button(in: strip, id: "outlineToggle")
            guard let brand = views(strip, "brandIcon").first as? NSImageView, brand.image?.isValid == true,
                  let label = views(strip, "brandName").first as? NSTextField, label.stringValue == "轻页",
                  !brand.isHiddenOrHasHiddenAncestor, !label.isHiddenOrHasHiddenAncestor,
                  [brand, label, toggle, plus, search].allSatisfy({ abs(frame($0).midY - (rect.maxY - 46)) <= 1 }) else {
                throw CheckError(message: "轻页图标、字标、大纲开关与文档标签应在窗口顶部下方 46 点齐平")
            }
            for kind in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
                guard let light = editor.window?.standardWindowButton(kind) else { throw CheckError(message: "缺少系统窗口按钮") }
                guard rect.maxY - frame(light).minY <= DocumentTabBar.trafficHeight + 2,
                      frame(light).maxY <= rect.maxY, frame(light).minY > frame(brand).maxY else {
                    throw CheckError(message: "系统按钮应独占最上方 24 点，位置为 \(frame(light))")
                }
            }
            for (i, tab) in tabs.enumerated() {
                let select = try button(in: tab, id: "tabSelect"), close = try button(in: tab, id: "tabClose")
                guard let icon = views(tab, "tabIcon").first, !frame(icon).isEmpty, frame(icon).midX < frame(close).midX,
                      abs(frame(icon).midY - frame(close).midY) <= 2, abs(frame(select).midY - frame(close).midY) <= 2,
                      abs(frame(close).midY - frame(plus).midY) <= 2,
                      frame(tab).width <= 320, frame(tab).height <= rect.height + 1 else {
                    throw CheckError(message: "文档图标、文件名和关闭按钮未对齐：" + select.title)
                }
                if i > 0 {
                    guard abs(frame(tabs[i-1]).midY - frame(tab).midY) <= 1,
                          frame(tabs[i-1]).maxX <= frame(tab).minX + 1 else { throw CheckError(message: "标签发生重叠或换行") }
                }
                if !narrow, (tab.visibleRect.width < frame(tab).width - 2 || close.visibleRect.isEmpty) {
                    throw CheckError(message: "正常宽度下的文档标签或关闭按钮被裁切：" + select.title)
                }
            }
        }
        func edit(_ editor: EditorWindow) async throws {
            for _ in 0..<120 {
                if (try? await editor.web.evaluateJavaScript("!!window.ink?.ready && !!editor.vditor.wysiwyg.element.querySelector('p')?.firstChild")) as? Bool == true {
                    break
                }
                try await Task.sleep(nanoseconds: 40_000_000)
            }
            let changed = try await editor.web.evaluateJavaScript("""
            (() => {
              const body = editor.vditor.wysiwyg.element, text = body.querySelector('p').firstChild;
              body.focus();
              getSelection().collapse(text, text.length);
              return document.execCommand('insertText', false, '已修改');
            })()
            """)
            guard changed as? Bool == true else { throw CheckError(message: "未能编辑关闭测试文档") }
        }
        func sheetButtons(_ view: NSView) -> [NSButton] {
            (view as? NSButton).map { [$0] } ?? view.subviews.flatMap(sheetButtons)
        }
        func answer(_ window: NSWindow, _ key: String, _ fallbackTitles: [String]) async throws {
            try await wait("带修改的文档关闭时没有出现确认框") { window.attachedSheet != nil }
            guard let sheet = window.attachedSheet, let view = sheet.contentView else {
                throw CheckError(message: "关闭确认框没有内容")
            }
            try await wait("关闭确认框未显示在选中的文档上") {
                sheet.isVisible && window.isVisible && (window.tabGroup == nil || window.tabGroup?.selectedWindow === window)
            }
            let buttons = sheetButtons(view)
            let button = buttons.first { !$0.title.isEmpty && $0.keyEquivalent == key } ??
                buttons.first { fallbackTitles.contains($0.title) }
            guard let button else {
                throw CheckError(message: "未找到关闭确认按钮，可用按钮为 " + buttons.map(\.title).joined(separator: "、"))
            }
            button.performClick(nil)
            try await wait("关闭确认框未消失") { window.attachedSheet == nil }
        }
        func isOpen(_ doc: MarkdownDocument) -> Bool {
            NSDocumentController.shared.documents.contains { $0 === doc }
        }

        let firstName = "花圃观察日记", tabName = "松果图鉴", thirdName = "森林观察手册与彩铅图录（修订稿）"
        let (first, firstEditor, firstFile) = try open(firstName)
        let (second, secondEditor, secondFile) = try open("独立窗口", join: false)
        defer { if isOpen(first) { first.close() }; if isOpen(second) { second.close() } }
        try checkStrip(firstEditor, expected: [firstName + ".md"])
        try click(tabControl(secondEditor, name: "独立窗口.md", id: "tabClose"))
        try await wait("独立窗口未关闭") { !isOpen(second) }
        guard isOpen(first), firstEditor.window?.isVisible == true, try String(contentsOf: secondFile, encoding: .utf8) == "独立窗口" else {
            throw CheckError(message: "关闭独立窗口影响了其他文档")
        }

        firstEditor.window?.makeKeyAndOrderFront(nil)
        try await wait("独立窗口关闭后原窗口未回到当前桌面") {
            firstEditor.window?.isOnActiveSpace == true || firstEditor.window?.isKeyWindow == true
        }
        let tabMarkdown = ([tabName] + (1...75).map { "说明段落 " + String($0) }).joined(separator:"\n\n")
        let (tabDoc, tabEditor, tabFile) = try open(tabName, content:tabMarkdown)
        defer { if isOpen(tabDoc) { tabDoc.close() } }
        try checkStrip(tabEditor, expected: [firstName, tabName].map { $0 + ".md" })
        try await edit(tabEditor)
        let savedScroll = try await tabEditor.web.evaluateJavaScript("""
        (() => {
          const body = editor.vditor.wysiwyg.element;
          checkpointPendingEdits(editor);
          body.scrollTop = 320;
          return body.scrollTop;
        })()
        """)
        guard savedScroll as? Int == 320 else { throw CheckError(message: "未设置测试页阅读位置") }
        let (thirdDoc, thirdEditor, _) = try open(thirdName)
        defer { if isOpen(thirdDoc) { thirdDoc.close() } }
        let names = [firstName, tabName, thirdName].map { $0 + ".md" }
        guard let host = thirdEditor.window else { throw CheckError(message: "没有多文档宿主窗口") }
        host.setContentSize(.init(width: 1100, height: 720))
        try await Task.sleep(nanoseconds: 140_000_000)
        try checkStrip(thirdEditor, expected: names)
        host.setContentSize(.init(width: 580, height: 620))
        try await Task.sleep(nanoseconds: 140_000_000)
        try checkStrip(thirdEditor, expected: names, narrow: true)
        host.setContentSize(.init(width: 1100, height: 720))
        try await Task.sleep(nanoseconds: 140_000_000)
        let (detached, detachedEditor, _) = try open("拖出测试页", content: tabMarkdown)
        defer { if isOpen(detached) { detached.close() } }
        try click(tabControl(detachedEditor, name: thirdName + ".md", id: "tabSelect"))
        let dragTab = try tabControl(thirdEditor, name: detachedEditor.documentName, id: "tabSelect")
        let rect = frame(dragTab), start = NSPoint(x: rect.midX, y: rect.midY)
        let end = NSPoint(x: start.x, y: start.y - 40)
        func mouseEvent(_ type: NSEvent.EventType, _ location: NSPoint, in window: NSWindow) throws -> NSEvent {
            guard let event = NSEvent.mouseEvent(with: type, location: location, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                context: nil, eventNumber: 1, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1) else {
                throw CheckError(message: "未能生成拖出标签的鼠标事件")
            }
            return event
        }
        let source = frame(try tabControl(thirdEditor, name: thirdName + ".md", id: "tabSelect"))
        let peer = frame(try tabControl(thirdEditor, name: tabName + ".md", id: "tabSelect"))
        let landing = NSPoint(x:peer.midX, y:peer.midY)
        NSApp.postEvent(try mouseEvent(.leftMouseUp, landing, in:host), atStart:true)
        NSApp.postEvent(try mouseEvent(.leftMouseDragged, landing, in:host), atStart:true)
        host.sendEvent(try mouseEvent(.leftMouseDown, NSPoint(x:source.midX,y:source.midY), in:host))
        try await wait("拖动到同窗口文档没有创建分组") {
            thirdEditor.workspaceGroup != nil && thirdEditor.workspaceGroup === tabEditor.workspaceGroup
        }
        let chip = try button(in:bar(thirdEditor), id:"workspaceGroup")
        try click(chip)
        try await wait("没有收起分组") { thirdEditor.workspaceGroup?.folded == true }
        guard thirdEditor.tabGroup.members.count == 4 else { throw CheckError(message:"折叠分组时丢失了文档") }
        try click(chip)
        try await wait("没有展开分组") { thirdEditor.workspaceGroup?.folded == false }
        thirdEditor.tabGroup.assign(id:thirdEditor.workspaceGroup!.id,name:"",color:0,keys:[])
        try checkStrip(thirdEditor, expected:names + [detachedEditor.documentName])
        print("PASS · 同窗口拖动分组、收起、展开与取消分组")
        // Post the full sequence through AppKit: mousedown selects an initially
        // inactive tab, dragging it out must then move that same document.
        NSApp.activate(ignoringOtherApps: true)
        host.makeKeyAndOrderFront(nil)
        try await wait("拖动测试的源窗口被其他窗口遮挡") {
            NSWindow.windowNumber(at: host.convertPoint(toScreen: end), belowWindowWithWindowNumber: 0) == host.windowNumber
        }
        NSApp.postEvent(try mouseEvent(.leftMouseUp, end, in: host), atStart: true)
        NSApp.postEvent(try mouseEvent(.leftMouseDragged, end, in: host), atStart: true)
        host.sendEvent(try mouseEvent(.leftMouseDown, start, in: host))
        try await wait("拖出后台标签后未建立独立文档窗口") {
            detachedEditor.tabGroup.members.count == 1 && detachedEditor.window !== host && shown(detachedEditor)
        }
        try checkStrip(detachedEditor, expected: [detachedEditor.documentName])
        guard let previous = firstEditor.tabGroup.selected, shown(previous), previous.window === host,
              previous.tabGroup.members.count == 3,
              [previous,detachedEditor].allSatisfy({ $0.web.layer?.zPosition == 1 && !$0.web.isAccessibilityHidden() }) else {
            throw CheckError(message: "拖出标签影响了原窗口里的其他文档")
        }
        guard let floating = detachedEditor.window else { throw CheckError(message: "分离页缺少窗口") }
        let page = detachedEditor.web
        try await edit(detachedEditor)
        _ = try await page.evaluateJavaScript("checkpointPendingEdits(editor); editor.vditor.wysiwyg.element.scrollTop = 220")
        let state = "JSON.stringify([editor.vditor.wysiwyg.element.scrollTop,editor.vditor.wysiwyg.element.textContent,editor.vditor.undo.wysiwyg.undoStack.length])"
        let beforeMerge = try await page.evaluateJavaScript(state) as? String
        // Leave the destination's tab strip exposed even on a single small screen.
        floating.setFrameTopLeftPoint(.init(x: host.frame.minX, y: host.frame.maxY - 150))
        let from = frame(try tabControl(detachedEditor, name: detachedEditor.documentName, id: "tabSelect"))
        let to = frame(try tabControl(previous, name: previous.documentName, id: "tabSelect"))
        let finish = floating.convertPoint(fromScreen: host.convertPoint(toScreen: .init(x: to.midX, y: to.midY)))
        try await wait("两个测试窗口的标签栏未同时露出") {
            NSWindow.windowNumber(at: floating.convertPoint(toScreen: finish), belowWindowWithWindowNumber: 0) == host.windowNumber &&
              NSWindow.windowNumber(at: floating.convertPoint(toScreen: .init(x: from.midX, y: from.midY)), belowWindowWithWindowNumber: 0) == floating.windowNumber
        }
        NSApp.postEvent(try mouseEvent(.leftMouseUp, finish, in: floating), atStart: true)
        NSApp.postEvent(try mouseEvent(.leftMouseDragged, finish, in: floating), atStart: true)
        floating.sendEvent(try mouseEvent(.leftMouseDown, .init(x: from.midX, y: from.midY), in: floating))
        try await wait("独立文档拖回标签栏后未合并") { shown(detachedEditor) && detachedEditor.window === host && !floating.isVisible }
        try checkStrip(detachedEditor, expected: names + [detachedEditor.documentName])
        let afterMerge = try await page.evaluateJavaScript(state) as? String
        guard detachedEditor.web === page, detached.isDocumentEdited, beforeMerge == afterMerge,
              isOpen(detached), beforeMerge?.contains("已修改") == true else {
            throw CheckError(message: "合并后丢失未保存修改、滚动位置或撤销记录")
        }
        try click(tabControl(detachedEditor, name: detachedEditor.documentName, id: "tabClose"))
        try await answer(host, "\u{8}", ["不存储", "不保存", "Don't Save", "Don’t Save", "Delete"])
        try await wait("合并后的标签未关闭") { !isOpen(detached) }
        print("PASS · 拖出文档再拖回另一窗口，保留正文、撤销、未保存标记和阅读位置")
        host.makeKeyAndOrderFront(nil)
        try click(tabControl(previous, name: thirdName + ".md", id: "tabSelect"))
        let header = try bar(thirdEditor)
        func typeKey(_ characters: String, code: UInt16) throws {
            guard let key = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: host.windowNumber, context: nil,
                characters: characters, charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code) else {
                throw CheckError(message: "无法生成切页后的首个键盘事件")
            }
            host.sendEvent(key)
        }
        // Observe the intermediate AppKit layouts as well as the settled tab.
        var movedLight = false
        let lights = [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton].compactMap(host.standardWindowButton)
        let observers = lights.map { light in
            light.postsFrameChangedNotifications = true
            let original = frame(light)
            return NotificationCenter.default.addObserver(forName: NSView.frameDidChangeNotification,
                object: light, queue: nil) { _ in
                    if light.convert(light.bounds, to: nil) != original { movedLight = true }
                }
        }
        defer { observers.forEach(NotificationCenter.default.removeObserver) }
        for next in [firstEditor,tabEditor,thirdEditor,tabEditor,firstEditor,thirdEditor,tabEditor] {
            guard let previous = next.tabGroup.selected else { throw CheckError(message: "标签组缺少当前页") }
            try click(tabControl(previous, name: next.documentName, id: "tabSelect"))
            try typeKey(String(UnicodeScalar(NSF16FunctionKey)!), code: 106)
            guard shown(next), next.window === host, try bar(next) === header,
                  [firstEditor,tabEditor,thirdEditor].allSatisfy({ $0.web.window === host }),
                  host.firstResponder === next.web || (host.firstResponder as? NSView)?.isDescendant(of: next.web) == true else {
                throw CheckError(message: "快速切换时没有保留网页、标签栏或键盘焦点")
            }
        }
        try await wait("快速切换后文件代理指向了错误的文档") { host.representedURL == tabFile }
        guard !movedLight else { throw CheckError(message: "切换文档时系统窗口按钮发生位移") }
        let preserved = try await tabEditor.web.evaluateJavaScript("""
        (() => {
          const state = editor.vditor;
          return {scroll:state.wysiwyg.element.scrollTop, text:state.wysiwyg.element.textContent,
                  undo:state.undo.wysiwyg.undoStack.length};
        })()
        """) as? [String:Any]
        guard preserved?["scroll"] as? Int == 320, (preserved?["text"] as? String)?.contains("已修改") == true,
              (preserved?["undo"] as? Int ?? 0) > 1, tabDoc.isDocumentEdited else {
            throw CheckError(message: "快速切换后丢失阅读位置、未保存文字或撤销记录 " + String(describing:preserved))
        }
        _ = try await tabEditor.web.evaluateJavaScript("""
        (() => { const body = editor.vditor.wysiwyg.element, text = body.querySelector('p').firstChild;
          body.focus(); getSelection().collapse(text, text.length); return true; })()
        """)
        try click(tabControl(tabEditor, name: firstName + ".md", id: "tabSelect"))
        try click(tabControl(firstEditor, name: tabName + ".md", id: "tabSelect"))
        try typeKey("k", code: 40)
        // Native key events enter WebKit on a different IPC path from script evaluation.
        var typedInSelectedPage = false
        for _ in 0..<80 {
            typedInSelectedPage = try await tabEditor.web.evaluateJavaScript(
                "editor.vditor.wysiwyg.element.textContent.includes('k')") as? Bool == true
            if typedInSelectedPage { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        guard typedInSelectedPage, !first.isDocumentEdited, !thirdDoc.isDocumentEdited else {
            throw CheckError(message: "点击标签后立即输入的文字没有落到当前文档")
        }
        try click(tabControl(tabEditor, name: firstName + ".md", id: "tabSelect"))
        try await wait("未切换到第一个文档") { shown(firstEditor) }
        func closeEditedFromFirst() async throws {
            try click(tabControl(firstEditor, name: tabName + ".md", id: "tabClose"))
            try await wait("点击后台标签关闭按钮后未显示目标文档的保存确认") { tabEditor.web.window?.attachedSheet != nil }
        }
        try await closeEditedFromFirst()
        try await answer(tabEditor.window!, "\u{1b}", ["Cancel", "取消"])
        guard isOpen(tabDoc), tabDoc.isDocumentEdited, isOpen(first), isOpen(thirdDoc),
              try String(contentsOf: tabFile, encoding: .utf8) == tabMarkdown else { throw CheckError(message: "取消关闭后修改、文件或其他标签有误") }
        try click(tabControl(tabEditor, name: firstName + ".md", id: "tabSelect"))
        try await wait("取消后无法切回第一个文档") { shown(firstEditor) }
        try await closeEditedFromFirst()
        try await answer(tabEditor.window!, "d", ["Don’t Save", "Don't Save", "不存储", "不保存", "舍弃", "放弃更改"])
        try await wait("放弃修改后标签页仍打开") { !isOpen(tabDoc) }
        guard try String(contentsOf: tabFile, encoding: .utf8) == tabMarkdown else { throw CheckError(message: "放弃修改后文件被改写") }
        let current = [firstEditor, thirdEditor].first(where: shown)
        guard let current else { throw CheckError(message: "关闭标签后剩余文档不可见") }
        try checkStrip(current, expected: [firstName,thirdName].map { $0 + ".md" })
        try click(tabControl(current, name: thirdName + ".md", id: "tabClose"))
        try await wait("关闭干净文档后未返回首个文档") { !isOpen(thirdDoc) && shown(firstEditor) }
        try checkStrip(firstEditor, expected: [firstName + ".md"])
        try await edit(firstEditor)
        try click(tabControl(firstEditor, name: firstName + ".md", id: "tabClose"))
        try await answer(firstEditor.window!, "\r", ["Save", "存储", "保存"])
        try await wait("保存后没有关闭文档") { !isOpen(first) }
        let savedFirstText = try String(contentsOf: firstFile, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        guard savedFirstText == firstName + "已修改" else {
            throw CheckError(message: "从关闭确认框保存的内容有误 " + savedFirstText.debugDescription)
        }

        let blank = MarkdownDocument()
        let blankEditor = try present(blank)
        let group = try ["全屏甲","全屏乙","全屏丙"].map { try open($0) }
        defer { for doc in [blank] + group.map({ $0.0 }) where isOpen(doc) { doc.close() } }
        guard let fullHost = group.last?.1.window else { throw CheckError(message: "没有用于测试全屏的文档窗口") }
        func escapeFullHost() throws {
            guard let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: fullHost.windowNumber, context: nil,
                characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53) else {
                throw CheckError(message: "无法生成 Escape 按键")
            }
            fullHost.sendEvent(event)
        }
        func toggleFullScreen(enter: Bool) async throws {
            let action = enter ? "进入全屏" : "退出全屏"
            // Closing the last window in the preceding test can return focus
            // to another app. A full-screen Space transition requires the
            // same active, key document window a user would invoke it from.
            let session = CGSessionCopyCurrentDictionary() as? [String: Any]
            if session?["CGSSessionScreenIsLocked"] as? Bool == true {
                throw CheckError(message: "系统已锁屏，无法在真实 macOS 桌面" + action)
            }
            NSApp.activate(ignoringOtherApps: true)
            fullHost.makeKeyAndOrderFront(nil)
            try await wait(action + "前测试窗口未获得前台焦点") {
                NSApp.isActive && NSApp.keyWindow === fullHost && fullHost.isKeyWindow &&
                    fullHost.isVisible && fullHost.isOnActiveSpace
            }
            let transition = FullScreenTransition()
            NotificationCenter.default.addObserver(transition, selector: #selector(FullScreenTransition.finish(_:)),
                name: enter ? NSWindow.didEnterFullScreenNotification : NSWindow.didExitFullScreenNotification,
                object: fullHost)
            defer { NotificationCenter.default.removeObserver(transition) }
            if enter { fullHost.toggleFullScreen(nil) }
            else { try escapeFullHost() }
            try await wait("系统窗口未完成" + action) { transition.finished && fullHost.styleMask.contains(.fullScreen) == enter }
        }
        try await toggleFullScreen(enter: true)
        func checkFullScreenTabs(_ editor: EditorWindow, names: [String]) throws {
            guard fullHost.styleMask.contains(.fullScreen), shown(editor), editor.window === fullHost else {
                throw CheckError(message: "关闭标签后丢失全屏窗口或剩余文档")
            }
            let strip = try bar(editor)
            let items = try views(strip, "documentTab").map { try button(in: $0, id: "tabSelect") }
            let actions = try ["newTab","find","outlineToggle"].map { try button(in: strip, id: $0) }
            guard let brand = views(strip, "brandIcon").first, !brand.isHiddenOrHasHiddenAncestor,
                  items.allSatisfy({ abs(frame($0).midY - frame(brand).midY) <= 1 }) else {
                throw CheckError(message: "全屏时轻页图标与文档标签不齐")
            }
            guard items.map(\.title) == names, (items + actions).allSatisfy({ control in
                let rect = frame(control)
                return !control.isHiddenOrHasHiddenAncestor && !control.visibleRect.isEmpty &&
                    fullHost.contentView?.superview?.hitTest(NSPoint(x: rect.midX, y: rect.midY)) === control
            }) else { throw CheckError(message: "全屏标签、新建或查找按钮不可用") }
        }
        let namesInFullScreen = [blankEditor.documentName] + group.map { $0.1.documentName }
        let active = group[2].1
        try checkFullScreenTabs(active, names: namesInFullScreen)
        try click(tabControl(active, name: group[1].1.documentName, id: "tabClose"))
        try await wait("全屏中关闭后台标签失败") { !isOpen(group[1].0) }
        try checkFullScreenTabs(active, names: [blankEditor.documentName, group[0].1.documentName, active.documentName])
        guard let red = fullHost.standardWindowButton(.closeButton), red.isEnabled,
              red.target === NSApp, red.action == #selector(NSApplication.terminate(_:)) else {
            throw CheckError(message: "全屏中的红色按钮应连接到应用退出")
        }
        fullHost.performClose(nil)
        try await wait("全屏中关闭文档命令未关闭当前标签") { !isOpen(group[2].0) }
        try checkFullScreenTabs(blankEditor, names: [blankEditor.documentName, group[0].1.documentName])
        let blankChrome = try await blankEditor.web.evaluateJavaScript("""
        (() => { const visible = selector => !!document.querySelector(selector)?.getClientRects().length;
            return visible('#document-outline') && visible('.vditor-toolbar > .vditor-outline__title') &&
                document.querySelector('button[data-type=outline]').getAttribute('aria-expanded') === 'true' &&
                document.querySelector('.vditor-outline__content')?.textContent.trim() === ''; })()
        """)
        guard blankChrome as? Bool == true else { throw CheckError(message: "切回未命名空文档后大纲或图标消失") }
        try click(tabControl(blankEditor, name: group[0].1.documentName, id: "tabSelect"))
        try click(tabControl(group[0].1, name: group[0].1.documentName, id: "tabClose"))
        try await wait("全屏中活动标签关闭失败") { !isOpen(group[0].0) }
        try checkFullScreenTabs(blankEditor, names: [blankEditor.documentName])
        _ = fullHost.makeFirstResponder(blankEditor.web)
        _ = try await blankEditor.web.evaluateJavaScript("window.ink.find.open(false)")
        try escapeFullHost()
        for _ in 0..<40 {
            if try await blankEditor.web.evaluateJavaScript("document.getElementById('document-find').hidden") as? Bool == true { break }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        guard try await blankEditor.web.evaluateJavaScript("document.getElementById('document-find').hidden") as? Bool == true,
              fullHost.styleMask.contains(.fullScreen) else { throw CheckError(message: "第一次 Esc 应只关闭查找栏") }
        _ = try await blankEditor.web.evaluateJavaScript("editor.vditor.wysiwyg.element.focus()")
        try await toggleFullScreen(enter: false)
        try checkStrip(blankEditor, expected: [blankEditor.documentName])
        // Close confirmation must be delivered to the edited document even
        // when the red light belongs to another window. Check cancellation
        // before allowing the application to terminate for real.
        let (dirty, dirtyEditor, dirtyURL) = try open("退出保存测试", join: false)
        try await edit(dirtyEditor)
        let (_, cleanEditor, _) = try open("另一个退出窗口", join: false)
        guard let close = cleanEditor.window?.standardWindowButton(.closeButton) else {
            throw CheckError(message: "未找到红色关闭按钮")
        }
        close.performClick(nil)
        try await answer(dirtyEditor.window!, "\u{1b}", ["Cancel", "取消"])
        guard isOpen(dirty), dirty.isDocumentEdited else { throw CheckError(message: "取消退出丢失了未保存文档") }
        let retry = try open("再试一次", join: false)
        let expected = "退出保存测试已修改"
        let observer = NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification,
            object: NSApp, queue: .main) { _ in
            guard (try? String(contentsOf: dirtyURL, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)) == expected,
                  NSDocumentController.shared.documents.isEmpty else {
                print("FAIL · 退出时未保存最终编辑内容或仍残留打开的文档"); exit(1)
            }
            try? FileManager.default.removeItem(at: scratch)
            print("PASS · Markdown 拖入识别、多文档和全屏标签关闭、红色按钮退出进程、取消与保存最后的修改")
        }
        defer { NotificationCenter.default.removeObserver(observer) }
        retry.1.window?.standardWindowButton(.closeButton)?.performClick(nil)
        try await answer(dirtyEditor.window!, "\r", ["Save", "存储", "保存"])
        try await Task.sleep(nanoseconds: 6_000_000_000)
        throw CheckError(message: "保存并关闭所有文档后，应用仍在运行")
    }
}
