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

    func start() {
        #if INKLEAF_UPDATES
        guard controller == nil else { return }
        controller = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil)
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
