import AppKit

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var updateSession: UpdateSession?

    func applicationWillFinishLaunching(_ notification: Notification) {
        updateSession = UpdateSession.take(for: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String)
        NSWindow.allowsAutomaticWindowTabbing = false
        _ = UpdateDocumentController()
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let item = NSMenuItem()
            let menu = NSMenu(title: title)
            item.submenu = menu
            bar.addItem(item)
            return menu
        }
        func add(_ menu: NSMenu, _ title: String, _ action: Selector, _ key: String = "",
                 modifiers: NSEvent.ModifierFlags = .command, target: AnyObject? = nil, tag: Int = 0) {
            let item = menu.addItem(withTitle: title, action: action, keyEquivalent: key)
            item.keyEquivalentModifierMask = modifiers
            item.target = target
            item.tag = tag
        }

        let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? ProcessInfo.processInfo.processName
        let application = menu(name)
        add(application, "关于" + name, #selector(showAbout(_:)), target: self)
        application.addItem(.separator())
        add(application, "设置…", #selector(EditorWindow.showEditorSettings(_:)), ",")
        add(application, "检查更新", #selector(AppUpdater.checkForUpdates(_:)), target: AppUpdater.shared)
        add(application, "自动检查更新", #selector(AppUpdater.toggleAutomaticChecks(_:)), target: AppUpdater.shared)
        application.addItem(.separator())
        add(application, "隐藏" + name, #selector(NSApplication.hide(_:)), "h")
        add(application, "隐藏其他", #selector(NSApplication.hideOtherApplications(_:)), "h", modifiers: [.command, .option])
        add(application, "显示全部", #selector(NSApplication.unhideAllApplications(_:)))
        application.addItem(.separator())
        add(application, "退出" + name, #selector(NSApplication.terminate(_:)), "q")

        let file = menu("文件")
        add(file, "新建", #selector(NSDocumentController.newDocument(_:)), "n", target: NSDocumentController.shared)
        add(file, "打开…", #selector(NSDocumentController.openDocument(_:)), "o", target: NSDocumentController.shared)
        add(file, "重新加载原文件", #selector(EditorWindow.reloadDocument(_:)), "r")
        file.addItem(.separator())
        add(file, "保存", #selector(NSDocument.save(_:)), "s")
        add(file, "另存为…", #selector(NSDocument.saveAs(_:)), "s", modifiers: [.command, .shift])
        file.addItem(.separator())
        add(file, "导出 HTML…", #selector(EditorWindow.exportHTML(_:)))
        add(file, "导出 PDF…", #selector(EditorWindow.exportPDF(_:)))
        file.addItem(.separator())
        add(file, "关闭", #selector(NSWindow.performClose(_:)), "w")
        let edit = menu("编辑")
        add(edit, "撤销", #selector(EditorWindow.historyAction(_:)), "z")
        add(edit, "重做", #selector(EditorWindow.historyAction(_:)), "z", modifiers: [.command, .shift], tag: 1)
        edit.addItem(.separator())
        for (title, selector, key) in [("剪切","cut:","x"),("拷贝","copy:","c"),("粘贴","paste:","v"),("全选","selectAll:","a")] {
            add(edit, title, NSSelectorFromString(selector), key)
        }
        edit.addItem(.separator())
        add(edit, "查找…", #selector(EditorWindow.findAction(_:)), "f")
        add(edit, "查找与替换…", #selector(EditorWindow.findAction(_:)), "f", modifiers: [.command, .option], tag: 1)
        let view = menu("显示")
        add(view, "进入全屏幕", #selector(NSWindow.toggleFullScreen(_:)), "f", modifiers: [.command, .control])
        let windows = menu("窗口")
        add(windows, "最小化", #selector(NSWindow.performMiniaturize(_:)), "m")
        add(windows, "缩放", #selector(NSWindow.performZoom(_:)))
        windows.addItem(.separator())
        add(windows, "上一个标签页", #selector(EditorWindow.cycleTab(_:)), "[", modifiers: [.command, .shift], tag: -1)
        add(windows, "下一个标签页", #selector(EditorWindow.cycleTab(_:)), "]", modifiers: [.command, .shift], tag: 1)
        add(windows, "将当前标签移到独立窗口", #selector(EditorWindow.detachTab(_:)))
        NSApp.windowsMenu = windows
        let help = menu("帮助")
        add(help, "打开 Markdown 示例", #selector(showExample(_:)), target: self)
        NSApp.mainMenu = bar
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if let updateSession {
            Task { @MainActor in
                await updateSession.restore()
                self.updateSession = nil
                if NSDocumentController.shared.documents.isEmpty { _ = self.applicationOpenUntitledFile(NSApp) }
            }
        }
        AppUpdater.shared.start()
        // Let Launch Services decide whether the open should activate the app.
        // Forcing activation here can switch Spaces before the window is placed.
    }

    func applicationWillTerminate(_ notification: Notification) {
        AppUpdater.shared.appWillTerminate()
    }

    func applicationOpenUntitledFile(_ sender: NSApplication) -> Bool {
        if updateSession != nil { return true }
        if !UserDefaults.standard.bool(forKey: "didShowExample") {
            UserDefaults.standard.set(true, forKey: "didShowExample")
            showExample(nil)
        } else { NSDocumentController.shared.newDocument(nil) }
        return true
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        MarkdownDocument.openFiles(urls[...], on: DocumentOpenBatch.pointerScreen)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag && updateSession == nil { NSDocumentController.shared.newDocument(nil) }
        return true
    }

    @objc private func showAbout(_ sender: Any?) {
        NSApp.orderFrontStandardAboutPanel(options: [.version: ""])
    }

    @objc private func showExample(_ sender: Any?) {
        do {
            let controller = NSDocumentController.shared
            let doc = try controller.makeUntitledDocument(ofType: controller.defaultType ?? "net.daringfireball.markdown")
            if let url = Bundle.main.url(forResource: "快速上手", withExtension: "md") {
                try doc.read(from: url, ofType: "Markdown")
            }
            controller.addDocument(doc)
            doc.makeWindowControllers()
            doc.showWindows()
        } catch { NSApp.presentError(error) }
    }
}

let app = InkLeafApplication.shared
app.appearance = NSAppearance(named: .aqua)
let delegate = AppDelegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
