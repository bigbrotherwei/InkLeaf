import AppKit
import WebKit

@main
enum ImageRefresh {
    struct Failure: Error { let reason: String }

    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            do {
                try await run()
                print("PASS · 同路径换图、刷新与大图布局")
                exit(0)
            } catch { print("FAIL ·", error); exit(1) }
        }
        app.run()
    }

    @MainActor static func run() async throws {
        let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let dir = tmp.appendingPathComponent("project/docs")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmp) }
        setenv("INKLEAF_HISTORY_DIR", tmp.appendingPathComponent("history").path, 1)
        let file = dir.appendingPathComponent("notes.md")
        let article = """
        # 观察笔记

        ![Wide](bay.png)

        ![Near](../map%20%231.png)

        <img src="../../map%20%231.png" width="180" alt="Far">
        """ + "\n\n" + String(repeating: "试验记录\n\n", count: 80)
        try Data(article.utf8).write(to: file)
        let paths = [dir.appendingPathComponent("bay.png"),tmp.appendingPathComponent("project/map #1.png"),
                     tmp.appendingPathComponent("map #1.png")]
        func replace(_ red: Bool, width: Int = 1200) throws -> Data {
            let bitmap = NSBitmapImageRep(bitmapDataPlanes:nil, pixelsWide:width, pixelsHigh:400,
                bitsPerSample:8, samplesPerPixel:3, hasAlpha:false, isPlanar:false, colorSpaceName:.deviceRGB,
                bytesPerRow:0, bitsPerPixel:0)!
            for row in 0..<bitmap.pixelsHigh {
                let pixels = bitmap.bitmapData! + row * bitmap.bytesPerRow
                for offset in stride(from:0, to:bitmap.pixelsWide * 3, by:3) {
                    pixels[offset] = red ? 255 : 0
                    pixels[offset+1] = 0
                    pixels[offset+2] = red ? 0 : 255
                }
            }
            let data = bitmap.representation(using:.png,properties:[:])!
            for path in paths { try data.write(to:path, options:.atomic) }
            return data
        }
        let original = try replace(false)
        let doc = MarkdownDocument()
        doc.fileURL = file
        try doc.read(from: file, ofType:"Markdown")
        let window = EditorWindow(document:doc, resources:root, joinOpenDocuments:false)
        doc.addWindowController(window)
        defer { doc.close() }
        guard let host = window.window as? DocumentHostWindow,
              let button = host.tabBar.subviews.compactMap({ $0 as? NSButton }).first(where: {
                $0.identifier?.rawValue == "reloadDocument"
              }) else { throw Failure(reason:"没有刷新按钮") }
        host.setContentSize(NSSize(width:1040,height:890))
        host.orderBack(nil)
        func js(_ code: String) async throws -> Any? {
            try await window.web.callAsyncJavaScript("""
                const body = editor.vditor.wysiwyg.element;
                const viewer = document.querySelector('#diagram-viewer');
                const images = [...body.querySelectorAll('img')];
                const pixel = img => {
                    const context = document.createElement('canvas').getContext('2d');
                    context.drawImage(img,0,0);
                    return [...context.getImageData(0,0,1,1).data].slice(0,3).join(',');
                };
                """ + code, arguments:[:],in:nil,contentWorld:.page)
        }
        func wait(_ condition: String) async throws {
            for _ in 0..<120 {
                if (try? await js("return " + condition)) as? Bool == true { return }
                try await Task.sleep(nanoseconds:40_000_000)
            }
            throw Failure(reason:condition)
        }
        try await wait("ink.ready && images.length === 3 && images.every(i=>i.naturalWidth===1200)")
        guard try await js("await Promise.all(images.map(i=>i.decode()));return images.every(i=>pixel(i)==='0,0,255')") as? Bool == true
        else { throw Failure(reason:"原始蓝图未显示") }
        func checkEmbeddedImages(_ bytes: Data) async throws {
            let exported = try await js("return await ink.exportDocument('markdown','Notes',true)") as? String
            guard exported?.components(separatedBy:bytes.base64EncodedString()).count == paths.count + 1
            else { throw Failure(reason:"导出副本未嵌入最新的三张图") }
        }
        try await checkEmbeddedImages(original)
        let gap = try await js("""
            images[0].dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}));
            const footer = viewer.querySelector('.image-view-footer');
            return viewer.open ? viewer.getBoundingClientRect().bottom - footer.getBoundingClientRect().bottom : null;
            """) as? Double
        guard let gap, gap >= 0 && gap <= 2 else { throw Failure(reason:"大图工具栏未紧贴窗口下边缘") }
        func reload() async throws {
            button.performClick(nil)
            for _ in 0..<150 {
                if !window.reloading { return }
                try await Task.sleep(nanoseconds:40_000_000)
            }
            throw Failure(reason:"刷新未完成")
        }
        let updated = try replace(true)
        try await reload()
        try await wait("images.length === 3 && images.every(i=>pixel(i)==='255,0,0')")
        try await wait("viewer.open && pixel(viewer.querySelector('.diagram-surface').shadowRoot.querySelector('img'))==='255,0,0'")
        _ = try await js("viewer.querySelector('[data-view=settings]').click()")
        try await wait("get('image-url').value === 'bay.png' && pixel(get('image-preview'))==='255,0,0'")
        _ = try await js("get('image-settings').querySelector('[data-cancel]').click()")
        try await checkEmbeddedImages(updated)
        guard !doc.isDocumentEdited,
              try await js("return ink.snapshot()") as? String == article,
              try await js("""
                const text = editor.getValue(), html = await ink.exportDocument('html','Notes',false);
                return !text.includes('srcset') && ![text,html].some(t=>t.includes('inkleaf-refresh') || t.includes('.inkleaf-relative/'));
                """) as? Bool == true else {
            throw Failure(reason:"刷新修改了原文或导出的图片路径")
        }
        _ = try await js("""
            body.focus();
            getSelection().selectAllChildren(body.lastElementChild);
            body.scrollTop = 700;
            window.beforeRefresh = [getSelection().anchorNode,body.scrollTop];
            """)
        _ = try replace(false)
        try await reload()
        try await wait("images.every(i=>pixel(i)==='0,0,255')")
        guard try await js("return getSelection().anchorNode===beforeRefresh[0] && body.scrollTop===beforeRefresh[1]") as? Bool == true,
              try String(contentsOf:file,encoding:.utf8) == article, !doc.isDocumentEdited else {
            throw Failure(reason:"只刷新插图时丢失选区、滚动位置或修改了原稿")
        }
        _ = try await js("images[0].dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}))")
        _ = try replace(true, width:240)
        try await reload()
        try await wait("viewer.querySelector('.image-dimensions').textContent.includes('240 × 400')")
        _ = try await js("viewer.querySelector('[data-view=close]').click()")
        _ = try replace(false)
        try Data(("更新记录\n\n" + article).utf8).write(to:file,options:.atomic)
        try await reload()
        try await wait("ink.snapshot().startsWith('更新记录') && images.length===3 && images.every(i=>i.naturalWidth===1200 && pixel(i)==='0,0,255')")
        _ = try await js("images[0].dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}))")
        try FileManager.default.removeItem(at:paths[0])
        try await reload()
        try await wait("!viewer.open && images[0].complete && !images[0].naturalWidth")
        _ = try replace(true)
        try await reload()
        try await wait("images.every(i=>pixel(i)==='255,0,0')")
    }
}
