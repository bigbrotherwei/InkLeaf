import AppKit
import ImageIO
import WebKit
import UniformTypeIdentifiers
import CryptoKit

private final class MessageRelay: NSObject, WKScriptMessageHandler {
    weak var owner: EditorWindow?
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.scheme == "inkdoc",
              let body = message.body as? [String: Any] else { return }
        owner?.receive(body)
    }
}

private final class EditorClipboard: NSObject, WKScriptMessageHandlerWithReply {
    let pasteboard: NSPasteboard

    init(_ pasteboard: NSPasteboard) { self.pasteboard = pasteboard }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.scheme == "inkdoc",
              let value = message.body as? String else { replyHandler(false, nil); return }
        if message.name == "copyImage" {
            let prefix = "data:image/png;base64,"
            guard value.hasPrefix(prefix),
                  let bytes = Data(base64Encoded: String(value.dropFirst(prefix.count))),
                  bytes.starts(with: [137,80,78,71,13,10,26,10]),
                  let source = CGImageSourceCreateWithData(bytes as CFData, nil),
                  CGImageSourceGetCount(source) > 0 else { return replyHandler(false, nil) }
            pasteboard.clearContents()
            return replyHandler(pasteboard.setData(bytes, forType: .png), nil)
        }
        pasteboard.clearContents()
        replyHandler(pasteboard.setString(value, forType: .string), nil)
    }
}

private final class EditorWebView: WKWebView {
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        if MarkdownDocument.draggedFiles(from: sender.draggingPasteboard) != nil { return .copy }
        return super.draggingEntered(sender)
    }

    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        if MarkdownDocument.draggedFiles(from: sender.draggingPasteboard) != nil { return .copy }
        return super.draggingUpdated(sender)
    }

    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if MarkdownDocument.draggedFiles(from: sender.draggingPasteboard) != nil { return true }
        return super.prepareForDragOperation(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard let files = MarkdownDocument.draggedFiles(from: sender.draggingPasteboard) else { return super.performDragOperation(sender) }
        return MarkdownDocument.openDroppedFiles(files, in: window)
    }

    // The Edit menu sends selectAll: directly to the first responder without
    // a DOM keydown. Keep selection and subsequent typing in the same IPC queue.
    override func selectAll(_ sender: Any?) {
        evaluateJavaScript("if (!window.ink?.selectCodeContents?.() && !window.ink?.selectDocumentContents?.()) document.execCommand('selectAll')")
    }
}

final class EditorWindow: NSWindowController, WKNavigationDelegate {
    let web: WKWebView
    let tabID = UUID().uuidString
    var workspaceGroup: WorkspaceGroup?
    private var checkedStamp: String?
    private var checkingFile = false

    private func checkFile() {
        guard let model, let url = model.fileURL, !checkingFile, !reloading, hydrated,
              tabGroup.selected === self, model.savesInProgress == 0 else { return }
        checkingFile = true
        let previous = checkedStamp, baseline = model.savedText
        Task { @MainActor in
            defer { checkingFile = false }
            let result = await Task.detached { () -> (String, Bool)? in
                guard let info = try? FileManager.default.attributesOfItem(atPath:url.path),
                      let date = info[.modificationDate] as? Date else { return nil }
                let stamp = "\(date.timeIntervalSince1970)-\(info[.size] ?? 0)-\(info[.systemFileNumber] ?? 0)"
                guard stamp != previous else { return nil }
                let latest = try? MarkdownDocument.FileContents(Data(contentsOf:url))
                return (stamp, latest?.text != baseline)
            }.value
            guard let (stamp, changed) = result, model.fileURL == url, model.savedText == baseline,
                  !closing, !reloading else { return }
            checkedStamp = stamp
            web.callAsyncJavaScript("ink.workspace.changed(changed ? stamp : null)", arguments:
                ["stamp":stamp,"changed":changed], in:nil, in:.page, completionHandler:nil)
        }
    }

    @objc func editGroup(_ sender: Any?) {
        guard let active = tabGroup.selected else { return }
        let tabs = tabGroup.members.map { tab -> [String:Any] in
            var entry: [String:Any] = ["key":tab.tabID, "title":tab.documentName]
            if let group = tab.workspaceGroup {
                entry["group"] = ["id":group.id, "name":group.name, "color":group.color] as [String:Any]
            }
            return entry
        }
        let x = (active.window?.mouseLocationOutsideOfEventStream.x ?? 0) / active.web.pageZoom - 32
        active.web.callAsyncJavaScript("ink.workspace.showGroups({tabs,key,x})",
            arguments:["tabs":tabs,"key":tabID,"x":x], in:nil, in:.page, completionHandler:nil)
    }
    private var hostWindow: DocumentHostWindow? { window as? DocumentHostWindow }
    private let joinOpenDocuments: Bool?
    private static weak var recentGroup: DocumentTabs?
    private var presented = false
    private var closing = false
    private var outlineRule: Range<CGFloat> = 215..<216
    private var chromeState: DocumentInfo?
    private(set) lazy var tabGroup = DocumentTabs(self)
    var documentName: String { model?.fileURL?.lastPathComponent ?? model?.displayName ?? "未命名" }
    var documentPath: String? { model?.fileURL?.path }
    var documentIsEdited: Bool { model?.isDocumentEdited ?? false }

    private struct DocumentInfo: Equatable {
        let name: String
        let saved: Bool?
        let zoom: Int
        let hasFile: Bool
    }
    private weak var model: MarkdownDocument?
    private static let settingsKey = "editor.preferences.v1"
    private static let settingsChanged = Notification.Name("InkLeafEditorPreferencesChanged")
    private var booted = false
    private var hydrated = false
    private(set) var reloading = false
    private var documentSelectionActive = false
    private var resetOnNextDocumentPress = false
    private var page: URL
    private var pendingLoad = 0
    private let readingDefaults: UserDefaults
    var savingForImage: Bool { !imageSaveWaiters.isEmpty }
    private var imageSaveWaiters: [(URL?) -> Void] = []
    private var readingKey: String?
    private var freezeState = ""

    private func storeFreezeState() {
        guard let key = readingKey else { return }
        if freezeState.isEmpty { readingDefaults.removeObject(forKey: key + ".freeze") }
        else { readingDefaults.set(freezeState, forKey: key + ".freeze") }
    }

    private static func readingKey(for url: URL?) -> String? {
        guard let url, url.isFileURL else { return nil }
        let path = url.standardizedFileURL.resolvingSymlinksInPath().path
        let digest = SHA256.hash(data: Data(path.utf8))
        return "reader.position." + digest.map { String(format: "%02x", $0) }.joined()
    }

    private func remember(_ view: [String: Any]?, for key: String?) {
        guard let key, let view, let top = view["top"] as? NSNumber, top.doubleValue.isFinite else { return }
        if top.doubleValue == 0 && (view["tables"] as? [Double] ?? []).allSatisfy({ $0 == 0 }) {
            readingDefaults.removeObject(forKey: key)
        } else {
            readingDefaults.set(view, forKey: key)
        }
    }

    init(document: MarkdownDocument, resources: URL, codePasteboard: NSPasteboard = .general,
         readingDefaults: UserDefaults = .standard, joinOpenDocuments: Bool? = nil,
         initialScreen: NSScreen? = nil) {
        self.joinOpenDocuments = joinOpenDocuments
        model = document
        self.readingDefaults = readingDefaults
        readingKey = Self.readingKey(for: document.fileURL)
        page = WebResources.pageURL(for: document.fileURL)
        let config = WKWebViewConfiguration()
        let handler = WebResources(resources)
        config.setURLSchemeHandler(handler, forURLScheme: "inkdoc")
        config.setURLSchemeHandler(handler, forURLScheme: "inkui")
        config.websiteDataStore = .nonPersistent()
        let relay = MessageRelay()
        config.userContentController.addUserScript(WKUserScript(source: "window.inkNativeTabHeader = true;",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.add(relay, name: "leaf")
        let clipboard = EditorClipboard(codePasteboard)
        for channel in ["copyCode", "copyImage"] {
            config.userContentController.addScriptMessageHandler(clipboard, contentWorld: .page, name: channel)
        }
        web = EditorWebView(frame: .zero, configuration: config)
        web.registerForDraggedTypes(web.registeredDraggedTypes + [.fileURL])
        // Give AppKit the intended display before the backing window exists.
        // Moving an already-created window can briefly activate the old Space.
        let screen = initialScreen.flatMap { NSScreen.screens.contains($0) ? $0 : nil }
        let window = DocumentHostWindow(contentRect: NSRect(x: 0, y: 0, width: 1120, height: 780),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                              backing: .buffered, defer: false, screen: screen)
        super.init(window: window)
        relay.owner = self
        NotificationCenter.default.addObserver(self, selector: #selector(settingsDidChange),
                                               name: Self.settingsChanged, object: readingDefaults)
        document.editorWindow = self
        window.minSize = NSSize(width: 570, height: 400)
        window.appearance = NSAppearance(named: .aqua)
        window.tabbingMode = .disallowed
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        window.isMovableByWindowBackground = false
        window.collectionBehavior.insert(.fullScreenPrimary)
        window.installEditorArea(resources: resources)
        window.presentPage(web)
        window.center()
        var frameName = "InkLeaf.Document"
        if NSScreen.screens.count > 1, let id = screen?.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber {
            frameName += "." + id.stringValue
        }
        _ = window.setFrameAutosaveName(frameName)
        refreshTabs()
        refreshDocumentInfo()
        web.navigationDelegate = self
        web.load(URLRequest(url: page))
    }

    required init?(coder: NSCoder) { fatalError("Programmatic window") }

    override func showWindow(_ sender: Any?) {
        showWindow(sender, on: nil)
    }

    private func openDestination(on screen: NSScreen?, joining group: DocumentTabs?) -> DocumentTabs? {
        // orderedWindows omits other Spaces. A live group's selected controller
        // still owns its host even when it is hidden, full screen or minimized.
        func isHost(_ editor: EditorWindow) -> Bool {
            editor !== self && editor.presented && editor.participatesInWorkspace &&
                editor.tabGroup.selected === editor && editor.hostWindow != nil
        }
        if let selected = group?.selected, isHost(selected) { return group }
        let ordered = NSApp.orderedWindows.compactMap { $0.windowController as? EditorWindow }
        let remaining = NSApp.windows.compactMap { $0.windowController as? EditorWindow }
        var seen = Set<ObjectIdentifier>()
        let candidates = (ordered + [Self.recentGroup?.selected].compactMap { $0 } + remaining)
            .filter { isHost($0) && seen.insert(ObjectIdentifier($0)).inserted }
        let ready = candidates.filter { !$0.closing && $0.window?.attachedSheet == nil }
        let hosts = ready.isEmpty ? candidates : ready
        let local = hosts.filter { screen != nil && $0.hostWindow?.displayForOpen == screen }
        let pool = local.isEmpty ? hosts : local
        let active = pool.first { editor in
            guard let host = editor.hostWindow else { return false }
            return host.isVisible && !host.isMiniaturized && host.isOnActiveSpace
        }
        return (active ?? pool.first)?.tabGroup
    }

    func showWindow(_ sender: Any?, on requestedScreen: NSScreen?, joining group: DocumentTabs? = nil) {
        let screen = requestedScreen.flatMap { NSScreen.screens.contains($0) ? $0 : nil }
        if presented && participatesInWorkspace {
            tabGroup.open(self, from: screen)
            return
        }
        if !presented {
            presented = true
            if participatesInWorkspace {
                if let destination = openDestination(on: screen, joining: group) {
                    tabGroup = destination
                    destination.open(self, from: screen)
                    Self.recentGroup = destination
                    return
                }
                Self.recentGroup = tabGroup
            }
            if let screen, let window {
                shouldCascadeWindows = false
                // A previously saved frame may be outside the current display
                // after a monitor is rotated or reconnected.
                if window.screen != screen {
                    let area = screen.visibleFrame
                    let width = min(area.width, window.frame.width), height = min(area.height, window.frame.height)
                    window.setFrame(NSRect(x: area.midX - width / 2, y: area.midY - height / 2,
                                           width: width, height: height).integral, display: false)
                }
            }
        }
        if tabGroup.selected !== self {
            tabGroup.select(self)
            return
        }
        super.showWindow(sender)
    }

    func showRestoredTab(in group: DocumentTabs?) {
        if presented { showWindow(nil); return }
        presented = true
        if let group {
            tabGroup = group
            group.add(self)
        } else {
            super.showWindow(nil)
        }
        Self.recentGroup = tabGroup
    }

    private var participatesInWorkspace: Bool {
        joinOpenDocuments ?? (model.map { NSDocumentController.shared.documents.contains($0) } == true)
    }

    // The window and every joined web view stay on the same screen and Space.
    // Only the active document controller owns the visible window, so Cocoa's
    // save/close commands and sheets keep operating on the selected document.
    func exchangeWindows(with incoming: EditorWindow) {
        guard let host = hostWindow, let parked = incoming.hostWindow, host !== parked else { return }
        window = nil
        incoming.window = nil
        window = parked
        incoming.window = host
        host.presentPage(incoming.web)
        parked.isExcludedFromWindowsMenu = true
        host.isExcludedFromWindowsMenu = false
        if incoming.participatesInWorkspace { Self.recentGroup = incoming.tabGroup }
        host.isDocumentEdited = incoming.documentIsEdited
        host.title = incoming.windowTitle(forDocumentDisplayName: incoming.documentName)
    }

    func updateRepresentedURL(in host: NSWindow) {
        guard host.windowController === self, window === host, tabGroup.selected === self else { return }
        let url = model?.fileURL
        if host.representedURL != url { host.representedURL = url }
    }

    private func updateWindowDocument() {
        window?.isDocumentEdited = documentIsEdited
        window?.representedURL = model?.fileURL
        synchronizeWindowTitleWithDocumentName()
    }

    func refreshTabs() {
        guard let bar = hostWindow?.tabBar else { return }
        bar.owner = self
        bar.update(tabGroup.members, selected: tabGroup.selected)
        updateTitleLayout()
    }

    func selectTab(_ editor: EditorWindow) { tabGroup.select(editor) }

    @objc func cycleTab(_ sender: NSMenuItem) {
        if let next = tabGroup.next(after: self, by: sender.tag == -1 ? -1 : 1) { selectTab(next) }
    }

    @objc func detachTab(_ sender: Any?) {
        guard tabGroup.members.count > 1, let host = tabGroup.selected?.window, host.attachedSheet == nil else { return }
        let bounds = host.frame
        tabGroup.remove(self)
        tabGroup = DocumentTabs(self)
        hostWindow?.presentPage(web)
        window?.setFrame(bounds.offsetBy(dx: 26, dy: -26), display: false)
        window?.isExcludedFromWindowsMenu = false
        if participatesInWorkspace { Self.recentGroup = tabGroup }
        updateWindowDocument()
        refreshTabs()
        super.showWindow(sender)
        window?.makeFirstResponder(web)
    }

    func canMerge(into target: EditorWindow) -> Bool {
        guard !closing, !target.closing, tabGroup !== target.tabGroup,
              target.tabGroup.selected === target, let destination = target.hostWindow,
              destination.isVisible, !destination.isMiniaturized, destination.attachedSheet == nil,
              let source = tabGroup.selected?.window, source.attachedSheet == nil else { return false }
        return true
    }

    func mergeTab(into target: EditorWindow) {
        guard canMerge(into: target) else { return }
        let wasLastTab = tabGroup.members.count == 1
        tabGroup.remove(self)
        // The old host becomes a parked window after select exchanges the two
        // controllers. Closing it would also close its NSDocument.
        if wasLastTab { window?.orderOut(nil) }
        tabGroup = target.tabGroup
        tabGroup.add(self)
    }

    @objc func closeTab(_ sender: Any?) {
        guard !closing, let model, tabGroup.selected?.window?.attachedSheet == nil else { return }
        // A background WebKit process can suspend before it acknowledges flush.
        // Present the edited document before asking AppKit for its save decision.
        if documentIsEdited && tabGroup.selected !== self { selectTab(self) }
        closing = true
        model.canClose(withDelegate: self, shouldClose: #selector(closeDecision(_:shouldClose:contextInfo:)), contextInfo: nil)
    }

    @objc private func closeDecision(_ document: NSDocument, shouldClose: Bool, contextInfo: UnsafeMutableRawPointer?) {
        closing = false
        if shouldClose { document.close() }
    }

    func prepareCloseConfirmation() {
        if documentIsEdited && tabGroup.selected !== self { selectTab(self) }
    }

    func removeFromTabs() {
        tabGroup.remove(self)
        web.removeFromSuperview()
    }

    private func updateTitleLayout() {
        let zoom = web.pageZoom
        hostWindow?.tabBar.outlineRule = (outlineRule.lowerBound * zoom)..<(outlineRule.upperBound * zoom)
    }

    @objc func revealDocument(_ sender: Any?) {
        guard let url = model?.fileURL else { return }
        NSWorkspace.shared.activateFileViewerSelecting([url])
    }

    private func refreshDocumentInfo() {
        guard let model else { return }
        let name = documentName
        guard booted else { tabGroup.selected?.refreshTabs(); return }
        let saved: Bool? = model.isDocumentEdited ? false : (model.fileURL == nil ? nil : true)
        let state = DocumentInfo(name: name, saved: saved, zoom: Int((web.pageZoom * 100).rounded()), hasFile: model.fileURL != nil)
        guard state != chromeState else { return }
        tabGroup.selected?.refreshTabs()
        chromeState = state
        web.callAsyncJavaScript("window.ink?.setDocumentInfo?.(name, saved, zoom, hasFile); return true",
                                arguments: ["name": state.name, "saved": state.saved as Any? ?? NSNull(), "zoom": state.zoom, "hasFile": state.hasFile],
                                in: nil, in: .page, completionHandler: nil)
    }

    override func synchronizeWindowTitleWithDocumentName() {
        super.synchronizeWindowTitleWithDocumentName()
        refreshDocumentInfo()
    }

    override func setDocumentEdited(_ dirtyFlag: Bool) {
        super.setDocumentEdited(dirtyFlag)
        refreshDocumentInfo()
    }

    func prepareDocumentPress(at windowPoint: NSPoint, clickCount: Int) {
        let collapse = documentSelectionActive && clickCount == 1
        guard collapse || resetOnNextDocumentPress else { return }
        let point = web.convert(windowPoint, from: nil), bounds = web.bounds
        guard bounds.contains(point) else { return }
        let y = web.isFlipped ? point.y - bounds.minY : bounds.maxY - point.y
        // Queue the caret change before WebKit decides whether to drag the selection.
        // The next press ends this gesture even if WebKit delivered a DOM down late.
        resetOnNextDocumentPress = collapse
        web.callAsyncJavaScript("window.ink?.prepareDocumentPress?.(x, y, collapse)",
                                arguments: ["x": (point.x - bounds.minX) / web.pageZoom, "y": y / web.pageZoom, "collapse": collapse],
                                in: nil, in: .page, completionHandler: nil)
    }

    func receive(_ message: [String: Any]) {
        switch message["type"] as? String {
        case "documentSelection":
            documentSelectionActive = message["active"] as? Bool == true
        case "boot":
            documentSelectionActive = false
            resetOnNextDocumentPress = false
            booted = true
            chromeState = nil
            loadText()
            refreshDocumentInfo()
        case "settingsGet":
            refreshSettings()
        case "exitFullscreen":
            if let host = hostWindow, tabGroup.selected === self, host.attachedSheet == nil,
               host.isKeyWindow, host.styleMask.contains(.fullScreen) {
                host.toggleFullScreen(nil)
            }
        case "settingsSave":
            if let value = message["value"] as? [String: Any],
               JSONSerialization.isValidJSONObject(value),
               let data = try? JSONSerialization.data(withJSONObject: value), data.count <= 1024 {
                readingDefaults.set(data, forKey: Self.settingsKey)
                NotificationCenter.default.post(name: Self.settingsChanged, object: readingDefaults)
            }
        case "settingsCheckUpdates":
            #if INKLEAF_UPDATES
            if AppUpdater.shared.isConfigured {
                AppUpdater.shared.checkForUpdates(nil)
                break
            }
            #endif
            NSWorkspace.shared.open(URL(string: "https://github.com/bigbrotherwei/InkLeaf/releases")!)
        case "edit":
            if hydrated, let value = message["value"] as? String { model?.accept(value) }
        case "tableFreeze":
            if message["session"] as? Int == pendingLoad, let value = message["value"] as? String,
               value.utf8.count <= 65536 {
                freezeState = value
                storeFreezeState()
            }
        case "readingPosition":
            if hydrated, message["session"] as? Int == pendingLoad {
                remember(message["view"] as? [String: Any], for: readingKey)
            }
        case "zoomIn", "zoomOut", "zoomReset":
            let current = Int((web.pageZoom * 100).rounded())
            switch message["type"] as? String {
            case "zoomIn": web.pageZoom = CGFloat(min(current + 10, 200)) / 100
            case "zoomOut": web.pageZoom = CGFloat(max(current - 10, 50)) / 100
            default: web.pageZoom = 1
            }
            updateTitleLayout()
            refreshDocumentInfo()
        case "outlineLayout":
            if let width = message["width"] as? NSNumber, width.doubleValue.isFinite {
                let end = CGFloat(max(0, min(width.doubleValue, 1000)))
                let thickness = CGFloat((message["border"] as? NSNumber)?.doubleValue ?? 1)
                outlineRule = max(0, end - min(max(thickness, 0), 4))..<end
                updateTitleLayout()
            }
        case "save":
            if hydrated { model?.save(nil) }
        case "reload": reloadDocument(nil)
        case "checkFile": checkFile()
        case "tabGroups":
            guard let id = message["id"] as? String, let name = message["name"] as? String,
                  let color = message["color"] as? Int, let keys = message["keys"] as? [String],
                  (0..<7).contains(color), (!name.isEmpty || keys.isEmpty) else { return }
            tabGroup.assign(id:id, name:String(name.prefix(24)), color:color, keys:Set(keys))
        case "historyStorage":
            guard let url = model?.fileURL, hydrated else { return }
            let scope = message["remove"] as? String
            Task { @MainActor [weak self] in
                let usage = await Task.detached(priority:.utility) {
                    try? LocalVersions(url).storage(removing:scope)
                }.value
                guard let self, self.model?.fileURL == url else { return }
                self.web.callAsyncJavaScript("ink.workspace.historyStorage(usage)",
                    arguments:["usage":(usage as Any?) ?? NSNull()], in:nil, in:.page, completionHandler:nil)
            }
        case "historyList", "historyRead", "historyBackup":
            guard let url = model?.fileURL, hydrated else { return }
            let store = LocalVersions(url)
            let id = message["id"] as? String ?? ""
            if let current = message["value"] as? String, message["type"] as? String == "historyBackup" {
                let ok = store.ids.contains(id) && (try? store.record(current, "restore")) != nil
                web.callAsyncJavaScript("ink.workspace.backedUp(id, ok)", arguments:["id":id,"ok":ok],
                    in:nil, in:.page, completionHandler:nil)
            } else if !id.isEmpty {
                web.callAsyncJavaScript("ink.workspace.showVersion(id, text)", arguments:["id":id,
                    "text":(store.read(id) as Any?) ?? NSNull()], in:nil, in:.page, completionHandler:nil)
            } else {
                web.callAsyncJavaScript("ink.workspace.historyData(ids)", arguments:["ids":store.ids],
                    in:nil, in:.page, completionHandler:nil)
            }
        case "image": chooseImage()
        case "prepareImageDocument":
            guard let id = message["id"] as? String else { return }
            withImageDocument { [weak self] file in
                self?.web.callAsyncJavaScript("window.ink.imageDocumentReady(id, ready); return true",
                    arguments: ["id": id, "ready": file != nil], in: nil, in: .page, completionHandler: nil)
            }
        case "storeImage":
            guard let id = message["id"] as? String, let name = message["name"] as? String,
                  let data = message["data"] as? String else { return }
            storeImage(id: id, name: name, data: data)
        case "exportDocument":
            guard let raw = message["format"] as? String, let format = ExportFormat(rawValue: raw),
                  let name = message["name"] as? String, let images = message["images"] as? Bool else { return }
            chooseExport(format, name: name, images: images)
        case "link":
            if let raw = message["url"] as? String, let url = URL(string: raw) { follow(url) }
        case "error":
            if let error = message["message"] as? String { NSLog("轻页 · %@", error) }
        default: break
        }
    }

    @objc func showEditorSettings(_ sender: Any?) {
        web.evaluateJavaScript("window.ink?.settings?.open()")
    }

    @objc private func settingsDidChange(_ notification: Notification) { refreshSettings() }

    private func refreshSettings() {
        guard booted else { return }
        let data = readingDefaults.data(forKey: Self.settingsKey) ?? Data()
        let values = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        let info = Bundle.main.infoDictionary ?? [:]
        let version = info["CFBundleShortVersionString"] as? String ?? ""
        var host = ["version": version, "updates": "releases"]
        #if INKLEAF_UPDATES
        if AppUpdater.shared.isConfigured { host["updates"] = "sparkle" }
        #endif
        web.callAsyncJavaScript("window.ink?.settings?.apply(values, host); return true",
                                arguments: ["values": values, "host": host], in: nil, in: .page, completionHandler: nil)
    }

    func loadText() {
        guard booted, let model else { return }
        pendingLoad += 1
        let token = pendingLoad
        hydrated = false
        readingKey = Self.readingKey(for: model.fileURL)
        let position = readingKey.flatMap { readingDefaults.dictionary(forKey: $0) }
        freezeState = readingKey.flatMap { readingDefaults.string(forKey: $0 + ".freeze") } ?? ""
        let args: [String: Any] = ["value":model.text, "position":position as Any? ?? NSNull(), "session":token, "freezes":freezeState]
        web.callAsyncJavaScript("window.ink.load(value, position, session, freezes); return true", arguments: args, in: nil, in: .page) { [weak self] result in
            guard let self, self.pendingLoad == token else { return }
            switch result {
            case .success: self.hydrated = true
            case .failure(let error): NSApp.presentError(error)
            }
        }
    }

    func flush() async throws {
        guard hydrated else { return }
        let key = readingKey
        let value = try await web.callAsyncJavaScript("return {text: await window.ink.flush(), view: window.ink.readingPosition.capture()}", arguments: [:], in: nil, contentWorld: .page)
        guard let state = value as? [String: Any], let text = state["text"] as? String else { throw LeafError.editorUnavailable }
        remember(state["view"] as? [String: Any], for: key)
        model?.accept(text)
    }

    @objc func reloadDocument(_ sender: Any?) {
        guard !reloading, !closing, hydrated, let model, model.savesInProgress == 0,
              tabGroup.selected === self, let window, window.attachedSheet == nil else { return }
        guard let url = model.fileURL else {
            let alert = NSAlert()
            alert.messageText = "请先保存当前文档"
            alert.informativeText = "保存后就可以从磁盘重新加载。"
            alert.beginSheetModal(for: window)
            return
        }
        reloading = true
        Task { @MainActor in
            defer { reloading = false }
            do {
                try await flush()
                let expected = model.text
                if model.isDocumentEdited {
                    let alert = NSAlert()
                    alert.messageText = "重新加载「\(url.lastPathComponent)」？"
                    alert.informativeText = "未保存的修改将丢失，此操作无法撤销。"
                    alert.addButton(withTitle: "取消")
                    alert.addButton(withTitle: "放弃修改并重新加载").hasDestructiveAction = true
                    guard await alert.beginSheetModal(for: window) == .alertSecondButtonReturn else { return }
                }
                let token = pendingLoad
                let (contents, date) = try await Task.detached {
                    let date = try FileManager.default.attributesOfItem(atPath: url.path)[.modificationDate] as? Date
                    let contents = try MarkdownDocument.FileContents(Data(contentsOf: url))
                    if contents.text != expected { try LocalVersions(url).record(expected, "reload") }
                    return (contents, date)
                }.value
                guard !closing, hydrated, token == pendingLoad, model.fileURL == url else { return }
                let result = try await web.callAsyncJavaScript(
                    "return window.ink.reloadFromDisk(value, expected, session)",
                    arguments: ["value":contents.text, "expected":expected, "session":token],
                    in: nil, contentWorld: .page)
                guard result as? Bool == true else {
                    let alert = NSAlert()
                    alert.messageText = "文档有新的编辑，已停止重新加载。"
                    _ = await alert.beginSheetModal(for: window)
                    return
                }
                checkedStamp = nil
                model.adopt(contents)
                model.fileModificationDate = date
                model.updateChangeCount(.changeCleared)
                refreshDocumentInfo()
            } catch {
                if !closing { _ = await NSAlert(error: error).beginSheetModal(for: window) }
            }
        }
    }

    func refreshLocation() {
        refreshDocumentInfo()
        let key = Self.readingKey(for: model?.fileURL)
        if key != readingKey {
            readingKey = key
            if hydrated {
                storeFreezeState()
                web.evaluateJavaScript("window.ink.readingPosition.capture()") { [weak self] result, _ in
                    self?.remember(result as? [String: Any], for: key)
                }
            }
        }
        let next = WebResources.pageURL(for: model?.fileURL)
        guard next != page else { return }
        page = next
        web.callAsyncJavaScript("history.replaceState(null, '', url); return true", arguments: ["url": next.absoluteString], in: nil, in: .page) { [weak self] result in
            if case .failure = result { self?.reloadPage() }
        }
    }

    func showSavedNotice() {
        web.evaluateJavaScript("window.ink?.showSavedNotice()")
    }

    private func reloadPage() {
        hydrated = false
        booted = false
        web.load(URLRequest(url: page))
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { reloadPage() }

    @objc func historyAction(_ sender: NSMenuItem) {
        web.callAsyncJavaScript("window.ink.history(action)", arguments: ["action": sender.tag == 1 ? "redo" : "undo"], in: nil, in: .page, completionHandler: nil)
    }

    @objc func findAction(_ sender: NSMenuItem) {
        openFind(replace: sender.tag == 1)
    }

    func openFind(replace: Bool) {
        guard hydrated else { return }
        window?.makeFirstResponder(web)
        web.callAsyncJavaScript("window.ink.find.open(replace); return true", arguments: ["replace": replace],
                                in: nil, in: .page, completionHandler: nil)
    }

    enum ExportFormat: String {
        case markdown, html, pdf

        var fileType: UTType {
            switch self {
            case .markdown: return UTType(filenameExtension: "md") ?? .plainText
            case .html: return .html
            case .pdf: return .pdf
            }
        }
    }

    @objc func exportHTML(_ sender: Any?) { openExport(.html) }
    @objc func exportPDF(_ sender: Any?) { openExport(.pdf) }

    private func openExport(_ format: ExportFormat) {
        guard hydrated else { return }
        web.callAsyncJavaScript("window.ink.openExport(format); return true", arguments: ["format": format.rawValue],
                                in: nil, in: .page, completionHandler: nil)
    }

    private func chooseExport(_ format: ExportFormat, name: String, images: Bool) {
        guard let window, hydrated, window.attachedSheet == nil else { return }
        let panel = NSSavePanel()
        panel.title = "导出文档"
        panel.prompt = "导出"
        panel.canCreateDirectories = true
        panel.allowedContentTypes = [format.fileType]
        panel.directoryURL = model?.fileURL?.deletingLastPathComponent()
        panel.nameFieldStringValue = (name as NSString).lastPathComponent
        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK, let destination = panel.url, let self else { return }
            Task { @MainActor in
                do { try await self.writeExport(to: destination, format: format, images: images) }
                catch { NSApp.presentError(error) }
            }
        }
    }

    func writeExport(to destination: URL, format: ExportFormat, images: Bool) async throws {
        guard hydrated, let model, let window else { throw LeafError.editorUnavailable }
        var base = ""
        if let source = model.fileURL {
            guard !DocumentImages.sameFile(source, destination) else {
                throw NSError(domain: "InkLeaf.Export", code: 1, userInfo: [NSLocalizedDescriptionKey: "请选择其他文件名，以保留 Markdown 原稿。"])
            }
            base = DocumentImages.exportBase(for: source, relativeTo: destination)
        }
        let title = (documentName as NSString).deletingPathExtension
        let result = try await web.callAsyncJavaScript("""
            try { return {text: await window.ink.exportDocument(format,title,images,relativeBase)}; }
            catch (error) { return {error: String(error.message || error)}; }
            """, arguments: ["title": title, "format": format.rawValue, "images": images, "relativeBase": base],
            in: nil, contentWorld: .page)
        guard let value = result as? [String: Any] else { throw LeafError.editorUnavailable }
        if let message = value["error"] as? String {
            throw NSError(domain: "InkLeaf.Export", code: 2, userInfo: [NSLocalizedDescriptionKey: message])
        }
        guard let text = value["text"] as? String else { throw LeafError.editorUnavailable }
        let data: Data
        switch format {
        case .markdown: data = try model.encodedMarkdown(text)
        case .html: data = Data(text.utf8)
        case .pdf: data = try await PDFExportPage().render(text, for: window)
        }
        try data.write(to: destination, options: .atomic)
    }

    private func withImageDocument(_ completion: @escaping (URL?) -> Void) {
        guard hydrated, let model else { completion(nil); return }
        if let file = model.fileURL { completion(file); return }
        imageSaveWaiters.append(completion)
        if imageSaveWaiters.count == 1 {
            model.save(withDelegate: self, didSave: #selector(imageDocumentSaved(_:didSave:contextInfo:)), contextInfo: nil)
        }
    }

    @objc private func imageDocumentSaved(_ document: NSDocument, didSave: Bool, contextInfo: UnsafeMutableRawPointer?) {
        let waiters = imageSaveWaiters
        imageSaveWaiters.removeAll()
        for finish in waiters { finish(didSave ? document.fileURL : nil) }
    }

    private func storeImage(id: String, name: String, data: String) {
        let document = model?.fileURL
        Task { @MainActor in
            let result = await Task.detached(priority: .userInitiated) {
                Result { try DocumentImages.store(dataURL: data, name: name, for: document) }
            }.value
            var args: [String: Any] = ["id": id, "path": NSNull(), "error": NSNull()]
            switch result {
            case .success(let path): args["path"] = path
            case .failure(let error): args["error"] = error.localizedDescription
            }
            web.callAsyncJavaScript("window.ink.imageStored(id, path, error); return true", arguments: args,
                                    in: nil, in: .page, completionHandler: nil)
        }
    }

    private func chooseImage() {
        guard let window, hydrated, window.attachedSheet == nil else { return }
        let panel = NSOpenPanel()
        panel.title = "插入图片"
        panel.prompt = "插入"
        panel.allowedContentTypes = [.image]
        panel.beginSheetModal(for: window) { [weak self] response in
            guard let self, response == .OK, let image = panel.url else { return }
            self.withImageDocument { [weak self] document in
                guard let self, let document else { return }
                Task { @MainActor in
                    do {
                        let path = try await Task.detached(priority: .userInitiated) {
                            try DocumentImages.importFile(image, for: document)
                        }.value
                        self.web.callAsyncJavaScript("window.ink.insertImage(path, alt); return true",
                            arguments: ["path": path, "alt": image.deletingPathExtension().lastPathComponent],
                            in: nil, in: .page, completionHandler: nil)
                    } catch { NSApp.presentError(error) }
                }
            }
        }
    }

    private func follow(_ url: URL) {
        switch url.scheme?.lowercased() {
        case "https", "http", "mailto": NSWorkspace.shared.open(url)
        case "inkdoc", "file":
            let file = URL(fileURLWithPath: url.path)
            let ext = file.pathExtension.lowercased()
            if ["md","markdown","mdown","mkd","mkdn","mdwn"].contains(ext) {
                MarkdownDocument.openFiles([file][...], on: window?.screen, joining: tabGroup)
            } else if ext == "pdf" || UTType(filenameExtension: ext)?.conforms(to: .image) == true {
                NSWorkspace.shared.open(file)
            }
        default: break
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.targetFrame?.isMainFrame == true && url == page {
            decisionHandler(.allow)
        } else {
            if action.navigationType == .linkActivated { follow(url) }
            decisionHandler(.cancel)
        }
    }
}

// Use WebKit's printing layout for real pages, selectable text, and working links.
@MainActor private final class PDFExportPage: NSObject, WKNavigationDelegate {
    private let web: WKWebView
    private var loading: CheckedContinuation<Void, Error>?

    private var printing: CheckedContinuation<Bool, Never>?

    override init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        web = WKWebView(frame: CGRect(x: 0, y: 0, width: 680, height: 960), configuration: config)
        super.init()
        web.navigationDelegate = self
    }

    func render(_ html: String, for window: NSWindow) async throws -> Data {
        try await withCheckedThrowingContinuation { continuation in
            loading = continuation
            web.loadHTMLString(html, baseURL: nil)
        }
        _ = try await web.callAsyncJavaScript("await document.fonts.ready; return true", arguments: [:], in: nil, contentWorld: .page)
        let target = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".pdf")
        defer { try? FileManager.default.removeItem(at: target) }
        let info = NSPrintInfo(dictionary: [.jobSavingURL: target, .headerAndFooter: false])
        info.paperSize = NSSize(width: 595.28, height: 841.89)
        info.leftMargin = 42; info.rightMargin = 42; info.topMargin = 42; info.bottomMargin = 42
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.jobDisposition = .save
        let print = web.printOperation(with: info)
        print.showsPrintPanel = false
        print.showsProgressPanel = false
        // WebKit computes page bounds on its worker while the AppKit run loop handles IPC.
        print.canSpawnSeparateThread = true
        let saved = await withCheckedContinuation { continuation in
            printing = continuation
            print.runModal(for: window, delegate: self, didRun: #selector(didPrint(_:success:context:)), contextInfo: nil)
        }
        guard saved else {
            throw NSError(domain: "InkLeaf.Export", code: 2, userInfo: [NSLocalizedDescriptionKey: "PDF 排版失败，请重新导出。"])
        }
        return try Data(contentsOf: target)
    }

    @objc private func didPrint(_ operation: NSPrintOperation, success: Bool, context: UnsafeMutableRawPointer?) {
        let pending = printing
        printing = nil
        pending?.resume(returning: success)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(.success(())) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(.failure(error)) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(.failure(error)) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish(.failure(LeafError.editorUnavailable)) }
    private func finish(_ result: Result<Void, Error>) {
        let pending = loading
        loading = nil
        pending?.resume(with: result)
    }
}
