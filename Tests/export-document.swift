import AppKit
import WebKit
import PDFKit
import ImageIO
import UniformTypeIdentifiers

@main enum VerifyExport {
    @MainActor static func main() {
        if CommandLine.arguments.dropFirst().first == "--assets-only" {
            do { try checkAssets(); print("PASS · macOS 相对路径、跨目录图片、同名处理、目录保护、原始编码和换行"); return }
            catch { print("FAIL · " + error.localizedDescription); exit(1) }
        }
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            do {
                try await run()
                print("PASS · 导出工具栏和菜单、Markdown/HTML 引用与嵌图、分页 PDF 图片开关、粘贴图片后立即保存")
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

    static func checkAssets() throws {
        let fs = FileManager.default, scratch = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fs.removeItem(at: scratch) }
        let sourceDir = scratch.appendingPathComponent("Field #1", isDirectory: true)
        let exportDir = scratch.appendingPathComponent("Shared", isDirectory: true)
        try fs.createDirectory(at: sourceDir, withIntermediateDirectories: true)
        try fs.createDirectory(at: exportDir, withIntermediateDirectories: true)
        let source = sourceDir.appendingPathComponent("Week.md"), destination = exportDir.appendingPathComponent("Week.md")
        try check(DocumentImages.exportBase(for: source, relativeTo: destination) == "../Field%20%231/", "导出图片路径的相对位置或转义错误")
        try check(DocumentImages.exportBase(for: source, relativeTo: source) == "", "同目录路径不应增加前缀")
        let text = "# 标题\r\n", bytes = Data([0xff, 0xfe]) + text.data(using: .utf16LittleEndian)!
        try bytes.write(to: source)
        let document = MarkdownDocument()
        try document.read(from: bytes, ofType: "Markdown")
        try check(try document.encodedMarkdown("# 标题\n") == bytes, "Markdown 导出没有保留原始数据")
        try check(try document.encodedMarkdown("修改\n") == Data([0xff,0xfe]) + "修改\r\n".data(using: .utf16LittleEndian)!, "修改后的导出没有沿用文档的编码和换行")
        let alias = scratch.appendingPathComponent("alias.md")
        try fs.linkItem(at: source, to: alias)
        try check(DocumentImages.sameFile(source, alias) && !DocumentImages.sameFile(source, destination), "没有辨认原稿或硬链接")
        let imageData = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WL2BzIAAAAASUVORK5CYII=")!
        let local = sourceDir.appendingPathComponent("图 #1.png"), external = exportDir.appendingPathComponent("同名.png")
        try imageData.write(to: local)
        try imageData.write(to: external)
        try check(try DocumentImages.importFile(local, for: source) == "图 #1.png", "文档目录中的原图未保留相对路径")
        let imported = try DocumentImages.importFile(external, for: source)
        let inserted = try DocumentImages.store(dataURL: "data:image/png;base64," + imageData.base64EncodedString(), name: "../同名.png", for: source)
        try check(imported != inserted && [imported,inserted].allSatisfy { $0.hasPrefix("Week.assets/") && !$0.contains("..") }, "重名或路径越界")
        for name in [imported,inserted] {
            try check(try Data(contentsOf: sourceDir.appendingPathComponent(name)) == imageData, "导入的图片字节变化")
        }
        let tiff = sourceDir.appendingPathComponent("拍摄.tiff")
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 4, pixelsHigh: 4, bitsPerSample: 8, samplesPerPixel: 4,
                                      hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let originalTIFF = bitmap.tiffRepresentation!
        try originalTIFF.write(to: tiff)
        let portable = try DocumentImages.importFile(tiff, for: source)
        let png = try Data(contentsOf: sourceDir.appendingPathComponent(portable))
        try check(portable.hasSuffix(".png") && CGImageSourceCreateWithData(png as CFData, nil).flatMap(CGImageSourceGetType) as String? == UTType.png.identifier, "系统图片没有转成可跨端打开的 PNG")
        try check(try Data(contentsOf: tiff) == originalTIFF, "转换修改了原图")
        try fs.createSymbolicLink(at: sourceDir.appendingPathComponent("Other.assets"), withDestinationURL: exportDir)
        do {
            _ = try DocumentImages.importFile(external, for: sourceDir.appendingPathComponent("Other.md"))
            try check(false, "图片写入符号链接目录")
        } catch let err as NSError where err.domain == "InkLeaf.Images" {}
        try check(try fs.contentsOfDirectory(atPath: exportDir.path) == ["同名.png"], "越过文档图片目录")
    }

    @MainActor static func run() async throws {
        let project = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let scratch = root.appendingPathComponent("project/docs", isDirectory:true)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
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
        let markdownChecks = try String(contentsOf: project.appendingPathComponent("Tests/export-markdown.js"), encoding: .utf8)
        try check(try await wc.web.callAsyncJavaScript("return await (" + markdownChecks + ")()",
            arguments: [:], in: nil, contentWorld: .page) as? Bool == true, "Markdown 图像引用回归")
        let first = Data(base64Encoded:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1sAAAAASUVORK5CYII=")!
        let second = try Data(contentsOf:scratch.appendingPathComponent("图 片.png"))
        let near = root.appendingPathComponent("project/maps"), far = root.appendingPathComponent("maps")
        for (dir, bytes) in [(near, first), (far, second)] {
            try FileManager.default.createDirectory(at:dir, withIntermediateDirectories:true)
            try bytes.write(to:dir.appendingPathComponent("图 #1.png"))
        }
        try first.write(to:far.appendingPathComponent("note.txt"))
        try FileManager.default.createSymbolicLink(at:near.appendingPathComponent("link.png"),
                                                   withDestinationURL:far.appendingPathComponent("图 #1.png"))
        let relative = try String(contentsOf:project.appendingPathComponent("Tests/relative-images.js"), encoding:.utf8)
        try check(try await wc.web.callAsyncJavaScript("return await (" + relative + ")(first, second)",
             arguments:["first":first.base64EncodedString(),"second":second.base64EncodedString()], in:nil, contentWorld:.page) as? Bool == true,
             "多级相对路径图片的显示与导出")
        print("PASS · 父目录和上两级目录中的图片显示及导出")
        try check(try await js("""
            (() => {
              const toolbarButton = document.querySelector('button[data-type="ink-export"]');
              toolbarButton.click();
              const panel = document.getElementById("export-panel");
              const correct = panel.open && panel.querySelector("input[name=format]:checked")?.value === "markdown" &&
                panel.querySelector("#export-name").value === "Field notes-副本.md";
              panel.querySelector("[data-export-cancel]").click();
              return correct && !panel.open;
            })()
            """) as? Bool == true, "工具栏的导出按钮没有打开 Markdown 面板或未避开原文件名")
        wc.exportHTML(nil)
        try check(try await js("""
            (() => {
              const panel = document.getElementById("export-panel");
              const correct = panel.open && panel.querySelector("input[name=format]:checked")?.value === "html" && panel.querySelector("#export-images").checked;
              panel.querySelector("[data-export-cancel]").click();
              return correct && !panel.open;
            })()
            """) as? Bool == true, "文件菜单没有打开统一导出面板并选中 HTML")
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
        try await wc.writeExport(to: htmlURL, format: .html, images: true)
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
        let sharedDir = scratch.appendingPathComponent("Shared", isDirectory: true)
        try FileManager.default.createDirectory(at: sharedDir, withIntermediateDirectories: true)
        let linked = sharedDir.appendingPathComponent("copy.md"), standalone = sharedDir.appendingPathComponent("standalone.md")
        try await wc.writeExport(to: linked, format: .markdown, images: false)
        let linkedText = try String(contentsOf: linked, encoding: .utf8)
        try check(linkedText.contains("../") && linkedText.contains("UNSAVED-CHANGE") && !linkedText.contains("data:image/"), "Markdown 未保留链接、目录位置或未保存修改")
        try await wc.writeExport(to: standalone, format: .markdown, images: true)
        try check(try String(contentsOf: standalone, encoding: .utf8).contains("data:image/png;base64,"), "独立 Markdown 没有携带原图")
        let linkedHTML = sharedDir.appendingPathComponent("copy.html")
        try await wc.writeExport(to: linkedHTML, format: .html, images: false)
        let imageURL = try await wc.web.callAsyncJavaScript("""
            const img = new DOMParser().parseFromString(html,"text/html").querySelector('img[alt="Local sample"]');
            return new URL(img.getAttribute("src"), output).href;
            """, arguments: ["html": try String(contentsOf: linkedHTML, encoding: .utf8), "output": linkedHTML.absoluteString], in: nil, contentWorld: .page)
        let resolved = (imageURL as? String).flatMap(URL.init(string:))
        try check(resolved.map { DocumentImages.sameFile($0, scratch.appendingPathComponent("图 片.png")) } == true, "HTML 图片未指向原图 · \(String(describing: imageURL))")
        try check(try String(contentsOf: file, encoding: .utf8) == markdown, "导出副本修改了原稿")
        try await wc.writeExport(to: pdfURL, format: .pdf, images: true)
        guard let pdf = PDFDocument(url: pdfURL) else { try check(false, "PDF 无法打开"); return }
        let text = pdf.string ?? ""
        try check(pdf.pageCount >= 3 && text.contains("UNSAVED-CHANGE") && text.contains("LAST-OBSERVATION"), "PDF 遗失内容或没有正确分页 · \(pdf.pageCount) 页 · \(text.prefix(200))")
        let withoutPictures = scratch.appendingPathComponent("no-pictures.pdf")
        try await wc.writeExport(to: withoutPictures, format: .pdf, images: false)
        try check(PDFDocument(url: withoutPictures)?.string?.contains("Local sample") == true, "关闭 PDF 正文插图后没有保留图片说明")
        try check(text.contains("Local sample") == false, "PDF 开启插图时没有实际显示图片")
        let transferChecks = try String(contentsOf: project.appendingPathComponent("Tests/media-transfer.js"), encoding: .utf8)
        try check(try await wc.web.callAsyncJavaScript(transferChecks, arguments: [:], in: nil, contentWorld: .page) as? Bool == true,
                  "粘贴和拖入文件没有保存为相对图片")
        let assets = scratch.appendingPathComponent("Field notes.assets")
        try check(try FileManager.default.contentsOfDirectory(atPath: assets.path).count == 3, "图片没有全部保存到附件目录")
        try await doc.save(to: file, ofType: "Markdown", for: .saveOperation)
        let editedSource = try String(contentsOf: file, encoding: .utf8)
        try check(editedSource.contains(".assets/") && editedSource.contains("width=\"120\"") && !editedSource.contains("data:image/"),
                  "保存的 Markdown 没有保留相对图片或尺寸")
        if CommandLine.arguments.count > 3 {
            let output = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory:true)
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories:true)
            try Data(contentsOf:htmlURL).write(to:output.appendingPathComponent("export-regression.html"))
            try Data(contentsOf:pdfURL).write(to:output.appendingPathComponent("export-regression.pdf"))
            let sea = try String(contentsOf:URL(fileURLWithPath: CommandLine.arguments[3]), encoding:.utf8)
            _ = try await wc.web.callAsyncJavaScript("window.ink.load(md); return true", arguments:["md":sea], in:nil, contentWorld:.page)
            doc.fileURL = scratch.appendingPathComponent(String((sea.components(separatedBy: .newlines).first ?? "示例").drop(while: { $0 == "#" || $0 == " " })) + ".md")
            try await wc.writeExport(to: output.appendingPathComponent("coastal-notes.html"), format: .html, images: true)
            try await wc.writeExport(to: output.appendingPathComponent("coastal-notes.pdf"), format: .pdf, images: true)
            print("示例已保存，分页测试 \(pdf.pageCount) 页")
        }
    }
}
