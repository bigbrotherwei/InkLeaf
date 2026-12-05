import AppKit
import WebKit

extension Verify {
    @MainActor static func checkSaveNotice(in wc: EditorWindow, document: MarkdownDocument, file: URL) async throws {
        guard let window = wc.window else { throw CheckError(message: "未找到保存测试窗口") }
        let web = wc.web
        try await checkWindowChrome(in: wc, file: file)
        document.fileType = "Markdown"
        window.makeFirstResponder(web)
        let ready = try await web.evaluateJavaScript("""
        (() => {
          window.ink.load('保存测试');
          const body = editor.vditor.wysiwyg.element, node = body.querySelector('p').firstChild;
          body.focus(); getSelection().collapse(node, node.length);
          return document.execCommand('insertText', false, '成功');
        })()
        """)
        guard ready as? Bool == true else { throw CheckError(message: "保存测试未能输入文字") }
        func pressSave() throws {
            for type: NSEvent.EventType in [.keyDown, .keyUp] {
                guard let receiver = window.firstResponder, let event = NSEvent.keyEvent(with: type,
                    location: .zero, modifierFlags: .control, timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: window.windowNumber, context: nil, characters: "s", charactersIgnoringModifiers: "s",
                    isARepeat: false, keyCode: 1) else { throw CheckError(message: "无法发送 Ctrl+S") }
                if type == .keyDown { receiver.keyDown(with: event) } else { receiver.keyUp(with: event) }
            }
        }
        func waitForNotice(_ visible: Bool) async throws {
            for _ in 0..<100 {
                let result = try await web.evaluateJavaScript("!!document.querySelector('#saved-notice:not([hidden])')")
                if result as? Bool == visible { return }
                try await Task.sleep(nanoseconds: 30_000_000)
            }
            throw CheckError(message: visible ? "实际保存后没有出现提示" : "右上角保存提示未自动消失")
        }
        for _ in 0..<2 {
            try pressSave()
            try await waitForNotice(true)
            let correct = try await web.evaluateJavaScript("""
            (() => {
              const notice = document.querySelector('#saved-notice'), rect = notice.getBoundingClientRect();
              return notice.textContent === '已保存' && document.querySelector('#status').textContent === '已保存' &&
                rect.width < 110 && rect.height < 36 &&
                innerWidth - rect.right <= 16 && rect.top < 120 && document.activeElement === editor.vditor.wysiwyg.element;
            })()
            """)
            let reopened = MarkdownDocument()
            try reopened.read(from: file, ofType: "Markdown")
            guard correct as? Bool == true, reopened.text.trimmingCharacters(in: .whitespacesAndNewlines) == "保存测试成功" else {
                throw CheckError(message: "保存提示的位置、焦点或实际文件内容错误")
            }
            try await waitForNotice(false)
        }
        _ = try await web.evaluateJavaScript("document.execCommand('insertText', false, '新增的修改')")
        try await wc.flush()
        do {
            try await document.save(to: file.appendingPathComponent("不能写入.md"), ofType: "Markdown", for: .saveAsOperation)
            throw CheckError(message: "无效路径意外保存成功")
        } catch let error as CheckError { throw error } catch {
            try await waitForNotice(false)
        }
    }
    @MainActor static func checkWindowChrome(in wc: EditorWindow, file: URL) async throws {
        guard let window = wc.window else { throw CheckError(message: "未找到顶栏测试窗口") }
        let web = wc.web
        func expect(_ expression: String, _ failure: String) async throws {
            for _ in 0..<70 {
                if try await web.evaluateJavaScript(expression) as? Bool == true { return }
                try await Task.sleep(nanoseconds: 30_000_000)
            }
            throw CheckError(message: failure)
        }
        let displayedName = try await web.evaluateJavaScript("document.querySelector('#document-name').textContent")
        guard displayedName as? String == file.lastPathComponent else { throw CheckError(message: "状态栏没有显示当前文件名") }
        func findControl(_ view: NSView) -> NSButton? {
            if view.identifier?.rawValue == "find" { return view as? NSButton }
            return view.subviews.lazy.compactMap(findControl).first
        }
        guard let root = window.contentView, let find = findControl(root), !find.visibleRect.isEmpty else {
            throw CheckError(message: "顶栏缺少查找入口")
        }
        find.performClick(nil)
        try await expect("!document.querySelector('#document-find').hidden", "顶栏查找按钮没有打开文内查找")
        _ = try await web.evaluateJavaScript("document.querySelector('#document-find [data-find=close]').click()")
        for (action, target) in [("zoomIn", 110), ("zoomOut", 100), ("zoomIn", 110), ("zoomReset", 100)] {
            let center = try await web.callAsyncJavaScript("""
            const r = document.querySelector('[data-zoom="' + name + '"]').getBoundingClientRect();
            return [r.left + r.width / 2, r.top + r.height / 2];
            """, arguments: ["name": action], in: nil, contentWorld: .page)
            guard let coordinates = center as? [CGFloat] else { throw CheckError(message: "未取得缩放按钮位置") }
            let point = coordinates.map { $0 * web.pageZoom }
            let receiver = try await deliveredMouse(.leftMouseDown, in: web, at: point)
            _ = try await deliveredMouse(.leftMouseUp, in: web, at: point, capturedBy: receiver)
            try await expect("document.querySelector('[data-zoom=zoomReset]').textContent === '\(target)%'", "缩放百分比没有随按钮更新")
            guard Int((web.pageZoom * 100).rounded()) == target else { throw CheckError(message: "缩放未应用到真实编辑器") }
        }
    }

}
