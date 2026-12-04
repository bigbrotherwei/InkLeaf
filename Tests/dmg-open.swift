import AppKit
import Darwin

// Reading a unique relative image verifies the copied app rendered the supplied
// document. Use the local test volume; the application needs no network access.
@main
enum DMGOpen {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        Task { @MainActor in
            do { try await verify(); exit(0) }
            catch { fputs("DMG opening test failed: \(error)\n", stderr); exit(1) }
        }
        app.run()
    }

    @MainActor static func verify() async throws {
        let bundle = URL(fileURLWithPath: CommandLine.arguments[1]).resolvingSymlinksInPath()
        let folder = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
        guard let identifier = Bundle(url: bundle)?.bundleIdentifier else { throw Failure("应用标识无效") }
        let existing = NSRunningApplication.runningApplications(withBundleIdentifier: identifier).map(\.processIdentifier)
        let image = folder.appendingPathComponent(UUID().uuidString + ".svg")
        let svg = #"<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6"/></svg>"#
        try Data(svg.utf8).write(to: image)
        let oldAccess = 1_000_000_000
        var times = Array(repeating: timeval(tv_sec: oldAccess, tv_usec: 0), count: 2)
        guard utimes(image.path, &times) == 0 else { throw Failure("无法记录测试图片的访问时间") }
        func rendered() -> Bool {
            var info = stat()
            return lstat(image.path, &info) == 0 && info.st_atimespec.tv_sec > oldAccess
        }
        let file = folder.appendingPathComponent("轻页安装验证.md")
        let sample = """
        # 安装验证

        | 文档 | 状态 |
        | --- | --- |
        | 安装示例 | 已打开 |

        ```swift
        let ready = true
        ```

        ![安装验证图片](\(image.lastPathComponent))
        """
        try Data(sample.utf8).write(to: file)
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        config.addsToRecentItems = false
        config.activates = false
        config.arguments = ["-ApplePersistenceIgnoreState", "YES"]
        config.environment = ["CFFIXED_USER_HOME": folder.path]
        let instance = try await NSWorkspace.shared.open([file], withApplicationAt: bundle, configuration: config)
        guard instance.bundleURL?.resolvingSymlinksInPath().path == bundle.path,
              !existing.contains(instance.processIdentifier) else { throw Failure("测试程序未从复制的路径启动") }
        for _ in 0..<150 {
            if instance.isTerminated { throw Failure("测试程序提前退出") }
            if rendered() { break }
            try await Task.sleep(nanoseconds: 100000000)
        }
        // The instance and path above were checked before any quit request.
        _ = instance.terminate()
        for _ in 0..<50 where !instance.isTerminated { try await Task.sleep(nanoseconds: 100000000) }
        if !instance.isTerminated {
            _ = instance.forceTerminate()
            for _ in 0..<30 where !instance.isTerminated { try await Task.sleep(nanoseconds: 100000000) }
        }
        guard instance.isTerminated else { throw Failure("测试副本未退出") }
        guard rendered() else { throw Failure("文档未加载其专用测试图片") }
        print("PASS · 从镜像复制的轻页已打开并渲染独立 Markdown 样本")
    }
    struct Failure: Error, CustomStringConvertible {
        let description: String
        init(_ message: String) { description = message }
    }
}
