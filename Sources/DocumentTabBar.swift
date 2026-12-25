import AppKit
import WebKit

private let chromeInk = NSColor(srgbRed: 0.22, green: 0.24, blue: 0.28, alpha: 1)
private let chromeMuted = NSColor(srgbRed: 0.41, green: 0.42, blue: 0.45, alpha: 1)
private let chromeRule = NSColor(srgbRed: 233/255, green: 233/255, blue: 235/255, alpha: 1)
private let chromeBackground = NSColor(white: 0.98, alpha: 1)
private func symbol(_ name: String, size: CGFloat) -> NSImage? {
    NSImage(systemSymbolName: name, accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: size, weight: .regular))
}

final class WorkspaceGroup {
    let id: String
    let name: String
    let color: Int
    var folded = false
    init(id: String = UUID().uuidString, name: String = "新分组", color: Int = 0) {
        self.id = id
        self.name = name
        self.color = color
    }
    var tint: NSColor {
        let hex = [0xff9946,0x679bf1,0x5ab884,0x9975e6,0xe978a2,0xe5b839,0x3eb5c0][color]
        return NSColor(srgbRed:CGFloat(hex >> 16)/255, green:CGFloat((hex >> 8) & 255)/255,
                       blue:CGFloat(hex & 255)/255, alpha:1)
    }
}

@MainActor
final class DocumentTabs {
    private struct Entry { weak var editor: EditorWindow? }
    private var entries: [Entry] = []
    private(set) weak var selected: EditorWindow?
    var members: [EditorWindow] { entries.compactMap(\.editor) }

    init(_ first: EditorWindow) {
        entries = [Entry(editor: first)]
        selected = first
    }

    func assign(id: String, name: String, color: Int, keys: Set<String>) {
        if !id.isEmpty && !members.contains(where:{ $0.workspaceGroup?.id == id }) { return }
        let group = WorkspaceGroup(id:id.isEmpty ? UUID().uuidString : id, name:name, color:color)
        for tab in members {
            if keys.contains(tab.tabID) { tab.workspaceGroup = group }
            else if tab.workspaceGroup?.id == id { tab.workspaceGroup = nil }
        }
        arrange()
    }

    func join(_ source: EditorWindow, to target: EditorWindow) {
        guard source !== target, source.tabGroup === self, target.tabGroup === self else { return }
        let group = target.workspaceGroup ?? WorkspaceGroup()
        group.folded = false
        target.workspaceGroup = group
        source.workspaceGroup = group
        arrange()
    }

    private func arrange() {
        let current = members
        var seen = Set<String>(), ordered = [EditorWindow]()
        for tab in current {
            if let group = tab.workspaceGroup {
                if seen.insert(group.id).inserted { ordered += current.filter { $0.workspaceGroup === group } }
            } else { ordered.append(tab) }
        }
        entries = ordered.map(Entry.init)
        selected?.refreshTabs()
    }

    private func append(_ editor: EditorWindow) {
        entries.removeAll { $0.editor == nil }
        entries.append(Entry(editor: editor))
    }

    func add(_ editor: EditorWindow) {
        append(editor)
        select(editor)
    }

    // Opening a document and bringing a Space to the front are independent.
    // Never order a parked tab's private backing window onto the desktop.
    func open(_ editor: EditorWindow, from source: NSScreen?) {
        guard let host = selected?.window as? DocumentHostWindow else { return }
        if !members.contains(where: { $0 === editor }) { append(editor) }
        if host.attachedSheet != nil {
            selected?.refreshTabs()
            host.afterSheet = { [weak self, weak editor] in
                guard let self, let editor, editor.tabGroup === self,
                      self.members.contains(where: { $0 === editor }) else { return }
                self.open(editor, from: source)
            }
            return
        }
        host.afterSheet = nil
        let raise = host.canRaiseForOpen(from: source)
        if raise && host.isMiniaturized { host.deminiaturize(nil) }
        if selected === editor {
            if raise { host.makeKeyAndOrderFront(nil) }
        } else {
            select(editor, bringForward: raise)
        }
    }

    func select(_ editor: EditorWindow, bringForward: Bool = true) {
        guard let previous = selected, previous !== editor, members.contains(where: { $0 === editor }),
              let host = previous.window as? DocumentHostWindow, host.attachedSheet == nil else { return }
        editor.workspaceGroup?.folded = false
        selected = editor
        CATransaction.begin()
        // WebKit focus handoff and the file proxy icon can both block AppKit.
        // Commit the visible page first. A key event can demand focus sooner.
        CATransaction.setCompletionBlock { [weak editor, weak host] in
            Task { @MainActor in
                guard let editor, let host, host.windowController === editor else { return }
                if bringForward || host.isKeyWindow { host.focusPendingPage() }
                editor.updateRepresentedURL(in: host)
            }
        }
        previous.exchangeWindows(with: editor)
        editor.refreshTabs()
        if bringForward && !host.isKeyWindow { host.makeKeyAndOrderFront(nil) }
        host.pendingFocus = editor.web
        CATransaction.commit()
    }

    func next(after editor: EditorWindow, by step: Int) -> EditorWindow? {
        let all = members
        guard all.count > 1, let index = all.firstIndex(where: { $0 === editor }) else { return nil }
        return all[(index + all.count + step) % all.count]
    }

    func remove(_ editor: EditorWindow) {
        if selected === editor {
            if let neighbor = next(after: editor, by: 1) { select(neighbor) }
            else { selected = nil }
        }
        editor.workspaceGroup = nil
        entries.removeAll { $0.editor == nil || $0.editor === editor }
        selected?.refreshTabs()
    }
}

// Layer order determines what is shown. Only the front web view may receive
// a mouse hit, including when AppKit asks before its next layout pass.
private final class DocumentPages: NSView {
    weak var front: NSView?
    override func hitTest(_ point: NSPoint) -> NSView? {
        let local = convert(point, from: superview)
        guard bounds.contains(local) else { return nil }
        return front?.hitTest(local)
    }
}

final class DocumentHostWindow: NSWindow, NSDraggingDestination {
    let tabBar = DocumentTabBar()
    private let pages = DocumentPages()
    fileprivate weak var pendingFocus: NSView?
    fileprivate var afterSheet: (() -> Void)?

    var displayForOpen: NSScreen? {
        screen ?? NSScreen.screens.first { $0.frame.contains(NSPoint(x: frame.midX, y: frame.midY)) }
    }

    fileprivate func canRaiseForOpen(from source: NSScreen?) -> Bool {
        if NSScreen.screens.count == 1 || ((isVisible || isMiniaturized) && isOnActiveSpace) { return true }
        // macOS switches both displays together when they share Spaces.
        guard NSScreen.screensHaveSeparateSpaces, let source = source ?? DocumentOpenBatch.pointerScreen else { return false }
        return displayForOpen == source
    }

    override func becomeKey() {
        super.becomeKey()
        focusPendingPage()
    }

    @objc private func sheetEnded(_ notification: Notification) {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.attachedSheet == nil else { return }
            self.afterSheet?()
        }
    }

    fileprivate func focusPendingPage() {
        guard let view = pendingFocus else { return }
        pendingFocus = nil
        guard pages.front === view, attachedSheet == nil,
              firstResponder !== view, (firstResponder as? NSView)?.isDescendant(of: view) != true else { return }
        _ = makeFirstResponder(view)
    }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown { focusPendingPage() }
        if event.type == .leftMouseDown,
           event.modifierFlags.intersection([.shift, .command, .option, .control]).isEmpty,
           attachedSheet == nil, let editor = windowController as? EditorWindow, pages.front === editor.web {
            editor.prepareDocumentPress(at: event.locationInWindow, clickCount: event.clickCount)
        }
        super.sendEvent(event)
    }

    func installEditorArea(resources: URL) {
        NotificationCenter.default.addObserver(self, selector: #selector(sheetEnded(_:)),
                                               name: NSWindow.didEndSheetNotification, object: self)
        // Keep the red traffic light distinct from the per-document ⌘W action.
        if let closeButton = standardWindowButton(.closeButton) {
            closeButton.target = NSApp
            closeButton.action = #selector(NSApplication.terminate(_:))
        }
        registerForDraggedTypes([.fileURL])
        let surface = NSView()
        contentView = surface
        tabBar.setBrandIcon(from: resources)
        surface.addSubview(tabBar)
        surface.addSubview(pages)
        pages.wantsLayer = true
        tabBar.translatesAutoresizingMaskIntoConstraints = false
        pages.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            tabBar.topAnchor.constraint(equalTo: surface.topAnchor),
            tabBar.leadingAnchor.constraint(equalTo: surface.leadingAnchor),
            tabBar.trailingAnchor.constraint(equalTo: surface.trailingAnchor),
            tabBar.heightAnchor.constraint(equalToConstant: DocumentTabBar.trafficHeight + DocumentTabBar.rowHeight),
            pages.topAnchor.constraint(equalTo: tabBar.bottomAnchor),
            pages.leadingAnchor.constraint(equalTo: surface.leadingAnchor),
            pages.trailingAnchor.constraint(equalTo: surface.trailingAnchor),
            pages.bottomAnchor.constraint(equalTo: surface.bottomAnchor)
        ])
    }

    func presentPage(_ view: NSView) {
        if view.superview !== pages {
            if let previous = view.superview as? DocumentPages, previous.front === view { previous.front = nil }
            view.removeFromSuperview()
            view.frame = pages.bounds
            view.autoresizingMask = [.width, .height]
            pages.addSubview(view)
        }
        guard pages.front !== view else { return }
        // Preserve the compositor backing of open pages. Hiding or detaching
        // WKWebView can synchronously pause its process and discard its frame.
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        pages.front?.layer?.zPosition = 0
        pages.front?.setAccessibilityHidden(true)
        view.layer?.zPosition = 1
        view.setAccessibilityHidden(false)
        pages.front = view
        CATransaction.commit()
    }

    override func makeFirstResponder(_ responder: NSResponder?) -> Bool {
        // Selecting a tab with the mouse must not move the text insertion point
        // into its header while the destination page is being presented.
        if currentEvent?.type == .leftMouseDown, responder is TabSelectButton { return false }
        if let view = responder as? NSView, let front = pages.front,
           view.isDescendant(of: pages), view !== front, !view.isDescendant(of: front) { return false }
        let accepted = super.makeFirstResponder(responder)
        if accepted, responder is NSView { pendingFocus = nil }
        return accepted
    }

    override func performClose(_ sender: Any?) {
        guard let editor = windowController as? EditorWindow else { super.performClose(sender); return }
        editor.closeTab(sender)
    }

    func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        MarkdownDocument.draggedFiles(from: sender.draggingPasteboard) == nil ? [] : .copy
    }

    func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard let files = MarkdownDocument.draggedFiles(from: sender.draggingPasteboard) else { return false }
        return MarkdownDocument.openDroppedFiles(files, in: self)
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if event.keyCode == 48, flags == [.control] || flags == [.control, .shift],
           let editor = windowController as? EditorWindow,
           let target = editor.tabGroup.next(after: editor, by: flags.contains(.shift) ? -1 : 1) {
            editor.selectTab(target)
            return true
        }
        focusPendingPage()
        return super.performKeyEquivalent(with: event)
    }
}

private final class TabSelectButton: NSButton {
    weak var editor: EditorWindow?
    private weak var tipOwner: EditorWindow?
    private var tipTracking: NSTrackingArea?

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tipTracking { removeTrackingArea(tipTracking) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        tipTracking = area
    }

    override func mouseEntered(with event: NSEvent) {
        guard NSEvent.pressedMouseButtons == 0,
              let editor, let active = editor.tabGroup.selected, active.web.window === window else { return }
        tipOwner = active
        let folder = editor.documentPath.map { (($0 as NSString).deletingLastPathComponent as NSString).abbreviatingWithTildeInPath } ?? ""
        let x = convert(bounds, to: active.web).midX / max(1, active.web.bounds.width)
        active.web.callAsyncJavaScript("window.ink?.tabTip?.(name,folder,x);return true",
            arguments: ["name": editor.documentName, "folder": folder, "x": Double(x)], in: nil, in: .page, completionHandler: nil)
    }

    private func dismissTip() {
        tipOwner?.web.evaluateJavaScript("window.ink?.tabTip?.()")
        tipOwner = nil
    }
    override func mouseExited(with event: NSEvent) { dismissTip() }
    override func viewWillMove(toWindow newWindow: NSWindow?) {
        if newWindow == nil { dismissTip() }
        super.viewWillMove(toWindow: newWindow)
    }
    override var mouseDownCanMoveWindow: Bool { false }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    private var press: NSPoint?
    private weak var dropHost: DocumentHostWindow?
    private var escapeMonitor: Any?

    private func screenPoint(_ event: NSEvent) -> NSPoint? {
        event.window?.convertPoint(toScreen: event.locationInWindow)
    }

    private func windowAt(_ point: NSPoint) -> Int {
        NSWindow.windowNumber(at: point, belowWindowWithWindowNumber: 0)
    }

    private func isDesktop(_ number: Int) -> Bool {
        guard number > 0 else { return true }
        // Finder's desktop background and icons are windows below normal level.
        let info = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(number)) as? [[String: Any]]
        return (info?.first?[kCGWindowLayer as String] as? Int ?? 0) < Int(CGWindowLevelForKey(.normalWindow))
    }

    private func destination(at point: NSPoint) -> DocumentHostWindow? {
        guard let host = NSApp.window(withWindowNumber: windowAt(point)) as? DocumentHostWindow,
              let owner = host.windowController as? EditorWindow, editor?.canMerge(into: owner) == true else { return nil }
        let tabBar = host.tabBar
        let local = tabBar.convert(host.convertPoint(fromScreen: point), from: nil)
        return tabBar.isDropPoint(local) ? host : nil
    }

    private func finishDrag() {
        press = nil
        dropHost?.tabBar.showsDropTarget = false
        dropHost = nil
        if let escapeMonitor {
            NSEvent.removeMonitor(escapeMonitor)
            self.escapeMonitor = nil
            NSCursor.pop()
        }
    }

    override func mouseDown(with event: NSEvent) {
        dismissTip()
        finishDrag()
        press = screenPoint(event)
        _ = sendAction(action, to: target)
    }

    override func mouseDragged(with event: NSEvent) {
        guard let press, let point = screenPoint(event), hypot(point.x - press.x, point.y - press.y) >= 5 else { return }
        if escapeMonitor == nil {
            NSCursor.closedHand.push()
            escapeMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] key in
                guard key.keyCode == 53 else { return key }
                self?.finishDrag()
                return nil
            }
        }
        let target = destination(at: point)
        if target !== dropHost {
            dropHost?.tabBar.showsDropTarget = false
            dropHost = target
            dropHost?.tabBar.showsDropTarget = true
        }
    }

    override func mouseUp(with event: NSEvent) {
        let origin = press, dragged = escapeMonitor != nil
        finishDrag()
        guard dragged, let origin, let point = screenPoint(event), let editor else { return }
        if let host = window as? DocumentHostWindow,
           let target = host.tabBar.dropTarget(at: event.locationInWindow), target !== editor {
            editor.tabGroup.join(editor, to:target)
        } else if let target = destination(at: point)?.windowController as? EditorWindow {
            editor.mergeTab(into: target)
        } else if editor.tabGroup.members.count > 1 {
            let number = windowAt(point)
            let leftSourceStrip = number == window?.windowNumber && abs(point.y - origin.y) > 25
            guard leftSourceStrip || isDesktop(number) else { return }
            editor.detachTab(nil)
            if let detached = editor.window {
                let proposed = NSRect(x: point.x - 270, y: point.y - detached.frame.height + 46,
                                      width: detached.frame.width, height: detached.frame.height)
                let screen = NSScreen.screens.first { $0.frame.contains(point) }
                detached.setFrame(detached.constrainFrameRect(proposed, to: screen), display: true)
            }
        }
    }

}

private final class TabCloseButton: NSButton {
    override var mouseDownCanMoveWindow: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        guard let host = window else { return }
        while let next = host.nextEvent(matching: [.leftMouseUp, .leftMouseDragged]) {
            let inside = bounds.contains(convert(next.locationInWindow, from: nil))
            highlight(inside && next.type == .leftMouseDragged)
            if next.type == .leftMouseUp {
                if inside { _ = sendAction(action, to: target) }
                return
            }
        }
    }
}

private final class DocumentTab: NSView {
    weak var editor: EditorWindow?
    let pick = TabSelectButton()
    let closeButton = TabCloseButton()
    let icon = NSImageView()
    var selected = false { didSet { needsDisplay = true } }
    override var isFlipped: Bool { true }
    override var mouseDownCanMoveWindow: Bool { false }
    var naturalWidth: CGFloat { min(220, max(102, ceil(pick.intrinsicContentSize.width) + 68)) }

    init(editor: EditorWindow) {
        self.editor = editor
        super.init(frame: .zero)
        identifier = .init("documentTab")
        pick.editor = editor
        pick.identifier = .init("tabSelect")
        pick.isBordered = false
        pick.bezelStyle = .regularSquare
        pick.alignment = .left
        pick.cell?.lineBreakMode = .byTruncatingMiddle
        pick.target = self
        pick.action = #selector(choose)
        closeButton.identifier = .init("tabClose")
        closeButton.image = symbol("xmark", size: 10)
        closeButton.imagePosition = .imageOnly
        closeButton.isBordered = false
        closeButton.contentTintColor = chromeMuted
        closeButton.target = editor
        closeButton.action = #selector(EditorWindow.closeTab(_:))
        icon.identifier = .init("tabIcon")
        icon.unregisterDraggedTypes()
        icon.image = symbol("doc.text", size: 13)
        icon.imageScaling = .scaleProportionallyDown
        addSubview(icon); addSubview(pick); addSubview(closeButton)
        let menu = NSMenu()
        for (title, action) in [("在访达中显示", #selector(EditorWindow.revealDocument(_:))),
                                ("加入或编辑分组…", #selector(EditorWindow.editGroup(_:))),
                                ("关闭此文档", #selector(EditorWindow.closeTab(_:)))] {
            let item = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
            item.target = editor
        }
        self.menu = menu; pick.menu = menu
    }
    required init?(coder: NSCoder) { fatalError("Programmatic tab") }

    func update(selected: Bool) {
        guard let editor else { return }
        self.selected = selected
        let name = editor.documentName
        pick.title = name
        pick.font = .systemFont(ofSize: 13, weight: selected ? .medium : .regular)
        pick.contentTintColor = selected ? chromeInk : chromeMuted
        let label = name + (editor.documentIsEdited ? "（未保存）" : "")
        pick.setAccessibilityLabel(label)
        closeButton.setAccessibilityLabel("关闭 " + name)
        closeButton.toolTip = "关闭 " + name
        setAccessibilityLabel(name)
        icon.contentTintColor = selected ? .systemBlue : chromeMuted
        menu?.items.first?.isEnabled = editor.documentPath != nil
        needsLayout = true
    }

    @objc private func choose() { guard let editor else { return }; editor.selectTab(editor) }
    override func mouseDown(with event: NSEvent) { choose() }
    override func layout() {
        super.layout()
        let mid = bounds.midY
        icon.frame = NSRect(x: 11, y: mid - 8, width: 15, height: 16)
        pick.frame = NSRect(x: 32, y: mid - 13, width: max(1, bounds.width - 60), height: 26)
        closeButton.frame = NSRect(x: bounds.width - 27, y: mid - 11, width: 22, height: 22)
    }
    override func draw(_ dirtyRect: NSRect) {
        guard selected, editor?.workspaceGroup == nil else { return }
        let p = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 6, yRadius: 6)
        NSColor.white.setFill(); p.fill()
        NSColor(srgbRed: 220/255, green: 223/255, blue: 228/255, alpha: 1).setStroke()
        p.lineWidth = 1; p.stroke()
    }
}

// One stroke per expanded group. The selected tab interrupts the baseline
// with an open-bottom arch, so adjacent tabs never draw overlapping borders.
private final class DocumentStrip: NSView {
    struct Band: Equatable {
        let start: CGFloat
        var end: CGFloat
        let tint: NSColor
        var active: NSRect?
    }
    var bands: [Band] = [] { didSet { if bands != oldValue { needsDisplay = true } } }
    override var isFlipped: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        let floorY = bounds.maxY - 1
        for band in bands where band.end >= dirtyRect.minX && band.start <= dirtyRect.maxX {
            let path = NSBezierPath()
            path.move(to: NSPoint(x:band.start, y:floorY))
            if let frame = band.active {
                let left = frame.minX + 1, right = frame.maxX - 1
                let top: CGFloat = 1
                path.appendArc(from: .init(x:left, y:floorY), to: .init(x:left, y:top), radius:9)
                path.appendArc(from: .init(x:left, y:top), to: .init(x:right, y:top), radius:12)
                path.appendArc(from: .init(x:right, y:top), to: .init(x:right, y:floorY), radius:12)
                path.appendArc(from: .init(x:right, y:floorY), to: .init(x:band.end, y:floorY), radius:9)
                NSColor.white.setFill()
                path.fill()
            }
            path.line(to: .init(x:band.end, y:floorY))
            path.lineWidth = 2
            path.lineCapStyle = .round
            band.tint.setStroke()
            path.stroke()
        }
    }
}

// Route the first click in an inactive window through to the visible tab.
private final class TabScrollView: NSScrollView {
    override func hitTest(_ point: NSPoint) -> NSView? {
        let local = convert(point, from: superview)
        guard bounds.contains(local), let documentView else { return nil }
        let target = documentView.convert(local, from: self)
        for case let tab as DocumentTab in documentView.subviews where !tab.isHidden && tab.frame.contains(target) {
            let inTab = tab.convert(target, from: documentView)
            if tab.closeButton.frame.contains(inTab) { return tab.closeButton }
            return tab.pick
        }
        return super.hitTest(point)
    }

    override func scrollWheel(with event: NSEvent) {
        guard let doc = documentView, doc.frame.width > contentView.bounds.width else {
            super.scrollWheel(with: event); return
        }
        let dx = event.scrollingDeltaX, dy = event.scrollingDeltaY
        let step = abs(dx) >= abs(dy) ? dx : dy
        let x = min(max(contentView.bounds.origin.x - step * (event.hasPreciseScrollingDeltas ? 1 : 10), 0),
                    doc.frame.width - contentView.bounds.width)
        contentView.scroll(to: NSPoint(x: x, y: 0))
        reflectScrolledClipView(contentView)
    }
}

final class DocumentTabBar: NSView {
    static let trafficHeight: CGFloat = 24
    static let rowHeight: CGFloat = 44
    weak var owner: EditorWindow?
    private let scroll = TabScrollView()
    private weak var lastSelected: DocumentTab?
    private var lastSelectionFrame = NSRect.zero
    private var lastViewportWidth: CGFloat = 0
    private let strip = DocumentStrip()
    private var tabs: [DocumentTab] = []
    private let add = NSButton()
    private let search = NSButton()
    private let openFile = NSButton()
    private let reloadFile = NSButton()
    private var chips: [String:NSButton] = [:]

    func dropTarget(at point: NSPoint) -> EditorWindow? {
        guard scroll.frame.contains(convert(point,from:nil)) else { return nil }
        let p = strip.convert(point,from:nil)
        if let chip = chips.first(where: { $0.value.frame.contains(p) }) {
            return tabs.first { $0.editor?.workspaceGroup?.id == chip.key }?.editor
        }
        return tabs.first { !$0.isHidden && $0.frame.contains(p) }?.editor
    }

    @objc private func fold(_ sender: NSButton) {
        guard let editor = sender.menu?.items.first?.target as? EditorWindow,
              let group = editor.workspaceGroup else { return }
        group.folded.toggle()
        editor.tabGroup.selected?.refreshTabs()
    }
    private let brandIcon = NSImageView()
    private let brandName = NSTextField(labelWithString: "轻页")
    private let outlineToggle = NSButton()
    var outlineRule: Range<CGFloat> = 215..<216 {
        didSet {
            guard oldValue != outlineRule else { return }
            needsLayout = true
            needsDisplay = true
        }
    }
    fileprivate var showsDropTarget = false {
        didSet { if showsDropTarget != oldValue { needsDisplay = true } }
    }

    fileprivate func isDropPoint(_ point: NSPoint) -> Bool {
        bounds.contains(point) && point.y >= Self.trafficHeight && point.x >= brandWidth
    }

    private var brandWidth: CGFloat {
        let desired = outlineRule.isEmpty ? 142 : outlineRule.upperBound
        let scale = window?.backingScaleFactor ?? 1
        return min((desired * scale).rounded() / scale, max(0, bounds.width - 150))
    }
    override var isFlipped: Bool { true }
    override var mouseDownCanMoveWindow: Bool { true }

    init() {
        super.init(frame:.zero)
        identifier = .init("documentTabBar")
        brandIcon.identifier = .init("brandIcon")
        brandIcon.unregisterDraggedTypes()
        brandIcon.imageScaling = .scaleProportionallyUpOrDown
        brandIcon.setAccessibilityElement(false)
        brandName.identifier = .init("brandName")
        brandName.font = .systemFont(ofSize: 19, weight: .semibold)
        brandName.textColor = .init(srgbRed: 38/255, green: 42/255, blue: 52/255, alpha: 1)
        outlineToggle.identifier = .init("outlineToggle")
        outlineToggle.image = symbol("sidebar.left", size: 16)
        outlineToggle.imagePosition = .imageOnly
        outlineToggle.isBordered = false
        outlineToggle.target = self
        outlineToggle.action = #selector(toggleOutline)
        addSubview(brandIcon); addSubview(brandName); addSubview(outlineToggle)
        scroll.automaticallyAdjustsContentInsets = false
        scroll.drawsBackground = false
        scroll.borderType = .noBorder
        scroll.hasHorizontalScroller = false
        scroll.hasVerticalScroller = false
        scroll.verticalScrollElasticity = .none
        scroll.horizontalScrollElasticity = .none
        scroll.documentView = strip
        addSubview(scroll)
        add.identifier = .init("newTab")
        add.image = symbol("plus", size: 14)
        add.imagePosition = .imageOnly
        add.setAccessibilityLabel("新建标签页"); add.toolTip = "新建文档 ⌘N"
        add.isBordered = false; add.contentTintColor = chromeMuted
        add.target = NSDocumentController.shared; add.action = #selector(NSDocumentController.newDocument(_:))
        search.identifier = .init("find")
        search.title = "查找"; search.font = .systemFont(ofSize: 12)
        search.image = symbol("magnifyingglass", size: 13)
        search.imagePosition = .imageLeading
        search.setAccessibilityLabel("在文档中查找"); search.toolTip = "在文档中查找 ⌘F"
        search.isBordered = false; search.contentTintColor = chromeMuted
        search.target = self; search.action = #selector(findDocument)
        openFile.identifier = .init("openDocument")
        openFile.title = "打开"; openFile.font = .systemFont(ofSize: 12)
        openFile.image = symbol("folder", size:13)
        openFile.imagePosition = .imageLeading
        openFile.isBordered = false; openFile.contentTintColor = chromeMuted
        openFile.toolTip = "打开文档 ⌘O"; openFile.setAccessibilityLabel("打开文档")
        openFile.target = NSDocumentController.shared
        openFile.action = #selector(NSDocumentController.openDocument(_:))
        reloadFile.identifier = .init("reloadDocument")
        reloadFile.title = "刷新"; reloadFile.font = .systemFont(ofSize: 12)
        reloadFile.image = symbol("arrow.clockwise", size: 13)
        reloadFile.imagePosition = .imageLeading
        reloadFile.isBordered = false; reloadFile.contentTintColor = chromeMuted
        reloadFile.toolTip = "重新加载原文件 ⌘R"; reloadFile.setAccessibilityLabel("刷新，重新加载原文件")
        reloadFile.target = self; reloadFile.action = #selector(reloadDocument)
        addSubview(add); addSubview(openFile); addSubview(reloadFile); addSubview(search)
    }
    required init?(coder: NSCoder) { fatalError("Programmatic tab bar") }

    func setBrandIcon(from resources: URL) {
        brandIcon.image = NSImage(contentsOf: resources.appendingPathComponent("Web/icons/lightpage.png"))
    }

    @objc private func findDocument() { owner?.openFind(replace:false) }
    @objc private func reloadDocument() { owner?.reloadDocument(nil) }
    @objc private func toggleOutline() { owner?.web.evaluateJavaScript("window.ink?.toggleOutline?.()") }

    func update(_ members: [EditorWindow], selected: EditorWindow?) {
        if tabs.count != members.count || !zip(tabs,members).allSatisfy({ $0.0.editor === $0.1 }) {
            tabs.forEach { $0.removeFromSuperview() }
            tabs = members.map(DocumentTab.init)
            tabs.forEach(strip.addSubview)
        }
        var used = Set<String>()
        for tab in tabs {
            tab.update(selected: tab.editor === selected)
            tab.isHidden = tab.editor?.workspaceGroup?.folded == true
            guard let editor = tab.editor, let group = editor.workspaceGroup,
                  used.insert(group.id).inserted else { continue }
            let chip = chips[group.id] ?? NSButton()
            if chip.superview == nil {
                strip.addSubview(chip)
                chip.identifier = .init("workspaceGroup")
                chip.isBordered = false; chip.wantsLayer = true; chip.layer?.cornerRadius = 7
                chip.target = self; chip.action = #selector(fold(_:))
                chip.cell?.lineBreakMode = .byTruncatingTail
                chips[group.id] = chip
            }
            chip.font = NSFont.systemFont(ofSize:12,weight:.regular)
            chip.layer?.backgroundColor = group.tint.withAlphaComponent(0.28).cgColor
            let count = members.filter { $0.workspaceGroup === group }.count
            let title = group.name + (group.folded ? "  \(count)" : "")
            chip.attributedTitle = NSAttributedString(string:title, attributes:[
                .font:NSFont.systemFont(ofSize:12,weight:.regular),
                .foregroundColor:NSColor(srgbRed:57/255,green:60/255,blue:66/255,alpha:1)])
            chip.toolTip = group.name + " · 单击展开或收起，右键编辑分组"
            let menu = NSMenu()
            menu.addItem(withTitle:"编辑分组…", action:#selector(EditorWindow.editGroup(_:)), keyEquivalent:"").target = editor
            chip.menu = menu
        }
        for key in Set(chips.keys).subtracting(used) { chips.removeValue(forKey:key)?.removeFromSuperview() }
        needsLayout = true
    }

    override func layout() {
        super.layout()
        let tabHeight: CGFloat = 36, yCenter = Self.trafficHeight + Self.rowHeight / 2
        let width = brandWidth, leading = width + 8
        let iconSize: CGFloat = width < 90 ? 24 : 32
        brandIcon.frame = NSRect(x: width < 144 ? 9 : 17, y: yCenter - iconSize / 2, width: iconSize, height: iconSize)
        let titleSize = brandName.intrinsicContentSize
        brandName.frame = NSRect(x: brandIcon.frame.maxX + 7, y: yCenter - titleSize.height / 2, width: titleSize.width, height: titleSize.height)
        outlineToggle.frame = NSRect(x: max(0, width - (width < 160 ? 37 : 44)), y: yCenter - 14.5, width: 29, height: 29)
        brandIcon.isHidden = brandIcon.frame.maxX + 4 > outlineToggle.frame.minX
        brandName.isHidden = brandName.frame.maxX + 6 > outlineToggle.frame.minX
        let expanded = !outlineRule.isEmpty
        outlineToggle.contentTintColor = expanded ? .init(srgbRed: 73/255, green: 103/255, blue: 185/255, alpha: 1) : chromeMuted
        outlineToggle.toolTip = expanded ? "收起文档大纲" : "展开文档大纲"
        outlineToggle.setAccessibilityLabel(outlineToggle.toolTip)
        outlineToggle.setAccessibilityExpanded(expanded)
        let compact = bounds.width - leading < 410
        search.imagePosition = compact ? .imageOnly : .imageLeading
        openFile.imagePosition = compact ? .imageOnly : .imageLeading
        let openWidth: CGFloat = compact ? 30 : 62
        search.frame = NSRect(x:bounds.maxX-openWidth-9, y:yCenter-14, width:openWidth, height:28)
        reloadFile.frame = NSRect(x:search.frame.minX-66, y:yCenter-14, width:62, height:28)
        openFile.frame = NSRect(x:reloadFile.frame.minX-openWidth-4, y:yCenter-14, width:openWidth, height:28)
        let available = max(48, openFile.frame.minX - leading - 44)
        var x: CGFloat = 0
        var selected: DocumentTab?
        let chipWidths = chips.mapValues { min(160, ceil($0.attributedTitle.size().width) + 18) }
        let expandedGroups = Set(tabs.compactMap { $0.isHidden ? nil : $0.editor?.workspaceGroup?.id })
        let chipSpace = chipWidths.values.reduce(CGFloat.zero) { $0 + $1 + 12 } + CGFloat(expandedGroups.count) * 10
        let visibleCount = CGFloat(max(1, tabs.filter { !$0.isHidden }.count))
        let tabLimit = max(110, floor((available - chipSpace) / visibleCount) - 2)
        var drawn = Set<String>()
        var selectedChip: NSButton?
        var bands: [String:DocumentStrip.Band] = [:]
        for (index, tab) in tabs.enumerated() {
            if let group = tab.editor?.workspaceGroup, let chip = chips[group.id] {
                if drawn.insert(group.id).inserted {
                    let w = chipWidths[group.id] ?? 0
                    chip.frame = NSRect(x:x+3,y:(tabHeight-24)/2,width:w,height:24)
                    if !group.folded {
                        bands[group.id] = .init(start:chip.frame.minX+1, end:chip.frame.maxX, tint:group.tint)
                    }
                    x += w + 12
                }
                if tab.isHidden && tab.selected { selectedChip = chip }
            }
            if tab.isHidden { continue }
            let width = min(tab.naturalWidth, tabLimit)
            tab.frame = NSRect(x:x, y:0, width:width, height:tabHeight)
            x += width + 2
            if let group = tab.editor?.workspaceGroup, !group.folded {
                if tab.selected { bands[group.id]?.active = tab.frame }
                if index + 1 == tabs.count || tabs[index + 1].editor?.workspaceGroup !== group {
                    bands[group.id]?.end = tab.frame.maxX + 9
                    x += 10
                }
            }
            if tab.selected { selected = tab }
        }
        strip.bands = bands.values.sorted { $0.start < $1.start }
        let visible = min(available, max(1,x))
        scroll.frame = NSRect(x:leading,y:yCenter - tabHeight/2,width:visible,height:tabHeight)
        strip.frame = NSRect(x:0,y:0,width:max(visible,x),height:tabHeight)
        if let selectedChip, lastSelected != nil { strip.scrollToVisible(selectedChip.frame); lastSelected = nil }
        if let selected, selected !== lastSelected || selected.frame != lastSelectionFrame || visible != lastViewportWidth {
            strip.scrollToVisible(selected.frame)
            lastSelected = selected
            lastSelectionFrame = selected.frame
            lastViewportWidth = visible
        }
        add.frame = NSRect(x:scroll.frame.maxX+3,y:yCenter-14,width:28,height:28)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        needsLayout = true
    }

    override func draw(_ dirtyRect: NSRect) {
        chromeBackground.setFill(); bounds.fill()
        chromeRule.setFill()
        if !outlineRule.isEmpty {
            let border = outlineRule.upperBound - outlineRule.lowerBound
            NSRect(x: brandWidth - border, y: Self.trafficHeight, width: border, height: Self.rowHeight).fill()
        }
        let start = outlineRule.isEmpty ? 0 : brandWidth
        NSRect(x:start,y:bounds.maxY-1,width:bounds.width-start,height:1).fill()
        if showsDropTarget {
            NSColor.controlAccentColor.setFill()
            NSRect(x:brandWidth + 4, y:bounds.maxY - 3, width:bounds.width - brandWidth - 8, height:3).fill()
        }
    }

    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2 { window?.performZoom(nil) }
        else { window?.performDrag(with: event) }
    }
}
