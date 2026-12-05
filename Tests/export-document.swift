import AppKit
import WebKit
import PDFKit

@main enum VerifyExport {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            do {
                try await run()
                print("PASS · HTML 独立导出、未保存编辑、折叠章节、本地图片、图表和分页 PDF")
                exit(0)
            } catch {
                print("FAIL · \(error.localizedDescription)")
                exit(1)
            }
        }
        app.run()
        exit(1)
    }

    static func check(_ condition: Bool, _ message: String) throws {
        guard condition else { throw NSError(domain: "InkLeaf.Export.Test", code: 1, userInfo: [NSLocalizedDescriptionKey:message]) }
    }

    @MainActor static func run() async throws {
        let project = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let scratch = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: scratch) }
        let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 32, pixelsHigh: 32, bitsPerSample: 8,
                                     samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                     bytesPerRow: 0, bitsPerPixel: 0)!
        for x in 0..<32 { for y in 0..<32 { image.setColor(NSColor(deviceRed: 0.18, green: 0.55, blue: 0.9, alpha: 1), atX: x, y: y) } }
        try image.representation(using: .png, properties: [:])!.write(to: scratch.appendingPathComponent("图 片.png"))
        let markdown = """
        # Field notes

        Original text.

        ## Fold me

        FOLDED-CONTENT

        | Site | Name |
        | --- | ---: |
        | Pier | Lighthouse |

        ![Local sample](图%20片.png)

        [View the route](https://example.com/route)

        - [x] Map checked

        > Coordinates verified.

        ```swift
        let point = 42
        ```

        $$
        x^2 + 1
        $$

        ```mermaid
        graph LR
        A[FirstShore] --> B[FirstDock]
        ```

        ```mermaid
        graph LR
        A[SecondLake] --> B[SecondPier]
        ```

        ## More notes

        """ + (1...100).map { "Day \($0). Wind and tide observations from the shoreline." }.joined(separator: "\n\n") + "\n\nLAST-OBSERVATION"
        let file = scratch.appendingPathComponent("Field notes.md")
        try markdown.write(to: file, atomically: true, encoding: .utf8)
        let doc = MarkdownDocument()
        doc.fileURL = file
        try doc.read(from: Data(markdown.utf8), ofType: "Markdown")
        let wc = EditorWindow(document: doc, resources: project, joinOpenDocuments: false)
        doc.addWindowController(wc)
        wc.window?.orderBack(nil)
        func js(_ script: String) async throws -> Any? { try await wc.web.evaluateJavaScript(script) }
        for _ in 0..<200 {
            if (try? await js("document.querySelector('.vditor-wysiwyg h1')?.textContent === 'Field notes' && !!document.querySelector('[aria-label*=\"Fold me\"]')")) as? Bool == true { break }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        try check(try await js("""
          (() => {
            const body = editor.vditor.wysiwyg.element;
            const first = body.querySelector("p");
            const range = document.createRange(); range.selectNodeContents(first);
            body.focus(); getSelection().removeAllRanges(); getSelection().addRange(range);
            if (!document.execCommand("insertText",false,"UNSAVED-CHANGE")) return false;
            document.querySelector('[aria-label*="Fold me"]').click();
            return ![...body.querySelectorAll("p")].find(p=>p.textContent.includes("FOLDED-CONTENT")).getClientRects().length;
          })()
          """) as? Bool == true, "无法设置未保存修改及折叠章节")
        let htmlURL = scratch.appendingPathComponent("export.html"), pdfURL = scratch.appendingPathComponent("export.pdf")
        try await wc.writeExport(to: htmlURL, pdf: false)
        let html = try String(contentsOf: htmlURL, encoding: .utf8)
        let result = try await wc.web.callAsyncJavaScript("""
            const parsed = new DOMParser().parseFromString(html,"text/html");
            const images = [...parsed.querySelectorAll("figure img")].map(img=>decodeURIComponent(img.getAttribute("src")));
            return [parsed.querySelector("h1")?.textContent === "Field notes",
              parsed.body.textContent.includes("UNSAVED-CHANGE") && parsed.body.textContent.includes("FOLDED-CONTENT"),
              parsed.querySelector("img[alt='Local sample']")?.src.startsWith("data:image/png") === true,
              parsed.querySelectorAll("tbody tr").length === 1, !!parsed.querySelector("pre code .hljs-keyword"),
              !!parsed.querySelector("math"), images.length === 2 && images[0].includes("FirstShore") && images[1].includes("SecondLake"),
              !!parsed.querySelector("input:checked:disabled"), !!parsed.querySelector("a[href='https://example.com/route']"),
              !parsed.querySelector("button,script,iframe,[contenteditable],.vditor-copy")];
            """, arguments: ["html":html], in: nil, contentWorld: .page)
        let checks = ["标题","未保存修改和折叠正文","离线图片","表格","代码高亮","公式","两幅对应的图表","任务列表","链接","移除编辑交互"]
        let results = result as? [Bool] ?? []
        for (i,name) in checks.enumerated() { try check(results.indices.contains(i) && results[i], "HTML 导出失败 · " + name) }
        try check(try String(contentsOf: file, encoding: .utf8) == markdown, "导出修改了原始 Markdown")
        try await wc.writeExport(to: pdfURL, pdf: true)
        guard let pdf = PDFDocument(url: pdfURL) else { try check(false, "PDF 无法打开"); return }
        let text = pdf.string ?? ""
        try check(pdf.pageCount >= 3 && text.contains("UNSAVED-CHANGE") && text.contains("LAST-OBSERVATION"), "PDF 遗失内容或没有正确分页 · \(pdf.pageCount) 页 · \(text.prefix(200))")
        if CommandLine.arguments.count > 3 {
            let output = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory:true)
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories:true)
            try Data(contentsOf:htmlURL).write(to:output.appendingPathComponent("export-regression.html"))
            try Data(contentsOf:pdfURL).write(to:output.appendingPathComponent("export-regression.pdf"))
            let sea = try String(contentsOf:URL(fileURLWithPath: CommandLine.arguments[3]), encoding:.utf8)
            _ = try await wc.web.callAsyncJavaScript("window.ink.load(md); return true", arguments:["md":sea], in:nil, contentWorld:.page)
            doc.fileURL = scratch.appendingPathComponent(String((sea.components(separatedBy: .newlines).first ?? "示例").drop(while: { $0 == "#" || $0 == " " })) + ".md")
            try await wc.writeExport(to: output.appendingPathComponent("coastal-notes.html"), pdf:false)
            try await wc.writeExport(to: output.appendingPathComponent("coastal-notes.pdf"), pdf:true)
            print("示例已保存，分页测试 \(pdf.pageCount) 页")
        }
    }
}
