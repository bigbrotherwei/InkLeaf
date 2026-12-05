import AppKit
import WebKit

extension Verify {
    @MainActor static func checkCodeConversion(in wc: EditorWindow, document: MarkdownDocument, file: URL, project: URL,
                                              copyMacro: (String) async throws -> Void) async throws {
        let web = wc.web
        guard let window = wc.window else { throw CheckError(message: "无法打开代码段测试窗口") }
        let script = try String(contentsOf: project.appendingPathComponent("Tests/code-conversion.js"), encoding: .utf8)
        @discardableResult
        func phase(_ name: String, _ sample: String) async throws -> String {
            let value = try await web.callAsyncJavaScript("try {" + script + "} catch (e) {return String(e)}",
                arguments: ["phase": name, "sample": sample], in: nil, contentWorld: .page)
            guard let expected = (value as? [String: String])?["expected"] else {
                throw CheckError(message: "选区转代码 " + sample + " / " + name + " " + String(describing: value))
            }
            return expected
        }
        for sample in ["inline", "macro", "fence"] {
            try await phase("select", sample)
            if sample == "fence" {
                for kind: NSEvent.EventType in [.keyDown, .keyUp] {
                    guard let event = NSEvent.keyEvent(with: kind, location: .zero, modifierFlags: [.command],
                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                        context: nil, characters: "u", charactersIgnoringModifiers: "u", isARepeat: false, keyCode: 32),
                          let receiver = window.firstResponder else { throw CheckError(message: "无法发送 ⌘U") }
                    if kind == .keyDown { receiver.keyDown(with: event) } else { receiver.keyUp(with: event) }
                }
            } else {
                guard let point = try await web.evaluateJavaScript("""
                (() => { const r = document.querySelector('.vditor-toolbar button[data-type=code]').getBoundingClientRect();
                  return [r.left + r.width/2, r.top + r.height/2]; })()
                """) as? [CGFloat], point.count == 2 else { throw CheckError(message: "找不到代码段按钮") }
                try mouse(.mouseMoved, in: web, at: point)
                let receiver = try await deliveredMouse(.leftMouseDown, in: web, at: point)
                _ = try await deliveredMouse(.leftMouseUp, in: web, at: point, capturedBy: receiver)
            }
            try await phase("converted", sample)
            try await phase("history", sample)
            try await document.save(to: file, ofType: "Markdown", for: .saveOperation)
            _ = try await web.evaluateJavaScript("window.ink.load('清空窗口，准备从磁盘重新载入'); true")
            try document.read(from: file, ofType: "Markdown")
            let expected = try await phase("reopened", sample)
            if sample == "macro" { try await copyMacro(expected) }
            if sample == "fence" { try await phase("edit", sample) }
        }
    }
}
