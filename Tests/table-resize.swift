import AppKit
import ObjectiveC
import WebKit

extension Verify {
    @MainActor private static var setMouseButton: ((Bool) -> Void)?

    // WebKit reads +[NSEvent pressedMouseButtons] independently of the
    // NSEvent, sometimes after its responder method has returned. Maintain
    // the simulated mouse state for this test process until the next event.
    @MainActor static func withTestMouse(_ run: () async throws -> Void) async throws {
        guard let buttons = class_getClassMethod(NSEvent.self, #selector(getter: NSEvent.pressedMouseButtons)) else {
            throw CheckError(message: "无法设置测试鼠标的按键状态")
        }
        let released: @convention(block) (AnyObject) -> UInt = { _ in 0 }
        let pressed: @convention(block) (AnyObject) -> UInt = { _ in 1 }
        let up = imp_implementationWithBlock(released), down = imp_implementationWithBlock(pressed)
        let original = method_setImplementation(buttons, up)
        setMouseButton = { held in method_setImplementation(buttons, held ? down : up) }
        defer {
            setMouseButton = nil
            method_setImplementation(buttons, original)
            imp_removeBlock(up)
            imp_removeBlock(down)
        }
        try await run()
    }

    @discardableResult
    @MainActor static func mouse(_ kind: NSEvent.EventType, in web: WKWebView, at coords: [CGFloat], capturedBy: NSView? = nil, clickCount: Int = 1, throughWindow: Bool = false) throws -> NSView {
        guard let window = web.window else { throw CheckError(message: "找不到测试窗口") }
        let point = NSPoint(x: coords[0], y: web.isFlipped ? coords[1] : web.bounds.height - coords[1])
        let location = web.convert(point, to: nil)
        guard let event = NSEvent.mouseEvent(with: kind, location: location, modifierFlags: [],
                                             timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                                             context: nil, eventNumber: 1, clickCount: kind == .mouseMoved ? 0 : clickCount,
                                             pressure: kind == .leftMouseUp ? 0 : 1),
              let view = capturedBy ?? window.contentView?.hitTest(location) else { throw CheckError(message: "鼠标目标不在测试窗口中") }
        setMouseButton?(kind == .leftMouseDown || kind == .leftMouseDragged)
        if throughWindow {
            window.sendEvent(event)
            return view
        }
        switch kind {
        case .mouseMoved: view.mouseMoved(with: event)
        case .leftMouseDown: view.mouseDown(with: event)
        case .leftMouseDragged: view.mouseDragged(with: event)
        default: view.mouseUp(with: event)
        }
        return view
    }

    // WebKit forwards AppKit mouseDown asynchronously. Synchronize on DOM
    // delivery for this point before sending the next native event.
    @discardableResult
    @MainActor static func deliveredMouse(_ kind: NSEvent.EventType, in web: WKWebView, at point: [CGFloat],
                                         capturedBy: NSView? = nil, clickCount: Int = 1, throughWindow: Bool = false) async throws -> NSView {
        let phase: String
        switch kind {
        case .leftMouseDown: phase = "down"
        case .leftMouseUp: phase = "up"
        case .leftMouseDragged: phase = "move"
        default: throw CheckError(message: "无法确认未知鼠标事件")
        }
        let script = """
        const types = ['pointer' + phase, 'mouse' + phase];
        window.tableTestMouseDelivery = new Promise(resolve => {
          const abort = new AbortController();
          const timer = setTimeout(() => { abort.abort(); resolve(false); }, 1500);
          const received = event => {
            if (!event.isTrusted || event.buttons !== (phase === 'up' ? 0 : 1) ||
                Math.abs(event.clientX - x) > 1 || Math.abs(event.clientY - y) > 1) return;
            clearTimeout(timer);
            abort.abort();
            resolve(true);
          };
          for (const type of types) window.addEventListener(type, received, { capture: true, signal: abort.signal });
        });
        """
        let cssPoint = point.map { $0 / web.pageZoom }
        _ = try await web.callAsyncJavaScript(script, arguments: ["phase":phase, "x":cssPoint[0], "y":cssPoint[1]],
                                              in: nil, contentWorld: .page)
        let receiver = try Verify.mouse(kind, in: web, at: point, capturedBy: capturedBy, clickCount: clickCount, throughWindow: throughWindow)
        let delivered = try await web.callAsyncJavaScript("return await window.tableTestMouseDelivery",
                                                         arguments: [:], in: nil, contentWorld: .page)
        guard delivered as? Bool == true else { throw CheckError(message: "未收到鼠标 \(phase) 事件 \(point)") }
        return receiver
    }

    @MainActor static func checkTableWheel(in web: WKWebView) async throws {
        guard let window = web.window else { throw CheckError(message: "滚轮测试未找到窗口") }
        let prepare = """
        const body = editor.vditor.wysiwyg.element;
        const rows = ['| A | B | C |', '| --- | --- | --- |', ...Array(8).fill('| 一 | 二 | 三 |')];
        window.ink.load('开始\\n\\n' + rows.join('\\n') + '\\n\\n' + Array(60).fill('正文').join('\\n\\n'));
        await new Promise(resolve => setTimeout(resolve, 160));
        body.scrollTop = 0;
        const table = body.querySelector('table');
        table.scrollLeft = 0;
        const cell = table.rows[1].cells[0].getBoundingClientRect();
        const x = cell.right - 3, y = cell.top + cell.height/2;
        const at = document.elementFromPoint(x, y);
        at.dispatchEvent(new PointerEvent('pointermove', {bubbles:true, clientX:x, clientY:y}));
        if (document.getElementById('table-column-resize').hidden) throw Error('未命中列分隔线');
        window.tableTestWheelReachedGrid = false;
        body.addEventListener('wheel', event => {
          window.tableTestWheelReachedGrid = event.isTrusted && !!event.target.closest('td,th') &&
            Math.abs(event.clientX - x) < 2 && Math.abs(event.clientY - y) < 2;
        }, {capture:true, once:true});
        return [x, y];
        """
        guard let coords = try await web.callAsyncJavaScript(prepare, arguments: [:], in: nil, contentWorld: .page) as? [CGFloat],
              coords.count == 2 else { throw CheckError(message: "无法定位列分隔线") }
        let point = NSPoint(x: coords[0], y: web.isFlipped ? coords[1] : web.bounds.height - coords[1])
        let inWindow = web.convert(point, to: nil)
        guard let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: -110, wheel2: 0, wheel3: 0),
              let mainScreen = NSScreen.screens.first, let receiver = window.contentView?.hitTest(inWindow) else {
            throw CheckError(message: "无法定位原生滚轮事件的接收视图")
        }
        // A CGEvent converted to an NSEvent has no window. Put the point in
        // window coordinates before delivering it straight to the web view.
        event.location = CGPoint(x: inWindow.x, y: mainScreen.frame.maxY - inWindow.y)
        guard let wheel = NSEvent(cgEvent: event) else { throw CheckError(message: "无法创建原生滚轮事件") }
        receiver.scrollWheel(with: wheel)
        for _ in 0..<75 {
            if try await web.evaluateJavaScript("window.tableTestWheelReachedGrid && editor.vditor.wysiwyg.element.scrollTop > 24") as? Bool == true { return }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        throw CheckError(message: "鼠标停在列分隔线上时，表格没有收到滚轮或正文没有滚动")
    }

    @MainActor static func checkTableResize(window wc: EditorWindow, document: MarkdownDocument, file: URL) async throws {
        guard let window = wc.window else { throw CheckError(message: "表格测试窗口无法打开") }
        let web = wc.web
        let markdown = """
        周末观星计划

        | 安排 | AM<br>晨光 | PM<br />晚霞 |
        | --- | :--- | :--- |
        | 主题名 | **DawnPalette** | `DuskPalette` |
        | 配色方案 | 用 light blue 打底，再点缀少许 gold；收尾时叠一层薄云 | coral + lilac + jade 营造傍晚色彩 |
        | 制作手记 | 把纸片沿虚线折起，并标出图例（字面量 `<br>`） | 用星形印章填满画册边框 |
        | 含 A / B 卡 | ✅ 齐备（A、B 两色齐全） | ❌ 待补 |

        [说明](https://example.org)

        """
        let table = "document.querySelector('.vditor-wysiwyg [contenteditable=true] table')"
        func js(_ script: String) async throws -> Any? { try await web.evaluateJavaScript(script) }
        func tick() async throws { try await Task.sleep(nanoseconds: 80_000_000) }
        func eventually(_ condition: String, _ failure: String) async throws {
            for _ in 0..<75 {
                if (try? await js(condition)) as? Bool == true { return }
                try await tick()
            }
            throw CheckError(message: failure)
        }
        func widths() async throws -> [CGFloat] {
            guard let widths = try await js("Array.from(\(table).rows[0].cells, cell => cell.getBoundingClientRect().width)") as? [CGFloat],
                  widths.count == 3 else { throw CheckError(message: "表格三列尺寸读取失败") }
            return widths
        }
        func equal(_ a: [CGFloat], _ b: [CGFloat]) -> Bool {
            a.count == b.count && zip(a, b).allSatisfy { abs($0 - $1) < 2 }
        }
        @discardableResult
        func drag(_ column: Int, by delta: CGFloat, cancel: Bool = false) async throws -> [CGFloat] {
            let expression = """
            (() => {
              const table = \(table), cell = table.rows[\(column) === 2 ? 0 : 2].cells[\(column)];
              table.scrollIntoView({block: 'center'});
              table.scrollLeft = \(column) === table.rows[0].cells.length - 1 ? table.scrollWidth : 0;
              const rect = cell.getBoundingClientRect();
              return [Math.min(rect.right - 2, table.getBoundingClientRect().right - 2), rect.y + rect.height / 2];
            })()
            """
            guard let p = try await js(expression) as? [CGFloat], p.count == 2 else {
                throw CheckError(message: "无法定位列边界")
            }
            try mouse(.mouseMoved, in: web, at: p)
            try await tick()
            // AppKit delivers the full drag to the original view, even past the window edge.
            let receiver = try await deliveredMouse(.leftMouseDown, in: web, at: p)
            for part in [0.3, 0.7, 1.0] {
                try await deliveredMouse(.leftMouseDragged, in: web, at: [p[0] + delta * part, p[1]], capturedBy: receiver)
            }
            let live = try await widths()
            if cancel {
                _ = try await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true,cancelable:true})); true")
            }
            try await deliveredMouse(.leftMouseUp, in: web, at: [p[0] + delta, p[1]], capturedBy: receiver)
            let committed = try await js("""
            (() => {
              const dragging = document.getElementById('table-column-resize').hasAttribute('data-dragging');
              const selected = tableSelection.cells().length, rectangle = document.body.classList.contains('ink-table-dragging');
              const measured = [...\(table).rows[0].cells].map(td => [td.getBoundingClientRect().width, Number(td.dataset.inkWidth)]);
              if (!dragging && !selected && !rectangle && (\(cancel) || measured.every(([actual,stored]) => Math.abs(actual-stored)<2))) return true;
              return JSON.stringify({dragging, selected, rectangle, measured});
            })()
            """)
            guard committed as? Bool == true else {
                throw CheckError(message: "第 \(column+1) 列拖动 \(delta) 后未提交显示宽度 · \(String(describing: committed))")
            }
            return live
        }
        window.setContentSize(NSSize(width: 600, height: 620))
        window.setFrameAutosaveName("")
        let bytes = Data(markdown.utf8)
        try bytes.write(to: file)
        try document.read(from: file, ofType: "Markdown")
        try await eventually("\(table)?.rows.length === 5 && \(table).rows[1].innerText.includes('DawnPalette')", "观星计划表没有加载")
        guard try await js("""
        (() => {
          const cell = \(table).rows[4].cells[0], range = document.createRange();
          range.selectNodeContents(cell);
          return range.getBoundingClientRect().height < parseFloat(getComputedStyle(cell).lineHeight) * 1.45;
        })()
        """) as? Bool == true else { throw CheckError(message: "无硬换行的短标签仍被挤成多行") }
        func checkBreaks() async throws {
            guard try await js("""
            (() => {
              const table = \(table);
              const cell = table.rows[0].cells[1], text = cell.innerText;
              const code = table.rows[3].cells[1].querySelector('code');
              return !!cell.querySelector('br') && text.includes('AM') && text.includes('晨光') && !text.includes('<br') &&
                !!code && code.textContent.includes('<br>') && !code.querySelector('br');
            })()
            """) as? Bool == true else { throw CheckError(message: "表头手动换行或行内代码中的字面量 <br> 渲染错误") }
        }
        try await checkBreaks()
        try await wc.flush()
        guard try document.data(ofType: "Markdown") == bytes else { throw CheckError(message: "打开表格就改写了原文件") }

        window.setContentSize(NSSize(width: 1000, height: 680))
        try await tick()
        let original = try await widths()
        // Resizing can be the very first interaction after opening a document.
        _ = try await js("getSelection().removeAllRanges(); true")
        let live = try await drag(2, by: -72)
        let narrowed = try await widths()
        guard live.reduce(0, +) < original.reduce(0, +) - 50, equal(live, narrowed) else {
            throw CheckError(message: "向内拖动整表时的预览与实际列宽不一致：\(original) → \(live) → \(narrowed)")
        }
        _ = try await js("window.ink.history('undo'); true")
        try await tick()
        guard equal(try await widths(), original) else { throw CheckError(message: "撤销缩窄表格后未恢复自动布局") }
        try await drag(0, by: 76)
        let widened = try await widths()
        guard widened[0] > original[0] + 50 else { throw CheckError(message: "拖动第一列分隔线未加宽标签列，\(original) → \(widened)") }
        _ = try await js("window.ink.history('undo'); true")
        try await tick()
        guard equal(try await widths(), original) else { throw CheckError(message: "撤销列宽未恢复初始布局") }
        _ = try await js("window.ink.history('redo'); true")
        try await tick()
        guard equal(try await widths(), widened) else { throw CheckError(message: "重做列宽失败") }
        try await drag(0, by: -36, cancel: true)
        guard equal(try await widths(), widened) else { throw CheckError(message: "取消拖动后列宽仍被改动") }
        func holdRightEdge(_ column: Int, cancel: Bool) async throws {
            let geometry = try await js("""
            (() => {
              const t = \(table), row = t.rows[1];
              t.scrollIntoView({block: 'center'});
              t.scrollLeft = \(column) === row.cells.length-1 ? t.scrollWidth : 0;
              const cell = row.cells[\(column)].getBoundingClientRect(), box = t.getBoundingClientRect();
              return [cell.right-3, cell.top+cell.height/2, Math.min(innerWidth-1,box.right+3), t.scrollLeft];
            })()
            """)
            guard let g = geometry as? [CGFloat], g.count == 4 else { throw CheckError(message: "无法定位表格右边缘") }
            let before = try await widths(), edge = [g[2],g[1]]
            let receiver = try await deliveredMouse(.leftMouseDown, in: web, at: [g[0],g[1]])
            _ = try await deliveredMouse(.leftMouseDragged, in: web, at: edge, capturedBy: receiver)
            guard let start = try await js("[\(table).scrollWidth, \(table).scrollLeft]") as? [Int] else {
                throw CheckError(message: "无法测量拖到右侧时的表格")
            }
            try await eventually("\(table).scrollWidth > \(start[0]+45) && \(table).scrollLeft > \(start[1]+45)",
                "静止按住右边缘时，表格没有继续扩宽并横向滚动")
            let held = try await widths(), back = [g[2]-85,g[1]]
            _ = try await deliveredMouse(.leftMouseDragged, in: web, at: back, capturedBy: receiver)
            let reversed = try await widths()
            guard reversed[column] < held[column]-3 else { throw CheckError(message: "从右边缘向内拖回时列宽未回缩") }
            _ = try await deliveredMouse(.leftMouseDragged, in: web, at: edge, capturedBy: receiver)
            if cancel {
                _ = try await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true,cancelable:true})); true")
            }
            _ = try await deliveredMouse(.leftMouseUp, in: web, at: edge, capturedBy: receiver)
            let after = try await widths(), scroll = try await js("\(table).scrollLeft") as? CGFloat
            try await tick(); try await tick()
            guard equal(try await widths(), after), try await js("\(table).scrollLeft") as? CGFloat == scroll,
                  try await js("tableSelection.cells().length === 0 && document.documentElement.scrollWidth <= innerWidth + 2") as? Bool == true else {
                throw CheckError(message: "结束边缘拖动后仍在改变宽度、滚动或选择正文")
            }
            if cancel && (!equal(before, after) || abs((scroll ?? -1)-g[3]) > 2) {
                throw CheckError(message: "取消边缘扩宽后没有恢复原有宽度和横向阅读位置")
            }
        }
        try await holdRightEdge(0, cancel: true)
        try await holdRightEdge(2, cancel: false)
        let expanded = try await widths()
        guard expanded.reduce(0, +) > widened.reduce(0, +) + 25 else { throw CheckError(message: "拖动表格右缘后整表未变宽") }
        _ = try await js("window.ink.history('undo'); true")
        try await tick()
        guard equal(try await widths(), widened) else { throw CheckError(message: "一次撤销未恢复边缘扩宽前的列宽") }
        _ = try await js("window.ink.history('redo'); true")
        try await tick()
        guard equal(try await widths(), expanded) else { throw CheckError(message: "重做未恢复边缘扩宽后的列宽") }
        let selectionPoints = try await js("""
        (() => {
          const t = \(table); t.scrollLeft = 0;
          const cell = t.rows[1].cells[0].getBoundingClientRect(), grid = t.getBoundingClientRect();
          return [cell.left+12, cell.top+cell.height/2, grid.right-2];
        })()
        """)
        guard let points = selectionPoints as? [CGFloat], points.count == 3 else { throw CheckError(message: "无法定位格内拖选位置") }
        let selectionReceiver = try await deliveredMouse(.leftMouseDown, in:web, at:[points[0],points[1]])
        let edgePoint = [points[2],points[1]]
        _ = try await deliveredMouse(.leftMouseDragged, in:web, at:edgePoint, capturedBy:selectionReceiver)
        try await tick(); try await tick()
        _ = try await deliveredMouse(.leftMouseUp, in:web, at:edgePoint, capturedBy:selectionReceiver)
        guard equal(try await widths(), expanded), try await js("tableSelection.cells().length > 1") as? Bool == true else {
            throw CheckError(message: "按住鼠标从格内拖到右缘时应选择单元格并保持现有宽度")
        }
        _ = try await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true,cancelable:true})); true")
        window.setContentSize(NSSize(width: 1400, height: 680))
        try await tick()
        guard equal(try await widths(), expanded) else { throw CheckError(message: "放大窗口时覆盖了手动设置的列宽") }
        window.setContentSize(NSSize(width: 1000, height: 680))
        try await tick()

        let sizedMarkdown = try await js("window.ink.snapshot()") as? String ?? ""
        guard sizedMarkdown.contains("<!-- inkleaf-table-widths:") else {
            throw CheckError(message: "拖动步骤没有生成 Markdown 列宽标记")
        }

        // Exercise Vditor's normal input processing after the layout-only change.
        _ = try await js("""
        (() => {
          const cell = \(table).rows[1].cells[1], strong = cell.querySelector('strong');
          cell.closest('[contenteditable=true]').focus();
          const range = document.createRange();
          range.selectNodeContents(strong);
          range.collapse(false);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
          return document.execCommand('insertText', false, ' 更新');
        })()
        """)
        let editedWidths = try await widths()
        guard equal(editedWidths, expanded) else {
            throw CheckError(message: "在加粗单元格实际输入后列宽丢失，\(expanded) → \(editedWidths)")
        }
        try await document.save(to: file, ofType: "Markdown", for: .saveOperation)
        let saved = try String(contentsOf: file, encoding: .utf8)
        guard saved.contains("|"), saved.contains("**DawnPalette 更新**"), saved.contains("`DuskPalette`"),
              saved.contains("[说明](https://example.org)"), !saved.contains("<table") else {
            throw CheckError(message: "调宽保存后普通表格、文本或 Markdown 标记丢失")
        }
        _ = try await js("window.ink.load('空白'); true")
        try document.read(from: file, ofType: "Markdown")
        try await eventually("\(table)?.querySelector('strong')?.textContent.includes('更新') && \(table).rows.length === 5", "未能重新打开已编辑表格")
        try await checkBreaks()
        let restored = try await widths()
        guard equal(restored, expanded) else {
            throw CheckError(message: "重开表格的列宽发生变化，\(expanded) → \(restored)；序列化后 \(saved)")
        }
        guard try await js("!document.querySelector('.vditor-wysiwyg [contenteditable=true]').innerText.includes('inkleaf-table-widths')") as? Bool == true else {
            throw CheckError(message: "保存的列宽标记显示在正文中")
        }
        window.setContentSize(NSSize(width: 600, height: 620))
        try await tick()
        let scrolls = try await js("""
        (() => {
          const table = \(table);
          table.scrollLeft = table.scrollWidth;
          return table.scrollLeft > 20 && table.rows[0].cells[2].getBoundingClientRect().right <= table.getBoundingClientRect().right + 2 &&
            document.documentElement.scrollWidth <= innerWidth + 2;
        })()
        """)
        guard scrolls as? Bool == true else { throw CheckError(message: "窄窗未能在表格内横向读到最后一列") }
        let structural = try await web.callAsyncJavaScript("""
        const body = document.querySelector('.vditor-wysiwyg [contenteditable=true]');
        const table = () => body.querySelector('table');
        async function command(column, action) {
          const cell = table().rows[1].cells[column];
          cell.scrollIntoView({block:'center', inline:'center'});
          body.focus();
          getSelection().collapse(cell, 0);
          cell.dispatchEvent(new MouseEvent('click', {bubbles:true}));
          await new Promise(resolve => setTimeout(resolve, 320));
          document.querySelector('#table-edges [data-table-action="' + action.split('-')[0] + '-select"]').click();
          document.querySelector('#table-edges [data-table-action="' + action + '"]').click();
          await new Promise(resolve => setTimeout(resolve, 80));
        }
        const widths = () => [...table().rows[0].cells].map(cell => cell.getBoundingClientRect().width);
        const near = (a,b) => Math.abs(a-b) < 2;
        const initial = widths();
        await command(1, 'col-before');
        const inserted = widths();
        if (inserted.length !== 4 || !initial.every((w,i) => near(w, inserted[i === 0 ? i : i + 1]))) return '在中间加列时已有列宽被移到错误的列';
        await command(1, 'col-delete');
        if (!initial.every((w,i) => near(w, widths()[i]))) return '删除新列后原有列宽发生变化';
        await command(0, 'row-after');
        if (table().rows.length !== 6 || !initial.every((w,i) => near(w, table().rows[2].cells[i].getBoundingClientRect().width))) return '加行后新行与表头列宽不一致';
        const saved = await window.ink.flush();
        window.ink.load(saved);
        if (table().rows.length !== 6 || !initial.every((w,i) => near(w, widths()[i])) ||
            !table().rows[1].cells[1].querySelector('strong')?.textContent.includes('更新')) return '增删行列后重开丢失列宽或格式';
        return true;
        """, arguments: [:], in: nil, contentWorld: .page)
        guard structural as? Bool == true else { throw CheckError(message: "表格结构修改失败 " + String(describing: structural)) }
        try await checkTableWheel(in: web)
    }
}
