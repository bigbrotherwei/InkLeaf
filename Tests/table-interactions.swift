import AppKit
import WebKit

// Deliver real AppKit input to the test window. JS positions the caret or locates
// the visible control, and verifies WebKit received a trusted event.
@MainActor
private final class TableInput: NSObject, WKScriptMessageHandlerWithReply {
    weak var web: WKWebView?
    private var dragReceiver: NSView?

    init(web: WKWebView) { self.web = web }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let web, let window = web.window else { replyHandler(nil, "无法定位表格测试窗口"); return }
        Task { @MainActor in
            do {
                try await deliver(message.body, in: web, window: window)
                replyHandler(true, nil)
            } catch { replyHandler(nil, error.localizedDescription) }
        }
    }

    private func click(in web: WKWebView, at point: [CGFloat], times: Int = 1) async throws {
        try Verify.mouse(.mouseMoved, in: web, at: point)
        for count in 1...times {
            let pressed = try await Verify.deliveredMouse(.leftMouseDown, in: web, at: point, clickCount: count)
            _ = try await Verify.deliveredMouse(.leftMouseUp, in: web, at: point, capturedBy: pressed, clickCount: count)
        }
    }

    private func deliver(_ message: Any, in web: WKWebView, window: NSWindow) async throws {
        if let drag = message as? [String: [CGFloat]], let (phase, point) = drag.first, point.count == 2 {
            switch phase {
            case "doubleClick":
                try await click(in: web, at: point, times: 2)
            case "down":
                try Verify.mouse(.mouseMoved, in: web, at: point)
                dragReceiver = try await Verify.deliveredMouse(.leftMouseDown, in: web, at: point)
            case "move", "up":
                guard let receiver = dragReceiver else { throw CheckError(message: "拖动尚未按下") }
                _ = try await Verify.deliveredMouse(phase == "up" ? .leftMouseUp : .leftMouseDragged, in: web, at: point, capturedBy: receiver)
                if phase == "up" { dragReceiver = nil }
            default: throw CheckError(message: "未知鼠标操作")
            }
        } else if let point = message as? [CGFloat], point.count == 2 {
            try await click(in: web, at: point)
        } else {
            let keys: [String: (String, UInt16, NSEvent.ModifierFlags)] = [
                "ArrowUp": ("\u{f700}", 126, [.function, .numericPad]), "ArrowDown": ("\u{f701}", 125, [.function, .numericPad]),
                "Shift+ArrowDown": ("\u{f701}", 125, [.shift, .function, .numericPad]),
                "Backspace": ("\u{7f}", 51, []), "Delete": ("\u{f728}", 117, [.function]), "Escape": ("\u{1b}", 53, []),
            ]
            guard let name = message as? String, let (character, keyCode, flags) = keys[name] else {
                throw CheckError(message: "未知键盘操作")
            }
            for kind: NSEvent.EventType in [.keyDown, .keyUp] {
                guard let event = NSEvent.keyEvent(with: kind, location: .zero, modifierFlags: flags,
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                    context: nil, characters: character, charactersIgnoringModifiers: character,
                    isARepeat: false, keyCode: keyCode), let receiver = window.firstResponder else {
                    throw CheckError(message: "无法发送原生按键")
                }
                if kind == .keyDown { receiver.keyDown(with: event) } else { receiver.keyUp(with: event) }
            }
        }
    }
}

extension Verify {
    @MainActor static func checkTableInteractions(in web: WKWebView, project: URL) async throws {
        // A prior resize test or a restored 600px window can put the simulated
        // mouse release outside the window. Keep all five drag targets visible.
        guard let window = web.window else { throw CheckError(message: "没有表格测试窗口") }
        let originalFrame = window.frame
        defer { window.setFrame(originalFrame, display: true) }
        if web.bounds.width < 1100 {
            window.setContentSize(NSSize(width: 1120, height: 740))
            try await Task.sleep(nanoseconds: 150_000_000)
        }
        let controller = web.configuration.userContentController, name = "tableTestInput"
        controller.addScriptMessageHandler(TableInput(web: web), contentWorld: .page, name: name)
        defer { controller.removeScriptMessageHandler(forName: name, contentWorld: .page) }
        web.window?.makeFirstResponder(web)
        for name in ["table-interactions", "table-rectangle", "grid-operations", "table-freeze"] {
            let script = try String(contentsOf: project.appendingPathComponent("Tests/" + name + ".js"), encoding: .utf8)
            let result = try await web.callAsyncJavaScript("try {" + script + "} catch (error) {return String(error)}",
                                                          arguments: [:], in: nil, contentWorld: .page)
            guard result as? Bool == true else { throw CheckError(message: name + " · " + String(describing: result)) }
        }
    }
}
