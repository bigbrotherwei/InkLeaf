import AppKit
import UniformTypeIdentifiers
import ImageIO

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
        try encodedMarkdown(text)
    }

    func encodedMarkdown(_ value: String) throws -> Data {
        if value == originalText { return originalData }
        let normalized = value.replacingOccurrences(of: "\n", with: newline)
        guard let data = normalized.data(using: encoding) else { throw LeafError.invalidEncoding }
        return signature + data
    }

    func accept(_ value: String) {
        guard text != value else { return }
        text = value
        updateChangeCount(value == savedText ? .changeCleared : .changeDone)
    }

    override func prepareSavePanel(_ savePanel: NSSavePanel) -> Bool {
        if editorWindow?.savingForImage == true {
            savePanel.message = "先保存 Markdown 文档，图片将使用相对路径插入。"
        }
        return super.prepareSavePanel(savePanel)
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

// Local image paths returned to the editor are raw filesystem paths. The web
// editor encodes them exactly once when writing the Markdown destination.
enum DocumentImages {
    private static let extensions = ["image/png": "png", "image/jpeg": "jpg", "image/gif": "gif",
                                    "image/webp": "webp", "image/svg+xml": "svg", "image/avif": "avif",
                                    "image/bmp": "bmp"]

    private static func failure(_ message: String) -> NSError {
        NSError(domain: "InkLeaf.Images", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }

    static func sameFile(_ lhs: URL, _ rhs: URL) -> Bool {
        let left = lhs.standardizedFileURL.resolvingSymlinksInPath(), right = rhs.standardizedFileURL.resolvingSymlinksInPath()
        if left == right { return true }
        var a = stat(), b = stat()
        return stat(left.path, &a) == 0 && stat(right.path, &b) == 0 && a.st_dev == b.st_dev && a.st_ino == b.st_ino
    }

    static func exportBase(for source: URL, relativeTo destination: URL) -> String {
        let sourceDir = source.deletingLastPathComponent().standardizedFileURL.resolvingSymlinksInPath().pathComponents
        let destinationDir = destination.deletingLastPathComponent().standardizedFileURL.resolvingSymlinksInPath().pathComponents
        let common = zip(sourceDir, destinationDir).prefix { $0 == $1 }.count
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let components = Array(repeating: "..", count: destinationDir.count - common) +
            sourceDir.dropFirst(common).map { $0.addingPercentEncoding(withAllowedCharacters: allowed) ?? $0 }
        return components.isEmpty ? "" : components.joined(separator: "/") + "/"
    }

    static func importFile(_ image: URL, for document: URL) throws -> String {
        let base = document.deletingLastPathComponent().standardizedFileURL.resolvingSymlinksInPath()
        let file = image.standardizedFileURL.resolvingSymlinksInPath()
        guard let type = UTType(filenameExtension: file.pathExtension), type.conforms(to: .image) else {
            throw failure("请选择图片文件。")
        }
        guard let mime = type.preferredMIMEType, let ext = extensions[mime] else {
            // Finder also offers system image formats such as HEIC and TIFF.
            // Keep the selected original and give all three editors a readable image.
            let original = try Data(contentsOf: image, options: .mappedIfSafe)
            return try write(pngCopy(original), name: image.lastPathComponent, ext: "png", for: document)
        }
        let baseParts = base.pathComponents, fileParts = file.pathComponents
        if fileParts.starts(with: baseParts) {
            return fileParts.dropFirst(baseParts.count).joined(separator: "/")
        }
        return try write(Data(contentsOf: image, options: .mappedIfSafe), name: image.lastPathComponent,
                         ext: ext, for: document)
    }

    static func store(dataURL: String, name: String, for document: URL?) throws -> String {
        guard let document else { throw failure("请先保存文档，再插入本地图片。") }
        guard dataURL.hasPrefix("data:"), let comma = dataURL.firstIndex(of: ",") else { throw failure("无法读取图片。") }
        let header = dataURL[dataURL.index(dataURL.startIndex, offsetBy: 5)..<comma].lowercased()
        guard header.hasPrefix("image/"), header.hasSuffix(";base64"),
              let bytes = Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...])), !bytes.isEmpty
        else { throw failure("图片格式无效或暂不支持。") }
        if let ext = extensions[String(header.dropLast(7))] {
            return try write(bytes, name: name, ext: ext, for: document)
        }
        return try write(pngCopy(bytes), name: name, ext: "png", for: document)
    }

    private static func pngCopy(_ data: Data) throws -> Data {
        let output = NSMutableData()
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              CGImageSourceGetCount(source) > 0,
              let destination = CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil)
        else { throw failure("无法读取这种图片格式。") }
        CGImageDestinationAddImageFromSource(destination, source, 0, nil)
        guard CGImageDestinationFinalize(destination) else { throw failure("无法将这张图片保存为 PNG。") }
        return output as Data
    }

    private static func write(_ data: Data, name: String, ext: String, for document: URL) throws -> String {
        let folderName = document.deletingPathExtension().lastPathComponent + ".assets"
        let folder = document.deletingLastPathComponent().appendingPathComponent(folderName, isDirectory: true)
        if mkdir(folder.path, 0o755) != 0 && errno != EEXIST { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        // Keep the directory fixed for the duration of the write, including if a
        // symlink with the same name already exists or the directory is renamed.
        let dir = open(folder.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard dir >= 0 else { throw failure("无法打开文档的图片目录。请选择可写入的普通文件夹。") }
        defer { close(dir) }
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_ "))
        let stem = (name as NSString).lastPathComponent as NSString
        let words = stem.deletingPathExtension.components(separatedBy: allowed.inverted).filter { !$0.isEmpty }
        let clean = String(words.joined(separator: "-").prefix(32)).trimmingCharacters(in: .whitespaces)
        let filename = (clean.isEmpty ? "image" : clean) + "-" + UUID().uuidString + "." + ext
        let fd = openat(dir, filename, O_CREAT | O_EXCL | O_NOFOLLOW | O_WRONLY | O_CLOEXEC, 0o644)
        guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        do {
            try handle.write(contentsOf: data)
            try handle.close()
        } catch {
            unlinkat(dir, filename, 0)
            throw error
        }
        return folderName + "/" + filename
    }
}
