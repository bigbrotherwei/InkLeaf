import AppKit
import WebKit

struct CheckError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

@main
enum Verify {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            do {
                try await withTestMouse { try await run() }
                print("PASS · 代码语言与编辑高亮、图表连线、文字颜色、表格多选与填色、保存快捷键与提示、Markdown 回读及原有编辑操作")
                exit(0)
            } catch {
                print("FAIL · \(error.localizedDescription)")
                exit(1)
            }
        }
        // Use the AppKit event loop for native windows and WebKit IPC throughout
        // the suite. The async-main queue can drain before a new web view is ready.
        app.run()
        print("FAIL · 编辑器测试事件循环提前退出")
        exit(1)
    }

    @MainActor static func run() async throws {
        NSApp.appearance = NSAppearance(named: .darkAqua)
        let project = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        guard let bundle = Bundle(url: project.appendingPathComponent("轻页.app")),
              bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String == "轻页",
              let iconName = bundle.object(forInfoDictionaryKey: "CFBundleIconFile") as? String,
              let icon = bundle.url(forResource: iconName, withExtension: "icns"),
              NSImage(contentsOf: icon)?.isValid == true else {
            throw CheckError(message: "轻页应用名称或图标资源有误")
        }
        let scratch = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: scratch) }
        let file = scratch.appendingPathComponent("中文 测试.md")
        let picture = scratch.appendingPathComponent("图 片.png")
        let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1sAAAAASUVORK5CYII="
        try Data(base64Encoded: png)!.write(to: picture)
        let samples = ["if (ready) {\n    print(\"<& 中文>\")\n\n    return 42\n}", "echo one\n  echo two"]
        let md = """
        # 样稿

        ```swift
        \(samples[0])
        ```

        ```
        \(samples[1])
        ```

        | 项目 | 状态 |
        | :--- | ---: |
        | 旧值 | 好 |

        ![样图](图%20片.png)

        [链接](https://example.org)

        - [x] 完成事项

        > 引用

        正文有 **粗体**、`代码`、~~删除~~ 和脚注[^1]。

        [^1]: 注释内容

        $$ 
        x^2
        $$

        ```mermaid
        graph LR
          A --> B
        ```
        """.replacingOccurrences(of: "$$ ", with: "$$")
        func check(_ value: Bool, _ message: String) throws {
            if !value { throw CheckError(message: message) }
        }
        var bytes = Data([0xef, 0xbb, 0xbf])
        bytes.append(Data(md.replacingOccurrences(of: "\n", with: "\r\n").utf8))
        try bytes.write(to: file)
        let doc = MarkdownDocument()
        doc.fileURL = file
        try doc.read(from: bytes, ofType: "Markdown")
        let codePasteboard = NSPasteboard.withUniqueName()
        defer { codePasteboard.releaseGlobally() }
        let wc = EditorWindow(document: doc, resources: bundle.resourceURL!, codePasteboard: codePasteboard)
        doc.addWindowController(wc)
        wc.showWindow(nil)
        func js(_ script: String) async throws -> Any? {
            try await wc.web.evaluateJavaScript(script)
        }
        func runEditorChecks(_ name: String) async throws {
            let script = try String(contentsOf: project.appendingPathComponent("Tests/\(name).js"), encoding: .utf8)
            let result = try await wc.web.callAsyncJavaScript("try { " + script + " } catch (error) { return String(error) }",
                                                              arguments: [:], in: nil, contentWorld: .page)
            if let failure = result as? String { throw CheckError(message: failure) }
            try check(result as? Bool == true, "\(name) 测试未完成")
        }
        func eventually(_ condition: String, _ message: String) async throws {
            for _ in 0..<160 {
                if (try? await js(condition)) as? Bool == true { return }
                try await Task.sleep(nanoseconds: 100_000_000)
            }
            let detail = try? await js("document.body?.innerText.slice(0,300)")
            throw CheckError(message: message + " " + String(describing: detail))
        }
        try await eventually("window.ink?.ready === true", "编辑器未就绪")
        try check(wc.window?.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .aqua,
                  "系统为深色时，文档窗口应保持浅色")
        let lightEditor = try await js("""
        getComputedStyle(document.documentElement).colorScheme === 'light' &&
        getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 255)' &&
        editor.vditor.options.theme === 'classic' && editor.vditor.options.preview.theme.current === 'light' &&
        editor.vditor.options.preview.hljs.style === 'github'
        """)
        try check(lightEditor as? Bool == true, "编辑器和语法高亮应使用浅色主题")
        try await eventually("!!document.querySelector('.vditor-wysiwyg .vditor-copy')", "没有显示代码块")
        try check(try await js("!document.querySelector('#source,#reading,#reader')") as? Bool == true, "窗口中仍有独立源码/阅读页面")
        try check(wc.window?.toolbar == nil && wc.window?.tabbingMode == .disallowed,
                  "标题栏仍包含系统工具栏或重复的系统标签栏")
        for index in [0, 1, 1] {
            try await checkCodeCopy(in: wc.web, index: index, expected: samples[index], pasteboard: codePasteboard)
            let sourcesHidden = try await js("Array.from(document.querySelectorAll('.vditor-wysiwyg__pre')).every(pre => !pre.getClientRects().length)")
            try check(sourcesHidden as? Bool == true, "点击复制后代码块重复显示")
        }
        try await wc.flush()
        try await doc.save(to: file, ofType: "Markdown", for: .saveOperation)
        try check(try Data(contentsOf: file) == bytes, "复制后保存的 Markdown 内容发生变化")
        try await checkToolbar(in: wc.web)
        try await checkTooltips(in: wc.web)
        try check(try doc.data(ofType: "Markdown") == bytes, "未修改的文件字节发生变化")
        let rich = "document.querySelector('.vditor-wysiwyg [contenteditable=true]')"
        try await eventually("!!\(rich)?.querySelector('h1') && !!\(rich)?.querySelector('td')", "正文没有显示标题或表格")
        try await eventually("\(rich).querySelector('img[alt=样图]')?.naturalWidth === 1", "同目录图片未载入")
        _ = try await js("""
        (() => {
          const body = \(rich);
          body.focus();
          body.dispatchEvent(new KeyboardEvent('keydown', {key: 'o', code: 'KeyO', metaKey: true, bubbles: true, cancelable: true}));
          return true;
        })()
        """)
        try check(try await js("!!\(rich).querySelector('h1')") as? Bool == true, "⌘O 改写了当前段落")
        try check(try await js("window.ink.snapshot()") as? String == md, "仅打开导致源码变化")
        _ = try await js("""
        (() => {
          const cell = \(rich).querySelector('tbody td') || \(rich).querySelector('td');
          cell.focus();
          const range = document.createRange();
          range.selectNodeContents(cell);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
          document.execCommand('insertText', false, '新值');
          return true;
        })()
        """)
        try await eventually("window.ink.snapshot().includes('新值')", "单元格编辑未写入 Markdown")
        try await wc.flush()
        try await doc.save(to: file, ofType: "Markdown", for: .saveOperation)
        let reopened = MarkdownDocument()
        try reopened.read(from: file, ofType: "Markdown")
        try check(reopened.text.contains("新值") && !reopened.text.contains("旧值"), "存盘后重新打开丢失修改")
        for marker in ["图%20片.png", "https://example.org", "[^1]", "mermaid", "x^2"] {
            try check(reopened.text.contains(marker), "正文编辑丢失 \(marker)")
        }
        try await eventually("!!\(rich).querySelector('.katex') && !!\(rich).querySelector('svg[id^=mermaid]')", "正文页不能直接阅读公式或图表")
        let literal = "---\ntitle: 原样\n---\n\n::: custom\n内容  \n:::\n"
        _ = try await wc.web.callAsyncJavaScript("window.ink.load(value); return true", arguments: ["value": literal], in: nil, contentWorld: .page)
        try check(try await js("window.ink.snapshot()") as? String == literal, "打开含未知 Markdown 扩展的文档后原文变化")
        try await wc.flush()
        let output = try doc.data(ofType: "Markdown")
        try check(output.starts(with: [0xef, 0xbb, 0xbf]) && String(decoding: output, as: UTF8.self).contains("\r\n"), "编码或换行风格丢失")
        for pair: (String.Encoding, [UInt8]) in [(.utf16LittleEndian, [255,254]), (.utf16BigEndian, [254,255])] {
            let original = Data(pair.1) + "标题\r正文".data(using: pair.0)!
            try reopened.read(from: original, ofType: "Markdown")
            try check(try reopened.data(ofType: "Markdown") == original, "UTF-16 原样保存失败")
        }
        try await runEditorChecks("media")
        try await runEditorChecks("media-transfer")
        try await wc.flush()
        try await doc.save(to: file, ofType: "Markdown", for: .saveOperation)
        try reopened.read(from: file, ofType: "Markdown")
        try check(!reopened.text.contains("data:image/") && reopened.text.contains(".assets/") && reopened.text.contains("width=\"120\"") &&
                  reopened.text.contains("目标段落"),
                  "保存到磁盘后丢失相对图片路径或自定义宽度")
        try await checkHeadingDrag(in: wc.web)
        try await runEditorChecks("paragraph-styles")
        try await wc.flush()
        try await doc.save(to: file, ofType: "Markdown", for: .saveOperation)
        try reopened.read(from: file, ofType: "Markdown")
        try check(reopened.text.contains("## 2.4 **萤火虫**图鉴"), "重新打开文件后标题级别或粗体丢失")
        try await runEditorChecks("outline")
        try await checkOutlineClicks(in: wc)
        let line = "PaletteRibbon " + String(repeating: "blue = hue + tint; ", count: 24) + "// 行尾"
        let code = line + "\n\t缩进<&>\n\n    原结尾"
        let newTail = " + 修改后的末尾"
        let fencedCode = """
        用 `blend()` 混合颜色。

        > 收集纸上的水彩。

        | 主题 | 材料 | 张数 |
        | --- | :---: | ---: |
        | 调色练习 | paper | 18 |

        ```text
        \(code)
        ```

        """
        let layoutChecks = try String(contentsOf: project.appendingPathComponent("Tests/code-layout.js"), encoding: .utf8)
        for phase in ["正文", "编辑", "离开代码块"] {
            let result = try await wc.web.callAsyncJavaScript("try { " + layoutChecks + " } catch (error) { return String(error) }",
                arguments: ["phase": phase, "markdown": fencedCode, "newTail": newTail], in: nil, contentWorld: .page)
            if let failure = result as? String { throw CheckError(message: failure) }
            try check(result as? Bool == true, "\(phase)代码布局检查未完成")
            let expected = phase == "正文" ? code : code + newTail
            try await checkCodeCopy(in: wc.web, index: 0, expected: expected, pasteboard: codePasteboard)
        }
        try await doc.save(to: file, ofType: "Markdown", for: .saveOperation)
        try reopened.read(from: file, ofType: "Markdown")
        try check(reopened.text.contains("```text\n" + code + newTail + "\n```"), "保存后代码块的长行、缩进、空行或末尾编辑丢失")
        try await checkCodeConversion(in: wc, document: doc, file: file, project: project) { expected in
            try await checkCodeCopy(in: wc.web, index: 0, expected: expected, pasteboard: codePasteboard)
        }
        try await runEditorChecks("code-language")
        try await checkCodeHighlight(in: wc.web, project: project)
        try await checkCodeSelection(in: wc, document: doc, file: file)
        try await checkTableResize(window: wc, document: doc, file: file)
        try await checkTableDelete(in: wc.web)
        try await checkTableInteractions(in: wc.web, project: project)
        try await checkResponsiveLines(in: wc, document: doc, file: file, project: project)
        try await runEditorChecks("table-colors")
        try await runEditorChecks("text-color")
        try await runEditorChecks("color-presets")
        try await runEditorChecks("diagram")
        try await checkDiagramOpeningPosition(project: project)
        try await runEditorChecks("slash-menu")
        try await runEditorChecks("link-panel")
        try await checkNativeSlashInput(in: wc)
        try await runEditorChecks("table-format")
        try await runEditorChecks("formatting-roundtrip")
        try await doc.save(to: file, ofType: "Markdown", for: .saveOperation)
        try reopened.read(from: file, ofType: "Markdown")
        let styledFile = reopened.text
        for part in ["修改", "<span style=\"color:#245db5\">已处理</span>", "inkleaf-table-fills: 1.1=#dce9ff", "inkleaf-table-widths: 180,200"] {
            try check(styledFile.contains(part), "带字色、列宽和底色的表格写入文件后缺少 " + part)
        }
        _ = try await wc.web.callAsyncJavaScript("window.ink.load(value); return true", arguments: ["value": styledFile], in: nil, contentWorld: .page)
        try check(try await js("""
        (() => {
          const cell = editor.vditor.wysiwyg.element.querySelector("tbody tr").cells[1];
          const text = cell.querySelector("strong [data-ink-color]");
          return text?.textContent === "已处理" && getComputedStyle(text).color === 'rgb(36, 93, 181)' &&
            getComputedStyle(cell).backgroundColor === 'rgb(220, 233, 255)' && cell.dataset.inkWidth === '200';
        })()
        """) as? Bool == true, "着色的表格从磁盘重开后显示不正确")
        try await checkSaveNotice(in: wc, document: doc, file: file)
        try await checkDocumentWidth(in: wc, project: project)
        try await runEditorChecks("offline-resources")
        try await runEditorChecks("document-find")
        try await runEditorChecks("reading-tools")
        try await checkReadingPosition(project: project)
        _ = try await js(String(contentsOf: project.appendingPathComponent("Tests/desktop-parity.js"), encoding: .utf8))
        try await eventually("window.desktopParity != null", "跨平台文档对照超时")
        let parity = try await js("window.desktopParity") as? [String: Bool]
        try check(parity?.isEmpty == false && parity?.values.allSatisfy { $0 } == true, "跨平台文档对照未通过")
        wc.window?.orderOut(nil)
    }

    @MainActor static func checkOutlineClicks(in wc: EditorWindow) async throws {
        guard let window = wc.window else { throw CheckError(message: "未找到大纲测试窗口") }
        let web = wc.web, originalFrame = window.frame
        defer { window.setFrame(originalFrame, display: true) }
        guard let host = window as? DocumentHostWindow,
              let toggle = host.tabBar.subviews.compactMap({ $0 as? NSButton }).first(where: { $0.identifier?.rawValue == "outlineToggle" }) else {
            throw CheckError(message: "找不到原生大纲开关")
        }
        let button = "document.querySelector('button[data-type=outline]')"
        let visible = "!!document.getElementById('document-outline').getClientRects().length"
        let before = try await web.evaluateJavaScript("window.ink.snapshot()") as? String
        func checkPaint(at x: CGFloat, in host: DocumentHostWindow) async throws {
            let nativeRect = CGRect(x: floor(x) - 4, y: host.tabBar.bounds.maxY - 22, width: 8, height: 4)
            guard let native = host.tabBar.bitmapImageRepForCachingDisplay(in: nativeRect) else {
                throw CheckError(message: "无法读取原生标题栏的描边")
            }
            host.tabBar.cacheDisplay(in: nativeRect, to: native)
            let config = WKSnapshotConfiguration()
            config.rect = CGRect(x: nativeRect.minX, y: 18, width: nativeRect.width, height: nativeRect.height)
            let image = try await web.takeSnapshot(configuration: config)
            guard let data = image.tiffRepresentation, let toolbar = NSBitmapImageRep(data: data) else {
                throw CheckError(message: "无法读取网页工具栏的描边")
            }
            func stroke(_ bitmap: NSBitmapImageRep) -> [Int] {
                let red = (0..<bitmap.pixelsWide).map {
                    bitmap.colorAt(x: $0, y: bitmap.pixelsHigh / 2)?.usingColorSpace(.deviceRGB)?.redComponent ?? 1
                }
                guard let darkest = red.min(), let brightest = red.max(), brightest - darkest > 0.03 else { return [] }
                return red.indices.filter { red[$0] < darkest + 0.007 }
            }
            let actual = stroke(native), expected = stroke(toolbar)
            guard !actual.isEmpty, actual == expected else {
                throw CheckError(message: "标题和工具栏描边占据不同像素：\(actual) / \(expected)")
            }
        }
        func checkEdges(expanded: Bool, inspectPaint: Bool = false) async throws {
            guard let host = window as? DocumentHostWindow,
                  let strip = host.tabBar.subviews.compactMap({ $0 as? NSScrollView }).first?.documentView,
                  let firstTab = strip.subviews.first else {
                throw CheckError(message: "无法测量首个文档标签或窗口控件")
            }
            let script = """
            (() => {
              const rect = s => document.querySelector(s).getBoundingClientRect();
              const sidebar = rect('#document-outline'), title = rect('.vditor-toolbar > .vditor-outline__title');
              const article = rect('.vditor-wysiwyg'), toolbar = rect('.vditor-toolbar'), divider = rect('#outline-divider');
              return [sidebar.right, title.right, article.left, (divider.left + divider.right)/2,
                      sidebar.top, toolbar.bottom, article.top, sidebar.bottom, article.bottom,
                      parseFloat(getComputedStyle(document.querySelector('#document-outline')).borderRightWidth)];
            })()
            """
            var detail = ""
            for _ in 0..<35 {
                guard let edges = try await web.evaluateJavaScript(script) as? [CGFloat], edges.count == 10 else { break }
                host.contentView?.layoutSubtreeIfNeeded()
                let start = firstTab.convert(firstTab.bounds, to: web).minX
                let zoom = web.pageZoom, tolerance = 1 / host.backingScaleFactor + 0.01
                if expanded {
                    let boundary = host.tabBar.outlineRule.upperBound
                    let aligned = edges.prefix(4).allSatisfy { abs(boundary - $0 * zoom) <= tolerance }
                    guard start >= boundary - tolerance, start - boundary <= 10 + tolerance else {
                        detail = "首标签起点 \(start)，大纲边界 \(boundary)"
                        try await Task.sleep(nanoseconds: 20_000_000)
                        continue
                    }
                    if edges[0] > 0, aligned, abs(edges[4] - edges[5]) * zoom <= tolerance,
                       abs(edges[4] - edges[6]) * zoom <= tolerance, abs(edges[7] - edges[8]) * zoom <= tolerance {
                        if inspectPaint { try await checkPaint(at: edges[0] * zoom, in: host) }
                        return
                    }
                } else if edges[0] == 0, edges[2] == 0, host.tabBar.outlineRule.isEmpty, start >= toggle.convert(toggle.bounds, to: web).maxX { return }
                detail = "标签 x=\(start)，网页边界 \(edges)，缩放 \(zoom)"
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            throw CheckError(message: "标题栏、工具栏和正文大纲边界未对齐。\(detail)")
        }
        for width in [1000, 580] {
            window.setContentSize(.init(width: width, height: 650))
            for _ in 0..<50 {
                if try await web.evaluateJavaScript("innerWidth") as? Int == width { break }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            guard try await web.evaluateJavaScript("innerWidth") as? Int == width else {
                throw CheckError(message: "大纲测试窗口宽度没有生效")
            }
            var testedDrag = false
            for _ in 0..<4 {
                let shown = try await web.evaluateJavaScript(visible) as? Bool == true
                let box = toggle.convert(toggle.bounds, to: nil), point = NSPoint(x: box.midX, y: box.midY)
                guard !toggle.isHiddenOrHasHiddenAncestor, toggle.isEnabled,
                      window.contentView?.superview?.hitTest(point) === toggle else {
                    throw CheckError(message: "文档窗口无法命中原生大纲开关")
                }
                func event(_ type: NSEvent.EventType) throws -> NSEvent {
                    guard let result = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                        context: nil, eventNumber: 0, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0)
                    else { throw CheckError(message: "无法生成大纲开关点击事件") }
                    return result
                }
                NSApp.postEvent(try event(.leftMouseUp), atStart: true)
                window.sendEvent(try event(.leftMouseDown))
                // Repeated rendering can briefly show the panel then hide it again.
                try await Task.sleep(nanoseconds: 200_000_000)
                let expected = !shown
                let consistent = "(\(visible)) === \(expected) && \(button).getAttribute('aria-expanded') === '\(expected)'"
                guard try await web.evaluateJavaScript(consistent) as? Bool == true else {
                    throw CheckError(message: "\(width) 点窗口实际点击大纲未能\(expected ? "展开" : "收起")")
                }
                try await checkEdges(expanded: expected)
                if expected && !testedDrag {
                    testedDrag = true
                    let geometry = """
                    (() => {
                      const grip = document.getElementById('outline-divider'), rect = grip.getBoundingClientRect();
                      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
                      if (document.elementFromPoint(x,y) !== grip) return [];
                      return [x, y, document.getElementById('document-outline').getBoundingClientRect().width,
                        editor.vditor.wysiwyg.element.clientWidth, Number(grip.getAttribute('aria-valuemax'))];
                    })()
                    """
                    guard let start = try await web.evaluateJavaScript(geometry) as? [CGFloat], start.count == 5,
                          start[2] <= start[4] + 1, start[2] < start[3] else {
                        throw CheckError(message: "大纲分隔线被遮挡或超出了当前窗口的宽度限制")
                    }
                    let delta: CGFloat = start[2] + 48 <= start[4] ? 48 : -48
                    let hit = try mouse(.leftMouseDown, in: web, at: [start[0], start[1]])
                    let end = [start[0] + delta, start[1]]
                    try mouse(.leftMouseDragged, in: web, at: end, capturedBy: hit)
                    try await Task.sleep(nanoseconds: 70_000_000)
                    let moved = try await web.evaluateJavaScript(geometry) as? [CGFloat]
                    try mouse(.leftMouseUp, in: web, at: end, capturedBy: hit)
                    guard let moved, moved.count == 5, abs(moved[2] - start[2] - delta) < 2,
                          abs(moved[3] - start[3] + delta) < 2 else {
                        throw CheckError(message: "拖动大纲分隔线时大纲和正文宽度未实时更新")
                    }
                    try await checkEdges(expanded: true, inspectPaint: true)
                }
            }
        }
        let wasExpanded = try await web.evaluateJavaScript(visible) as? Bool == true
        if !wasExpanded { _ = try await web.evaluateJavaScript(button + ".click()") }
        defer { wc.receive(["type": "zoomReset"]) }
        for _ in 0..<5 { wc.receive(["type": "zoomOut"]) }
        _ = try await web.evaluateJavaScript("document.getElementById('outline-divider').dispatchEvent(new KeyboardEvent('keydown',{key:'Home'}))")
        try await checkEdges(expanded: true)
        wc.receive(["type": "zoomReset"])
        wc.receive(["type": "zoomIn"])
        wc.receive(["type": "zoomIn"])
        _ = try await web.evaluateJavaScript("document.getElementById('outline-divider').dispatchEvent(new KeyboardEvent('keydown',{key:'End'}))")
        try await checkEdges(expanded: true)
        if !wasExpanded { _ = try await web.evaluateJavaScript(button + ".click()") }
        guard before == (try await web.evaluateJavaScript("window.ink.snapshot()") as? String) else {
            throw CheckError(message: "反复开关大纲修改了正文")
        }
    }

    @MainActor static func checkResponsiveLines(in wc: EditorWindow, document doc: MarkdownDocument, file: URL,
                                                project: URL) async throws {
        guard let window = wc.window else { throw CheckError(message: "未找到正文折行测试窗口") }
        let originalFrame = window.frame
        defer { window.setFrame(originalFrame, display: true) }
        let script = try String(contentsOf: project.appendingPathComponent("Tests/responsive-lines.js"), encoding: .utf8)
        func page(_ phase: String) async throws -> Any? {
            do {
                return try await wc.web.callAsyncJavaScript(script, arguments: ["phase": phase], in: nil, contentWorld: .page)
            } catch {
                let detail = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription
                throw CheckError(message: "正文折行（\(phase)）\(detail)")
            }
        }
        func bytes(_ markdown: String) -> Data {
            Data([0xef,0xbb,0xbf]) + Data(markdown.replacingOccurrences(of:"\n", with:"\r\n").utf8)
        }
        guard let source = try await page("fixture") as? String else { throw CheckError(message: "未生成正文折行测试样稿") }
        try doc.read(from: bytes(source), ofType: "Markdown")
        // loadText is asynchronous. Wait for the actual document before measuring its glyphs.
        for _ in 0..<100 {
            if (try await wc.web.evaluateJavaScript("window.ink.snapshot()") as? String) == source { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        guard let canonical = try await wc.web.evaluateJavaScript("editor.getValue()") as? String,
              canonical.contains("正文终点") else { throw CheckError(message: "正文折行测试未载入") }
        for width in [1250,560,1250,560] {
            window.setContentSize(.init(width:width,height:650))
            for _ in 0..<100 {
                if try await wc.web.evaluateJavaScript("innerWidth") as? Int == width { break }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            guard try await wc.web.evaluateJavaScript("innerWidth") as? Int == width,
                  try await page(width == 560 ? "narrow" : "wide") as? Bool == true,
                  try await wc.web.evaluateJavaScript("window.ink.snapshot()") as? String == source else {
                throw CheckError(message: "\(width) 点窗口显示或 Markdown 内容有误")
            }
        }
        try await doc.save(to: file, ofType: "Markdown", for: .saveOperation)
        guard try Data(contentsOf:file) == bytes(source) else { throw CheckError(message: "仅调整窗口后文件字节发生变化") }
        guard try await page("edit") as? Bool == true else { throw CheckError(message: "窄窗口折行段落无法编辑") }
        try await doc.save(to: file, ofType: "Markdown", for: .saveOperation)
        let expected = canonical.replacingOccurrences(of:"正文终点", with:"正文终点续写")
        guard try Data(contentsOf:file) == bytes(expected) else { throw CheckError(message: "窄窗口编辑保存时引入了额外改动或换行") }
        try doc.read(from: file, ofType:"Markdown")
        for _ in 0..<100 {
            if try await wc.web.evaluateJavaScript("window.ink.snapshot()") as? String == expected,
               try await page("reopened") as? Bool == true { return }
            try await Task.sleep(nanoseconds:20_000_000)
        }
        throw CheckError(message:"折行文档重新打开后遗漏文字或格式")
    }

    @MainActor static func checkDocumentWidth(in wc: EditorWindow, project: URL) async throws {
        guard let window = wc.window else { throw CheckError(message: "未找到排版测试窗口") }
        let script = try String(contentsOf: project.appendingPathComponent("Tests/document-width.js"), encoding: .utf8)
        for width in [570, 600, 1000, 1400] {
            window.setContentSize(.init(width: width, height: 700))
            for withOutline in [false, true] {
                let result = try await wc.web.callAsyncJavaScript(script, arguments: ["width": width, "withOutline": withOutline],
                                                                  in: nil, contentWorld: .page) as? String
                if result != "" {
                    let panel = withOutline ? "展开" : "收起"
                    throw CheckError(message: "\(width) 点窗口、大纲\(panel)时的排版检查失败\n" + (result ?? "无法测量"))
                }
            }
        }
    }

    @MainActor static func checkCodeCopy(in web: WKWebView, index: Int, expected: String, pasteboard: NSPasteboard) async throws {
        let control = "document.querySelectorAll('.vditor-wysiwyg .vditor-copy > .code-copy')[\(index)]"
        func position(_ element: String, scroll: Bool) async throws -> [CGFloat] {
            let expression = """
            (() => {
              const node = \(element);
              if (!node) return [];
              if (\(scroll)) node.scrollIntoView({block: 'center'});
              const rect = node.getBoundingClientRect();
              if (!rect.width || !rect.height) return [];
              return [rect.x + rect.width / 2, rect.y + rect.height / 2];
            })()
            """
            for _ in 0..<80 {
                if let point = try await web.evaluateJavaScript(expression) as? [CGFloat], point.count == 2 { return point }
                try await Task.sleep(nanoseconds: 25_000_000)
            }
            throw CheckError(message: "无法定位第 \(index + 1) 个代码块的复制按钮")
        }
        let pre = "(\(control)?.closest('[data-type=code-block]') ?? \(control)?.closest('pre'))"
        try mouse(.mouseMoved, in: web, at: try await position(pre, scroll: true))
        let point = try await position(control, scroll: false)
        try mouse(.mouseMoved, in: web, at: point)
        pasteboard.clearContents()
        _ = try await web.evaluateJavaScript("""
        window.__copyClick = null;
        window.addEventListener('click', event => {
          window.__copyClick = {trusted: event.isTrusted, inside: \(control).contains(event.target),
            target: event.target.outerHTML.slice(0, 160)};
        }, {capture: true, once: true}); true
        """)
        let receiver = try await deliveredMouse(.leftMouseDown, in: web, at: point)
        _ = try await deliveredMouse(.leftMouseUp, in: web, at: point, capturedBy: receiver)
        var click: [String: Any]?
        for _ in 0..<60 {
            click = try await web.evaluateJavaScript("window.__copyClick") as? [String: Any]
            if click != nil { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        guard click?["trusted"] as? Bool == true, click?["inside"] as? Bool == true else {
            throw CheckError(message: "没有实际点中复制按钮 \(String(describing: click))")
        }
        for _ in 0..<60 where pasteboard.string(forType: .string) == nil {
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        guard pasteboard.string(forType: .string) == expected else {
            throw CheckError(message: "第 \(index + 1) 个代码块的复制内容与原文不同")
        }
    }

    @MainActor static func checkHeadingDrag(in web: WKWebView) async throws {
        let positions = try await web.evaluateJavaScript("""
        (() => {
          window.ink.load('## 2.4萤火虫图鉴');
          const heading = document.querySelector('.vditor-wysiwyg h2');
          heading.scrollIntoView({block:'center'});
          const range = document.createRange();
          range.setStart(heading.firstChild, 3);
          range.setEnd(heading.firstChild, 8);
          const r = range.getBoundingClientRect();
          return [r.left + 1, r.right - 1, (r.top + r.bottom) / 2];
        })()
        """)
        guard let points = positions as? [CGFloat], points.count == 3 else {
            throw CheckError(message: "找不到可拖选的标题")
        }
        let sequence: [(NSEvent.EventType, CGFloat)] = [(.leftMouseDown, 0), (.leftMouseDragged, 0.3),
                                                       (.leftMouseDragged, 0.7), (.leftMouseDragged, 1), (.leftMouseUp, 1)]
        for step in sequence {
            let x = points[0] + (points[1] - points[0]) * step.1
            try mouse(step.0, in: web, at: [x, points[2]])
            try await Task.sleep(nanoseconds: 40_000_000)
        }
        let selected = try await web.evaluateJavaScript("getSelection().toString()") as? String
        try await Task.sleep(nanoseconds: 300_000_000)
        guard selected == "萤火虫图鉴", try await web.evaluateJavaScript("getSelection().toString()") as? String == selected else {
            throw CheckError(message: "鼠标拖选标题后选区丢失，实际选中「" + (selected ?? "") + "」")
        }
    }

    @MainActor static func checkToolbar(in web: WKWebView) async throws {
        let geometry = """
        Array.from(document.querySelectorAll('.vditor-toolbar__item:not(.outline-control) > button[data-type]')).map(button => {
          const {x, y, width, height} = button.querySelector('svg').getBoundingClientRect();
          return {name: button.dataset.type, rect: [x, y, width, height]};
        })
        """
        guard let buttons = try await web.evaluateJavaScript(geometry) as? [[String: Any]], !buttons.isEmpty else {
            throw CheckError(message: "未找到工具栏按钮")
        }
        let config = WKSnapshotConfiguration()
        config.rect = web.bounds
        let image = try await web.takeSnapshot(configuration: config)
        guard let bitmap = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            throw CheckError(message: "无法获取工具栏截图")
        }
        let scale = CGFloat(bitmap.width) / config.rect.width
        var missing = [String]()
        for button in buttons {
            guard let name = button["name"] as? String, let box = button["rect"] as? [CGFloat], box.count == 4 else {
                throw CheckError(message: "无法读取工具栏图标的位置")
            }
            let rect = CGRect(x: box[0] * scale, y: box[1] * scale, width: box[2] * scale, height: box[3] * scale)
            guard let crop = bitmap.cropping(to: rect.integral) else { throw CheckError(message: "图标超出窗口 " + name) }
            let pixels = NSBitmapImageRep(cgImage: crop)
            var low = CGFloat(1), high = CGFloat(0)
            for y in 0..<pixels.pixelsHigh {
                for x in 0..<pixels.pixelsWide {
                    guard let color = pixels.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
                    let brightness = (color.redComponent + color.greenComponent + color.blueComponent) / 3
                    low = min(low, brightness)
                    high = max(high, brightness)
                }
            }
            if high - low < 0.06 { missing.append(name) }
        }
        if !missing.isEmpty { throw CheckError(message: "窗口截图中图标空白 " + missing.joined(separator: ", ")) }
        let lostShapes = try await web.evaluateJavaScript("""
        Array.from(document.querySelectorAll('.vditor-toolbar__item:not(.outline-control) > button[data-type]')).filter(button => {
          const glyph = button.querySelector('svg.ink-glyph');
          const shapes = [...glyph?.querySelectorAll('path, line, polyline, polygon, circle, rect, ellipse') || []];
          return !shapes.length || shapes.some(shape => {
            const style = getComputedStyle(shape);
            return [style.stroke, style.fill].some(paint => paint !== 'none' && paint !== style.color) ||
              (style.fill === 'none' && (style.stroke === 'none' || parseFloat(style.strokeWidth) <= 0));
          });
        }).map(button => button.dataset.type)
        """)
        guard let invalid = lostShapes as? [String], invalid.isEmpty else {
            throw CheckError(message: "工具栏缺少可见的单色图标 " + String(describing: lostShapes))
        }
    }

    @MainActor static func checkNativeSlashInput(in wc: EditorWindow) async throws {
        guard let window = wc.window else { throw CheckError(message: "找不到斜杠菜单测试窗口") }
        window.makeFirstResponder(wc.web)
        func press(_ text: String, _ code: UInt16) throws {
            guard let receiver = window.firstResponder, let event = NSEvent.keyEvent(with: .keyDown, location: .zero,
                modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                context: nil, characters: text, charactersIgnoringModifiers: text, isARepeat: false, keyCode: code) else {
                throw CheckError(message: "无法向正文发送键盘输入")
            }
            receiver.keyDown(with: event)
        }
        let cases = [
            ("", "", 0, "[资料](https://example.org)"),
            ("# 标题\n\n末段", "h1", 1, "# 标题\n\n[资料](https://example.org)\n\n末段"),
            ("- 项目\n\n末段", "li", 1, "- 项目\n- [资料](https://example.org)\n\n末段"),
            ("- 项目\n\n正文\n\n末段", "p", 1, "- 项目\n\n正文\n\n[资料](https://example.org)\n\n末段")
        ]
        for (original, selector, returns, expected) in cases {
            _ = try await wc.web.callAsyncJavaScript("""
            window.ink.load(original);
            const body = editor.vditor.wysiwyg.element;
            body.focus();
            if (selector) {
              const block = body.querySelector(selector);
              const text = document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode();
              getSelection().collapse(text, text.length);
            }
            """, arguments: ["original": original, "selector": selector], in: nil, contentWorld: .page)
            // Native input runs microtasks between listeners, unlike execCommand from JavaScript.
            for _ in 0..<returns { try press("\r", 36) }
            try press("/", 44)
            let visible = "!document.getElementById('slash-menu').hidden"
            for _ in 0..<80 {
                if try await wc.web.evaluateJavaScript(visible) as? Bool == true { break }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            guard try await wc.web.evaluateJavaScript(visible) as? Bool == true else {
                throw CheckError(message: "正文原生输入 / 未打开菜单 · " + original)
            }
            let markdown = try await wc.web.callAsyncJavaScript("""
            document.querySelector('#slash-menu [data-command=link]').click();
            const panel = document.getElementById('link-panel');
            const [label, url] = panel.querySelectorAll('input');
            for (const [field, text] of [[label,'资料'], [url,'https://example.org']]) {
              field.value = text;
              field.dispatchEvent(new Event('input', {bubbles:true}));
            }
            panel.querySelector('[data-link-done]').click();
            return (await window.ink.flush()).trimEnd();
            """, arguments: [:], in: nil, contentWorld: .page)
            guard markdown as? String == expected else {
                throw CheckError(message: "正文斜杠链接插入位置错误 · " + String(describing: markdown))
            }
        }
    }

    @MainActor static func checkTooltips(in web: WKWebView) async throws {
        let positions = """
        Array.from(document.querySelectorAll('.vditor-toolbar__item:not(.outline-control) > button[data-type]')).flatMap(button => {
          button.classList.add('vditor-tooltipped--hover');
          const tip = getComputedStyle(button, '::after');
          const probe = document.createElement('span');
          // Mirror the generated box to measure its actual position after transforms.
          for (const key of ['position', 'top', 'right', 'bottom', 'left', 'width', 'height',
                             'padding', 'margin', 'boxSizing', 'transform']) probe.style[key] = tip[key];
          probe.style.visibility = 'hidden';
          button.append(probe);
          const rect = probe.getBoundingClientRect();
          const visible = tip.display !== 'none' && tip.content !== 'none' && rect.height >= 16
            && rect.top >= button.getBoundingClientRect().bottom - 1 && rect.bottom <= innerHeight
            && rect.left >= 0 && rect.right <= innerWidth;
          probe.remove();
          button.classList.remove('vditor-tooltipped--hover');
          return visible ? [] : [button.dataset.type];
        })
        """
        guard let clipped = try await web.evaluateJavaScript(positions) as? [String], clipped.isEmpty else {
            throw CheckError(message: "工具栏提示文字未完整显示在按钮下方")
        }
    }
}
