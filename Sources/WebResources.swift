import WebKit
import UniformTypeIdentifiers

final class WebResources: NSObject, WKURLSchemeHandler {
    let root: URL
    static let pageName = ".inkleaf-editor.html"
    private let io = DispatchQueue(label: "local.inkleaf.resources", qos: .userInitiated, attributes: .concurrent)
    private var active = Set<ObjectIdentifier>()

    init(_ resources: URL) { root = resources }

    static func pageURL(for file: URL?) -> URL {
        var components = URLComponents()
        components.scheme = "inkdoc"
        components.host = "local"
        let folder = file?.deletingLastPathComponent() ?? URL(fileURLWithPath: "/", isDirectory: true)
        components.path = folder.appendingPathComponent(pageName).path
        return components.url!
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        let key = ObjectIdentifier(task)
        active.insert(key)
        let root = self.root
        let documentDirectory = webView.url?.deletingLastPathComponent()
        io.async {
            let result = Result { try Self.resource(for: url, root: root, documentDirectory: documentDirectory) }
            DispatchQueue.main.async {
                guard self.active.remove(key) != nil else { return }
                switch result {
                case .success(let (data, mime)):
                    let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
                        "Content-Type": mime, "X-Content-Type-Options": "nosniff",
                        "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store"
                    ])!
                    task.didReceive(response)
                    task.didReceive(data)
                    task.didFinish()
                case .failure(let error): task.didFailWithError(error)
                }
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) { active.remove(ObjectIdentifier(task)) }

    // Only an explicit relative image request may move the export base.
    private static func parentImage(_ request: String, from directory: URL) throws -> URL {
        let parts = request.components(separatedBy: "/")
        guard parts.count > 1, let up = Int(parts[0]), up > 0, String(up) == parts[0],
              up < directory.pathComponents.count else { throw URLError(.badURL) }
        var file = directory.standardizedFileURL
        for _ in 0..<up { file.deleteLastPathComponent() }
        for part in parts.dropFirst() {
            guard !part.isEmpty, part != ".", part != "..", !part.contains("\\"), !part.utf8.contains(0)
            else { throw URLError(.badURL) }
            file.appendPathComponent(part)
            guard try file.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false
            else { throw URLError(.noPermissionsToReadFile) }
        }
        guard try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
        else { throw URLError(.fileDoesNotExist) }
        return file
    }

    private static func resource(for url: URL, root: URL, documentDirectory: URL?) throws -> (Data, String) {
        let file: URL
        let mime: String
        if url.scheme == "inkui", url.host == "bundle" {
            let base = root.standardizedFileURL.resolvingSymlinksInPath()
            file = base.appendingPathComponent(url.path).standardizedFileURL.resolvingSymlinksInPath()
            guard file.path.hasPrefix(base.path + "/") else { throw URLError(.noPermissionsToReadFile) }
            let types = ["js":"text/javascript", "css":"text/css", "woff":"font/woff", "woff2":"font/woff2",
                         "ttf":"font/ttf", "svg":"image/svg+xml", "png":"image/png", "gif":"image/gif"]
            guard let type = types[file.pathExtension.lowercased()] else { throw URLError(.unsupportedURL) }
            mime = type
            // Source checkouts use the original files. Decode packaged assets
            // on the resource queue, without writing an unpacked copy to disk.
            if ["js", "css"].contains(file.pathExtension), !FileManager.default.fileExists(atPath: file.path) {
                for ext in ["lzfse", "lzma"] {
                    let packed = file.appendingPathExtension(ext).resolvingSymlinksInPath()
                    guard packed.path.hasPrefix(base.path + "/Web/") ||
                          packed.path.hasPrefix(base.path + "/Vendor/") else { throw URLError(.noPermissionsToReadFile) }
                    guard FileManager.default.fileExists(atPath:packed.path) else { continue }
                    let data = try NSData(contentsOf:packed, options:.mappedIfSafe)
                    return (try data.decompressed(using:ext == "lzma" ? .lzma : .lzfse) as Data, mime)
                }
            }
        } else if url.scheme == "inkdoc", url.host == "local" {
            if url.lastPathComponent == pageName {
                file = root.appendingPathComponent("Web/index.html")
                mime = "text/html; charset=utf-8"
            } else {
                let prefix = documentDirectory?.appendingPathComponent(".inkleaf-relative").path
                if let prefix, let directory = documentDirectory, url.path.hasPrefix(prefix + "/") {
                    file = try parentImage(String(url.path.dropFirst(prefix.count + 1)),
                                           from: URL(fileURLWithPath: directory.path, isDirectory: true))
                } else {
                    file = URL(fileURLWithPath: url.path).standardizedFileURL.resolvingSymlinksInPath()
                    if URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains(where: { $0.name == "inkleaf-export-image" }) == true {
                        guard let directory = documentDirectory, directory.path != "/" else { throw URLError(.noPermissionsToReadFile) }
                        let base = URL(fileURLWithPath: directory.path).standardizedFileURL.resolvingSymlinksInPath()
                        guard file.path.hasPrefix(base.path + "/") else { throw URLError(.noPermissionsToReadFile) }
                    }
                }
                guard let type = UTType(filenameExtension: file.pathExtension), type.conforms(to: .image),
                      let mediaType = type.preferredMIMEType else { throw URLError(.unsupportedURL) }
                mime = mediaType
            }
        } else { throw URLError(.unsupportedURL) }
        return (try Data(contentsOf: file, options: .mappedIfSafe), mime)
    }
}
