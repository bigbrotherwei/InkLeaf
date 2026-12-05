import AppKit

enum LeafError: LocalizedError {
    case invalidEncoding, editorUnavailable
    var errorDescription: String? {
        switch self {
        case .invalidEncoding: return "无法识别文档编码。请用 UTF-8 或带字节顺序标记的 UTF-16 保存后打开。"
        case .editorUnavailable: return "编辑区暂时无法响应，未写入文件。请稍后重试。"
        }
    }
}

@objc(MarkdownDocument)
final class MarkdownDocument: NSDocument {
    private(set) var text = ""
    private var originalText = ""
    private var savedText = ""
    private var originalData = Data()
    private var encoding = String.Encoding.utf8
    private var signature = Data()
    private var newline = "\n"
    weak var editorWindow: EditorWindow?

    override init() {
        super.init()
        hasUndoManager = false
    }

    override class var autosavesInPlace: Bool { false }

    override func makeWindowControllers() {
        let controller = EditorWindow(document: self, resources: Bundle.main.resourceURL!, joinOpenDocuments: true)
        addWindowController(controller)
    }

    override func showWindows() {
        // NSDocument's default implementation may order all of its physical
        // windows front, including the backing window of an inactive tab.
        if let editorWindow { editorWindow.showWindow(self) }
        else { super.showWindows() }
    }

    @MainActor
    static func openFiles(_ urls: ArraySlice<URL>) {
        guard let url = urls.first else { return }
        NSDocumentController.shared.openDocument(withContentsOf: url, display: false) { document, _, error in
            if let error { NSApp.presentError(error) }
            if let document {
                if document.windowControllers.isEmpty { document.makeWindowControllers() }
                document.showWindows()
            }
            openFiles(urls.dropFirst())
        }
    }

    // Only take Finder file drags. A selection inside the editor, a remote
    // link, or a picture must still reach WebKit's original drop handler.
    static func draggedFiles(from pasteboard: NSPasteboard) -> [URL]? {
        guard let items = pasteboard.pasteboardItems, !items.isEmpty else { return nil }
        let extensions: Set<String> = ["md", "markdown", "mdown", "mkd", "mkdn", "mdwn"]
        var files: [URL] = []
        for item in items {
            guard let path = item.string(forType: .fileURL), let url = URL(string: path),
                  url.isFileURL, !url.hasDirectoryPath, extensions.contains(url.pathExtension.lowercased()) else { return nil }
            files.append(url)
        }
        return files
    }

    @MainActor
    static func openDroppedFiles(_ files: [URL], in window: NSWindow?) -> Bool {
        guard window?.attachedSheet == nil,
              files.allSatisfy({ (try? $0.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == false }) else { return false }
        window?.makeKeyAndOrderFront(nil)
        openFiles(files[...])
        return true
    }

    override func read(from data: Data, ofType typeName: String) throws {
        let formats: [(Data, String.Encoding)] = [
            (Data([0xff, 0xfe, 0x00, 0x00]), .utf32LittleEndian),
            (Data([0x00, 0x00, 0xfe, 0xff]), .utf32BigEndian),
            (Data([0xef, 0xbb, 0xbf]), .utf8),
            (Data([0xff, 0xfe]), .utf16LittleEndian),
            (Data([0xfe, 0xff]), .utf16BigEndian)
        ]
        let (prefix, format) = formats.first { data.starts(with: $0.0) } ?? (Data(), .utf8)
        guard let raw = String(data: data.dropFirst(prefix.count), encoding: format),
              !raw.utf8.contains(0) else { throw LeafError.invalidEncoding }
        let firstNewline = raw.first { $0 == "\r\n" || $0 == "\n" || $0 == "\r" }
        newline = firstNewline.map(String.init) ?? "\n"
        encoding = format
        signature = prefix
        text = raw.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        savedText = text
        originalText = text
        originalData = data
        editorWindow?.loadText()
    }

    override func data(ofType typeName: String) throws -> Data {
        if text == originalText { return originalData }
        let normalized = text.replacingOccurrences(of: "\n", with: newline)
        guard let data = normalized.data(using: encoding) else { throw LeafError.invalidEncoding }
        return signature + data
    }

    func accept(_ value: String) {
        guard text != value else { return }
        text = value
        updateChangeCount(value == savedText ? .changeCleared : .changeDone)
    }

    override func save(to url: URL, ofType typeName: String, for saveOperation: NSDocument.SaveOperationType,
                       completionHandler: @escaping (Error?) -> Void) {
        Task { @MainActor in
            do {
                try await editorWindow?.flush()
                let snapshot = text
                super.save(to: url, ofType: typeName, for: saveOperation) { error in
                    if error == nil, [.saveOperation, .saveAsOperation, .autosaveInPlaceOperation].contains(saveOperation) {
                        self.savedText = snapshot
                        self.editorWindow?.refreshLocation()
                        if saveOperation != .autosaveInPlaceOperation && self.text == snapshot {
                            self.editorWindow?.showSavedNotice()
                        }
                    }
                    completionHandler(error)
                }
            } catch { completionHandler(error) }
        }
    }

    override func close() {
        editorWindow?.removeFromTabs()
        super.close()
    }

    override func canClose(withDelegate delegate: Any, shouldClose shouldCloseSelector: Selector?,
                           contextInfo: UnsafeMutableRawPointer?) {
        Task { @MainActor in
            do {
                try await editorWindow?.flush()
                editorWindow?.prepareCloseConfirmation()
                super.canClose(withDelegate: delegate, shouldClose: shouldCloseSelector, contextInfo: contextInfo)
            } catch {
                // The native copy contains changes already acknowledged by WebKit. Let
                // AppKit offer recovery or discard if the renderer has stopped.
                NSApp.presentError(error)
                editorWindow?.prepareCloseConfirmation()
                super.canClose(withDelegate: delegate, shouldClose: shouldCloseSelector, contextInfo: contextInfo)
            }
        }
    }
}
