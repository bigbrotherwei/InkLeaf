import AppKit
#if INKLEAF_UPDATES
import Sparkle
#endif

@MainActor
final class AppUpdater: NSObject, NSMenuItemValidation {
    static let shared = AppUpdater()

    #if INKLEAF_UPDATES
    private var controller: SPUStandardUpdaterController?
    #endif

    private(set) var relaunchBuild: String?
    fileprivate var reviewedSession: UpdateSession?

    func appWillTerminate() {
        guard let build = relaunchBuild else { return }
        let documents = NSDocumentController.shared.documents.compactMap { $0 as? MarkdownDocument }
        let session = documents.isEmpty ? reviewedSession : UpdateDocuments(documents: documents).session(for: build)
        session?.store(in: .standard)
    }
    #if INKLEAF_UPDATES
    private var installingBuild: String?
    #endif

    func start() {
        #if INKLEAF_UPDATES
        guard controller == nil else { return }
        controller = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: self, userDriverDelegate: nil)
        #endif
    }

    var isConfigured: Bool {
        #if INKLEAF_UPDATES
        return controller != nil
        #else
        return false
        #endif
    }

    var canCheckForUpdates: Bool {
        #if INKLEAF_UPDATES
        return controller?.updater.canCheckForUpdates == true
        #else
        return false
        #endif
    }

    var automaticallyChecksForUpdates: Bool {
        get {
            #if INKLEAF_UPDATES
            return controller?.updater.automaticallyChecksForUpdates == true
            #else
            return false
            #endif
        }
        set {
            #if INKLEAF_UPDATES
            controller?.updater.automaticallyChecksForUpdates = newValue
            #endif
        }
    }

    @objc func checkForUpdates(_ sender: Any?) {
        #if INKLEAF_UPDATES
        controller?.checkForUpdates(sender)
        #endif
    }

    @objc func toggleAutomaticChecks(_ sender: NSMenuItem) {
        automaticallyChecksForUpdates.toggle()
        sender.state = automaticallyChecksForUpdates ? .on : .off
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        item.toolTip = isConfigured ? nil : "离线开发版本未连接更新源"
        if item.action == #selector(toggleAutomaticChecks(_:)) {
            item.state = automaticallyChecksForUpdates ? .on : .off
            return isConfigured
        }
        return canCheckForUpdates
    }
}

#if INKLEAF_UPDATES
extension AppUpdater: SPUUpdaterDelegate {
    func updater(_ updater: SPUUpdater, willInstallUpdate item: SUAppcastItem) {
        installingBuild = item.versionString
    }

    func updaterWillRelaunchApplication(_ updater: SPUUpdater) {
        relaunchBuild = installingBuild
        if let build = relaunchBuild {
            let documents = NSDocumentController.shared.documents.compactMap { $0 as? MarkdownDocument }
            reviewedSession = UpdateDocuments(documents: documents).session(for: build)
        }
    }

    func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: Error?) {
        installingBuild = nil
        relaunchBuild = nil
        reviewedSession = nil
    }
}
#endif

// Capture tab order and selection before a save sheet can switch the visible tab.
// Resolve paths after review so a newly saved draft has its final URL.
@MainActor
struct UpdateDocuments {
    private struct OpenGroup {
        let tabs: DocumentTabs
        let selected: MarkdownDocument?
    }
    private let groups: [OpenGroup]

    init(documents: [MarkdownDocument]) {
        var seen = Set<ObjectIdentifier>()
        // Restore the frontmost window last. Parked (background-tab) windows are
        // excluded here; the documents fallback also covers minimized windows.
        let frontToBack = NSApp.orderedWindows.filter { $0.isVisible || $0.isMiniaturized }
            .compactMap { ($0.windowController as? EditorWindow)?.tabGroup }
        let all = frontToBack + documents.compactMap { $0.editorWindow?.tabGroup }
        groups = all.compactMap { group in
            guard seen.insert(ObjectIdentifier(group)).inserted else { return nil }
            return OpenGroup(tabs: group, selected: group.selected?.document as? MarkdownDocument)
        }.reversed()
    }

    func session(for build: String, stillOpen: [MarkdownDocument] = []) -> UpdateSession {
        let initialGroups = Set(groups.map { ObjectIdentifier($0.tabs) })
        let added = UpdateDocuments(documents: stillOpen).groups.filter { !initialGroups.contains(ObjectIdentifier($0.tabs)) }
        let windows = (groups + added).compactMap { group -> UpdateSession.Window? in
            let paths = group.tabs.members.compactMap { $0.documentPath }
            return paths.isEmpty ? nil : .init(paths: paths, selected: group.selected?.fileURL?.path)
        }
        return UpdateSession(build: build, windows: windows)
    }
}

struct UpdateSession: Codable {
    struct Window: Codable {
        let paths: [String]
        let selected: String?
    }
    let build: String
    let windows: [Window]
    private static let key = "update.reopenDocuments.v1"

    func store(in defaults: UserDefaults) {
        if !windows.isEmpty, let data = try? PropertyListEncoder().encode(self) {
            defaults.set(data, forKey: Self.key)
        } else {
            defaults.removeObject(forKey: Self.key)
        }
    }

    static func take(for build: String?, from defaults: UserDefaults = .standard) -> Self? {
        guard let data = defaults.data(forKey: key) else { return nil }
        defaults.removeObject(forKey: key)
        guard let session = try? PropertyListDecoder().decode(Self.self, from: data),
              session.build == build else { return nil }
        return session
    }

    @MainActor func restore() async {
        let controller = NSDocumentController.shared
        var visited = Set<URL>()
        for window in windows {
            var group: DocumentTabs?
            var selected: EditorWindow?
            for path in window.paths {
                let url = URL(fileURLWithPath: path).standardizedFileURL
                guard visited.insert(url.resolvingSymlinksInPath()).inserted,
                      (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
                      let (document, _) = try? await controller.openDocument(withContentsOf: url, display: false),
                      let doc = document as? MarkdownDocument else { continue }
                if doc.windowControllers.isEmpty { doc.makeWindowControllers() }
                guard let editor = doc.editorWindow else { continue }
                editor.showRestoredTab(in: group)
                group = editor.tabGroup
                if path == window.selected { selected = editor }
            }
            if let selected { group?.select(selected) }
        }
    }
}

// Sparkle sends a system quit event, which can enter NSDocumentController
// directly without calling NSApplication.terminate(_:). Preflight every dirty
// tab before closing the first one, including when the user retries after Cancel.
final class UpdateDocumentController: NSDocumentController {
    private var updateDecision: CheckedContinuation<Bool, Never>?
    private var reviewing = false
    private weak var opening: DocumentOpenBatch?

    // AppKit can route Finder opens directly here, bypassing the app delegate.
    // Capture the display before asynchronous reads and window activation.
    override func openDocument(withContentsOf url: URL, display: Bool,
                               completionHandler: @escaping (NSDocument?, Bool, Error?) -> Void) {
        guard display else {
            super.openDocument(withContentsOf: url, display: false, completionHandler: completionHandler)
            return
        }
        let screen = DocumentOpenBatch.pointerScreen
        let batch = opening.flatMap { $0.screen == screen ? $0 : nil } ?? DocumentOpenBatch(on: screen)
        opening = batch
        super.openDocument(withContentsOf: url, display: false) { document, alreadyOpen, error in
            if let document { batch.display(document) }
            completionHandler(document, alreadyOpen, error)
        }
    }

    override func closeAllDocuments(withDelegate delegate: Any?, didCloseAllSelector selector: Selector?,
                                    contextInfo: UnsafeMutableRawPointer?) {
        guard let build = AppUpdater.shared.relaunchBuild else {
            super.closeAllDocuments(withDelegate: delegate, didCloseAllSelector: selector, contextInfo: contextInfo)
            return
        }
        func complete(_ closed: Bool) {
            guard let object = delegate as? NSObject, let selector, let method = object.method(for: selector) else { return }
            typealias Notify = @convention(c) (AnyObject, Selector, NSDocumentController, Bool, UnsafeMutableRawPointer?) -> Void
            unsafeBitCast(method, to: Notify.self)(object, selector, self, closed, contextInfo)
        }
        guard !reviewing else { complete(false); return }
        reviewing = true
        let workspace = UpdateDocuments(documents: documents.compactMap { $0 as? MarkdownDocument })
        Task { @MainActor in
            defer { reviewing = false }
            var reviewed: [ObjectIdentifier: String] = [:]
            do {
                while true {
                    let open = documents.compactMap { $0 as? MarkdownDocument }
                    for document in open { try await document.editorWindow?.flush() }
                    guard let dirty = open.first(where: { $0.isDocumentEdited && reviewed[ObjectIdentifier($0)] != $0.text }) else {
                        guard AppUpdater.shared.relaunchBuild == build else { complete(false); return }
                        AppUpdater.shared.reviewedSession = workspace.session(for: build, stillOpen: open)
                        open.forEach { $0.close() }
                        complete(true)
                        return
                    }
                    let text = dirty.text
                    let canClose = await withCheckedContinuation { decision in
                        updateDecision = decision
                        dirty.canClose(withDelegate: self, shouldClose: #selector(reviewedDocument(_:mayClose:context:)),
                                       contextInfo: nil)
                    }
                    guard canClose else { AppUpdater.shared.reviewedSession = nil; complete(false); return }
                    reviewed[ObjectIdentifier(dirty)] = text
                }
            } catch {
                NSApp.presentError(error)
                complete(false)
            }
        }
    }

    @objc private func reviewedDocument(_ document: NSDocument, mayClose: Bool, context: UnsafeMutableRawPointer?) {
        let decision = updateDecision
        updateDecision = nil
        decision?.resume(returning: mayClose)
    }
}

@objc(InkLeafApplication)
final class InkLeafApplication: NSApplication {
    private var syncingForQuit = false

    // Finish pending WebKit edits before AppKit decides which documents need
    // its Save / Discard / Cancel review, including a Sparkle-requested quit.
    override func terminate(_ sender: Any?) {
        guard !syncingForQuit else { return }
        let documents = NSDocumentController.shared.documents.compactMap { $0 as? MarkdownDocument }
        guard !documents.isEmpty else { super.terminate(sender); return }
        syncingForQuit = true
        Task { @MainActor in
            do {
                for document in documents { try await document.editorWindow?.flush() }
                NSDocumentController.shared.closeAllDocuments(withDelegate: self,
                    didCloseAllSelector: #selector(didReviewDocuments(_:closed:context:)), contextInfo: nil)
            } catch {
                syncingForQuit = false
                presentError(error)
            }
        }
    }

    @objc private func didReviewDocuments(_ controller: NSDocumentController, closed: Bool,
                                          context: UnsafeMutableRawPointer?) {
        syncingForQuit = false
        if closed { super.terminate(nil) }
    }
}
