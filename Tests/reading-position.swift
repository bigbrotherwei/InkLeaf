import AppKit
import WebKit

extension Verify {
    @MainActor static func checkDiagramOpeningPosition(project: URL) async throws {
        let script = try String(contentsOf: project.appendingPathComponent("Tests/diagram-scroll.js"), encoding: .utf8)
        let resources = project.appendingPathComponent("轻页.app/Contents/Resources")
        for enlarged in [false, true] {
            // Use a freshly opened document so its editable body has never had focus.
            let document = MarkdownDocument()
            let prose = String(repeating: "正文中的阅读记录。\n\n", count: 75)
            let markdown = prose + "```mermaid\nflowchart LR\nA --> B\n```\n\n" + prose
            try document.read(from: Data(markdown.utf8), ofType: "Markdown")
            let window = EditorWindow(document: document, resources: resources, joinOpenDocuments: false)
            document.addWindowController(window)
            defer { document.close() }
            window.window?.setFrameAutosaveName("")
            window.window?.setContentSize(.init(width: 1020, height: 660))
            window.window?.orderBack(nil)
            for _ in 0..<120 {
                if (try? await window.web.evaluateJavaScript("!!window.ink?.ready")) as? Bool == true { break }
                try await Task.sleep(nanoseconds: 30_000_000)
            }
            let result = try await window.web.callAsyncJavaScript("try {" + script + "} catch (e) {return String(e)}",
                arguments: ["enlarged": enlarged], in: nil, contentWorld: .page)
            guard result as? Bool == true else { throw CheckError(message: "图表编辑位置 · " + String(describing: result)) }
        }
    }

    @MainActor static func checkReadingPosition(project: URL) async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let suite = "local.inkleaf.test.reading." + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let resources = project.appendingPathComponent("轻页.app/Contents/Resources")
        let labels = ["表格", "正文"]
        let filler = String(repeating: "本段用于比较窗口变窄后正文重新排版的阅读位置。", count: 7)
        let reference = labels.map { label in
            let preface = (1...35).map { "段落 \($0) " + filler }.joined(separator: "\n\n")
            let rows = (1...65).map { "| 条目 \($0) | 状态 \($0) |" }.joined(separator: "\n")
            let tail = (1...70).map { "后文 \($0)" }.joined(separator: "\n\n")
            return "# \(label)\n\n" + preface + "\n\n| 项目 | 状态 |\n| --- | --- |\n" + rows + "\n\n" + tail
        }
        let urls = labels.map { folder.appendingPathComponent($0 + ".md") }
        for i in labels.indices { try Data(reference[i].utf8).write(to: urls[i]) }
        func open(_ i: Int, width: CGFloat) async throws -> (MarkdownDocument, EditorWindow) {
            let doc = MarkdownDocument()
            doc.fileURL = urls[i]; doc.fileType = "Markdown"
            try doc.read(from: urls[i], ofType: "Markdown")
            let wc = EditorWindow(document: doc, resources: resources, readingDefaults: defaults)
            doc.addWindowController(wc)
            wc.window?.setFrameAutosaveName("")
            wc.window?.setContentSize(.init(width: width, height: 600))
            wc.showWindow(nil)
            for _ in 0..<150 {
                if (try? await wc.web.evaluateJavaScript("window.ink?.ready && !!document.querySelector('.vditor-reset table tbody tr')")) as? Bool == true {
                    return (doc, wc)
                }
                try await Task.sleep(nanoseconds: 30_000_000)
            }
            doc.close()
            throw CheckError(message: "阅读位置测试文档未载入")
        }
        func geometry(_ wc: EditorWindow, file: Int, scroll: Bool) async throws -> [Double] {
            let result = try await wc.web.callAsyncJavaScript("""
            const body = editor.vditor.wysiwyg.element;
            const target = inTable ? body.querySelector('table').rows[36] :
              [...body.querySelectorAll('p')].find(p => p.textContent === '后文 15');
            const edge = body.getBoundingClientRect().top + body.clientTop;
            if (scroll) body.scrollTop += target.getBoundingClientRect().top - edge + 3;
            return [body.scrollTop, target.getBoundingClientRect().top - edge, innerWidth];
            """, arguments: ["inTable":file == 0, "scroll":scroll], in: nil, contentWorld: .page)
            guard let values = result as? [Double], values.count == 3 else { throw CheckError(message: "无法测量阅读位置") }
            return values
        }
        var saved = [[Double]]()
        for i in labels.indices {
            let (doc, wc) = try await open(i, width: 990)
            defer { doc.close() }
            let position = try await geometry(wc, file: i, scroll: true)
            guard position[0] > 1500 && abs(position[1] + 3) <= 1 else { throw CheckError(message: "未滚动到指定阅读目标") }
            saved.append(position)
            // Closing immediately must capture the final position before a scroll debounce fires.
            try await wc.flush()
            guard !doc.isDocumentEdited else { throw CheckError(message: "滚动给文档添加了修改标记") }
        }
        for i in labels.indices.reversed() {
            let (doc, wc) = try await open(i, width: 600)
            defer { doc.close() }
            try await Task.sleep(nanoseconds: 600_000_000)
            let result = try await geometry(wc, file: i, scroll: false)
            guard abs(result[1] - saved[i][1]) <= 3, abs(result[0] - saved[i][0]) > 200,
                  result[2] < saved[i][2] else {
                throw CheckError(message: "重开\(labels[i])没有定位到相同内容：原 \(saved[i])，现 \(result)")
            }
            try await wc.flush()
            guard !doc.isDocumentEdited, doc.text == reference[i], try Data(contentsOf: urls[i]) == Data(reference[i].utf8) else {
                throw CheckError(message: "记忆阅读位置修改了磁盘或内存中的 Markdown")
            }
        }
    }
}
