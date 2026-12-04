import AppKit
import CoreGraphics

private struct CheckError: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

@main
enum VerifyFinderOpen {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            do {
                try await run()
                print("PASS · Finder 同时打开三份 Markdown 后只有一扇可见文档窗口")
                exit(0)
            } catch {
                print("FAIL ·", (error as? CheckError)?.message ?? error.localizedDescription)
                exit(1)
            }
        }
        app.run()
        exit(1)
    }

    // Layer, owner and bounds are available without screen-recording or Accessibility access.
    static func documentWindows(of pid: pid_t) -> [CGWindowID] {
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                 kCGNullWindowID) as? [[String: Any]] ?? []
        return windows.compactMap { window in
            guard window[kCGWindowOwnerPID as String] as? pid_t == pid,
                  window[kCGWindowLayer as String] as? Int == 0,
                  let bounds = window[kCGWindowBounds as String] as? [String: NSNumber],
                  let width = bounds["Width"], let height = bounds["Height"],
                  width.doubleValue > 350, height.doubleValue > 200 else { return nil }
            return window[kCGWindowNumber as String] as? CGWindowID
        }
    }

    @MainActor static func run() async throws {
        let project = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let target = project.appendingPathComponent("轻页.app").resolvingSymlinksInPath()
        guard let bundleID = Bundle(url: target)?.bundleIdentifier else { throw CheckError("未找到轻页应用") }
        let existing = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let files = try ["读写锁设计笔记", "快速上手", "实现备注"].map { name in
            let url = folder.appendingPathComponent(name + ".md")
            try Data(("# " + name + "\n").utf8).write(to: url)
            return url
        }
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        config.addsToRecentItems = false
        config.activates = false
        config.arguments = ["-ApplePersistenceIgnoreState", "YES"]
        let launched = try await NSWorkspace.shared.open(files, withApplicationAt: target, configuration: config)
        guard launched.bundleURL?.resolvingSymlinksInPath().path == target.path,
              !existing.contains(where: { $0.processIdentifier == launched.processIdentifier }) else {
            throw CheckError("未取得独立的测试应用实例")
        }
        defer { _ = launched.terminate() }

        var prior: [CGWindowID] = [], stable = 0
        for _ in 0..<100 {
            if launched.isTerminated { throw CheckError("发行应用提前退出") }
            let visible = documentWindows(of: launched.processIdentifier)
            stable = visible.count == 1 && visible == prior ? stable + 1 : 0
            if stable >= 18 { return }
            prior = visible
            try await Task.sleep(nanoseconds: 150_000_000)
        }
        throw CheckError("同时打开三份文件后可见文档窗口数为 \(prior.count)，窗口编号 \(prior)")
    }
}
