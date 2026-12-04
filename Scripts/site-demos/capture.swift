// Run from the repository root with the four editor source files compiled in.
import AppKit
import WebKit

@main enum CaptureDemos {
    static let folder = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent(".build/site-films")
    static let repository = folder.deletingLastPathComponent().deletingLastPathComponent()
    @MainActor static func main() {
        let application = NSApplication.shared
        application.setActivationPolicy(.accessory)
        application.appearance = NSAppearance(named: .aqua)
        Task { @MainActor in
            do { try await capture(); exit(0) }
            catch { FileHandle.standardError.write(Data("\(error)\n".utf8)); exit(1) }
        }
        application.run()
    }
    @MainActor static func click(in web: WKWebView, at xy: [CGFloat]) async throws {
        guard let window = web.window, let content = window.contentView else { throw CocoaError(.coderInvalidValue) }
        let screen = web.convert(NSPoint(x:xy[0], y:web.isFlipped ? xy[1] : web.bounds.height - xy[1]), to:nil)
        guard let view = content.hitTest(screen) else { throw CocoaError(.coderInvalidValue) }
        for kind: NSEvent.EventType in [.mouseMoved, .leftMouseDown, .leftMouseUp] {
            guard let event = NSEvent.mouseEvent(with:kind, location:screen, modifierFlags:[], timestamp:ProcessInfo.processInfo.systemUptime,
                windowNumber:window.windowNumber, context:nil, eventNumber:1, clickCount:kind == .mouseMoved ? 0 : 1, pressure:kind == .leftMouseDown ? 1 : 0) else { throw CocoaError(.coderInvalidValue) }
            switch kind {
            case .mouseMoved: view.mouseMoved(with:event)
            case .leftMouseDown: view.mouseDown(with:event)
            default: view.mouseUp(with:event)
            }
            try await Task.sleep(nanoseconds:60_000_000)
        }
    }
    @MainActor static func capture() async throws {
        let files = FileManager.default
        let document = MarkdownDocument()
        document.fileURL = folder.appendingPathComponent("轻页功能演示.md")
        try document.read(from: Data("# 海岸步道".utf8), ofType:"Markdown")
        let board = NSPasteboard.withUniqueName()
        let controller = EditorWindow(document: document, resources: repository, codePasteboard: board)
        document.addWindowController(controller)
        controller.showWindow(nil)
        let window = controller.window!, web = controller.web
        window.setFrameAutosaveName("")
        window.setContentSize(.init(width:768,height:610))
        defer { window.orderOut(nil); board.releaseGlobally() }
        for _ in 0..<150 {
            if (try? await web.evaluateJavaScript("!!window.ink?.ready")) as? Bool == true { break }
            try await Task.sleep(nanoseconds:70_000_000)
        }
        let script = try String(contentsOf: repository.appendingPathComponent("Scripts/site-demos/actions.js"), encoding:.utf8)
        _ = try await web.evaluateJavaScript(script)
        for scene in CommandLine.arguments.dropFirst() {
            let count = try await web.callAsyncJavaScript("return await movie.start(scene)", arguments:["scene":scene],in:nil,contentWorld:.page) as! Int
            let destination = folder.appendingPathComponent("frames").appendingPathComponent(scene)
            try files.createDirectory(at:destination, withIntermediateDirectories:true)
            var timeline: [[String:Any]] = []
            for index in 0..<count {
                let parameters = ["index":index] as [String:Any]
                guard let step = try await web.callAsyncJavaScript("return await movie.next(index)",arguments:parameters,in:nil,contentWorld:.page) as? [String:Any],
                      let time = step["time"] as? Double, let top = step["top"] as? CGFloat else { throw CocoaError(.coderReadCorrupt) }
                if step["nativeClick"] as? Bool == true, let coords = step["point"] as? [CGFloat] {
                    try await click(in:web,at:coords)
                }
                let delay = step["wait"] as? Int ?? 110
                try await Task.sleep(nanoseconds:UInt64(delay) * 1_000_000)
                _ = try await web.callAsyncJavaScript("return movie.verify(index)",arguments:parameters,in:nil,contentWorld:.page)
                if scene == "code" && step["nativeClick"] as? Bool == true {
                    guard board.string(forType:.string)?.contains("return steps * stride;") == true else { throw CocoaError(.validationMissingMandatoryProperty) }
                }
                let config = WKSnapshotConfiguration()
                config.rect = CGRect(x:0, y:top, width:768, height:432)
                config.snapshotWidth = 960
                let snapshot = try await web.takeSnapshot(configuration:config)
                guard let tiff = snapshot.tiffRepresentation, let bitmap = NSBitmapImageRep(data:tiff),
                      let png = bitmap.representation(using:.png,properties:[:]) else { throw CocoaError(.fileWriteUnknown) }
                try png.write(to:destination.appendingPathComponent("\(index).png"))
                var cue = step.filter { ["time","click","poster","duration"].contains($0.key) }
                if let xy = step["point"] as? [CGFloat], xy.count == 2 { cue["cursor"] = [xy[0]*1.25,(xy[1]-top)*1.25] }
                else { cue["cursor"] = NSNull() }
                timeline.append(cue)
                print(scene,index,time,cue["cursor"]!); fflush(stdout)
            }
            try JSONSerialization.data(withJSONObject:timeline,options:[.prettyPrinted,.sortedKeys]).write(to:destination.appendingPathComponent("manifest.json"))
        }
    }
}
