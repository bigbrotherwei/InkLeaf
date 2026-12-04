import AppKit
import WebKit

extension Verify {
    @MainActor static func checkTableDelete(in web: WKWebView) async throws {
        guard let window = web.window else { throw CheckError(message: "无法测试表格的键盘输入") }
        window.makeFirstResponder(web)
        let longText = String(repeating: "甲乙丙丁", count: 40)
        let sample = """
        表格之前

        | 字段 | 模式 |
        | --- | --- |
        | 上行 | 上一行末格哨兵 |
        | 与<br>ro<br>独占 | 使用范围 |
        | 下一格 | |
        | 其他 | 甲**加粗**乙 |
        | 长行 | \(longText) |

        表格之后
        """
        let js = """
        const body = document.querySelector('.vditor-wysiwyg [contenteditable=true]');
        const table = body.querySelector('table');
        const cell = table.rows[row].cells[col];
        """
        func sendKey(character: String, code: UInt16, flags: NSEvent.ModifierFlags = []) throws {
            for kind: NSEvent.EventType in [.keyDown, .keyUp] {
                guard let event = NSEvent.keyEvent(with: kind, location: .zero, modifierFlags: flags,
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                    context: nil, characters: character, charactersIgnoringModifiers: character, isARepeat: false,
                    keyCode: code), let receiver = window.firstResponder else {
                    throw CheckError(message: "无法发送删除键")
                }
                if kind == .keyDown { receiver.keyDown(with: event) } else { receiver.keyUp(with: event) }
            }
        }
        func test(_ note: String, row: Int = 2, col: Int = 0, forward: Bool = false, select: String, expect: String) async throws {
            _ = try await web.callAsyncJavaScript("""
            window.ink.load(markdown);
            \(js)
            body.focus();
            cell.scrollIntoView({block:'center'});
            const sel = getSelection();
            \(select)
            window.__beforeDelete = Array.from(table.rows, tr => Array.from(tr.cells, td => td.textContent));
            window.__deleteKey = null;
            window.addEventListener('keydown', event => {
              window.__deleteKey = event.isTrusted ? event.key : null;
            }, {capture:true, once:true});
            return true;
            """, arguments: ["row": row, "col": col, "markdown": sample], in: nil, contentWorld: .page)
            try sendKey(character: forward ? "\u{f728}" : "\u{7f}", code: forward ? 117 : 51, flags: forward ? [.function] : [])
            let actualKey = forward ? "Delete" : "Backspace"
            for _ in 0..<40 {
                if try await web.evaluateJavaScript("window.__deleteKey") as? String == actualKey { break }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            guard try await web.evaluateJavaScript("window.__deleteKey") as? String == actualKey else {
                throw CheckError(message: "未收到真实的 " + actualKey + "，" + note + "，first responder = " + String(describing: window.firstResponder))
            }
            let result = try await web.callAsyncJavaScript("""
            \(js)
            const sel = getSelection();
            const node = sel.anchorNode;
            const active = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('td, th');
            const surroundingIntact = table.rows.length === window.__beforeDelete.length && Array.from(table.rows).every((tr, i) =>
              tr.cells.length === window.__beforeDelete[i].length && Array.from(tr.cells).every((td,j) =>
                (i === row && j === col) || td.textContent === window.__beforeDelete[i][j]));
            if (active === cell && surroundingIntact && (\(expect))) return true;
            return JSON.stringify({active:active?.textContent, offset:sel.anchorOffset, current:cell.innerHTML,
              surroundingIntact, markdown:window.ink.snapshot()});
            """, arguments: ["row": row, "col": col], in: nil, contentWorld: .page)
            guard result as? Bool == true else { throw CheckError(message: note + "：" + String(describing: result)) }
        }

        let afterBreak = "sel.collapse(cell.childNodes[2], 0);"
        try await test("在 ro 行首按删除键", select: afterBreak,
                       expect: "cell.textContent === '与ro独占' && cell.querySelectorAll('br').length === 1 && cell.innerText.startsWith('与ro')")
        try await Task.sleep(nanoseconds: 320_000_000)
        _ = try await web.evaluateJavaScript("window.ink.history('undo'); true")
        guard try await web.evaluateJavaScript("document.querySelector('.vditor-wysiwyg table').rows[2].cells[0].querySelectorAll('br').length === 2") as? Bool == true else {
            throw CheckError(message: "撤销删除后单元格内的手动换行没有恢复")
        }
        try await test("有内容的单元格起点按删除键", select: "sel.collapse(cell.firstChild, 0);",
                       expect: "cell.innerText === '与\\nro\\n独占'")
        try await test("空单元格中按删除键", row: 3, col: 1, select: "sel.collapse(cell, 0);", expect: "!cell.textContent.trim()")
        try await test("删除同一行的一个字符", select: "sel.collapse(cell.childNodes[2], 2);",
                       expect: "cell.textContent === '与r独占'")
        try await test("删除同格内选中的文字", select: "sel.setBaseAndExtent(cell.childNodes[2], 0, cell.childNodes[2], 2);",
                       expect: "cell.textContent === '与独占'")
        try await test("单元格内向前删除字符", forward: true, select: afterBreak, expect: "cell.textContent === '与o独占'")
        try await test("单元格末端向前删除", forward: true, select: "sel.collapse(cell.lastChild, cell.lastChild.length);",
                       expect: "cell.innerText === '与\\nro\\n独占'")
        try await test("加粗文字开头删除前面的字符", row: 4, col: 1, select: "sel.collapse(cell.querySelector('strong').firstChild, 0);",
                       expect: "cell.textContent === '加粗乙' && cell.querySelector('strong')?.textContent === '加粗'")
        try await test("在软折行的行首按退格", row: 5, col: 1, select: """
          const n = cell.firstChild, range = document.createRange();
          function glyphTop(i) {
            range.setStart(n, i); range.setEnd(n, i+1);
            return range.getBoundingClientRect().top;
          }
          const first = glyphTop(0);
          let cut = 1;
          while (cut < n.length && Math.abs(glyphTop(cut) - first) < 2) cut++;
          if (cut === n.length) throw new Error('长单元格未实际折行');
          window.__expectedTableText = n.data.slice(0,cut-1) + n.data.slice(cut);
          sel.collapse(n,cut);
          """, expect: "cell.textContent === window.__expectedTableText && !cell.querySelector('br') && window.ink.snapshot().includes(window.__expectedTableText)")
        try sendKey(character: "\t", code: 48, flags: [.shift])
        try await Task.sleep(nanoseconds: 100_000_000)
        guard try await web.evaluateJavaScript("""
        (() => {
          const node = getSelection().anchorNode;
          return (node?.nodeType === 1 ? node : node?.parentElement)?.closest('td')?.textContent === '长行';
        })()
        """) as? Bool == true else { throw CheckError(message: "Shift+Tab 没有导航至前一格") }
        try sendKey(character: "\t", code: 48)
        try await Task.sleep(nanoseconds: 100_000_000)
        guard try await web.evaluateJavaScript("""
        (() => {
          const node = getSelection().anchorNode;
          return (node?.nodeType === 1 ? node : node?.parentElement)?.closest('td')?.textContent === window.__expectedTableText;
        })()
        """) as? Bool == true else { throw CheckError(message: "Tab 没有导航至后一格") }
        try await checkScrolledTableHistory(in: web, key: sendKey)
        try await checkTableHistoryAfterReflow(in: web, key: sendKey)
        try await checkIndependentTableDeletes(in: web, key: sendKey)
        try await checkProseDeleteHistory(in: web, key: sendKey)
    }

    @MainActor private static func checkScrolledTableHistory(in web: WKWebView,
        key: (String, UInt16, NSEvent.ModifierFlags) throws -> Void) async throws {
        let filler = Array(repeating: "说明文字", count: 42).joined(separator: "\n\n")
        let wideRow = "| " + Array(repeating: "横向阅读列", count: 18).joined(separator: " | ") + " |"
        let separator = "| " + Array(repeating: "---", count: 18).joined(separator: " | ") + " |"
        let wide = [wideRow, separator, wideRow, wideRow].joined(separator: "\n")
        let grid = "| 行 | 内容 |\n| --- | --- |\n| 中间 | 保留临时内容结尾 |"
        let fixture = [filler, wide, filler, grid, filler, wide, filler].joined(separator: "\n\n")
        enum CellEdit { case deletion, insertion, replacement }
        let cases: [(route: String, edit: CellEdit, readingTable: Int)] = [
            ("Ctrl+Z", .deletion, 2), ("Ctrl+Z", .insertion, 0), ("Ctrl+Z", .replacement, 2),
            ("编辑菜单", .deletion, 2), ("工具栏", .deletion, 0)
        ]
        for (route, edit, readingTable) in cases {
            func inspect(_ script: String, _ extra: [String: Any] = [:]) async throws -> Any? {
                let address = """
                const body = editor.vditor.wysiwyg.element, tables = body.querySelectorAll('table');
                const cell = tables[1].rows[1].cells[1], reading = tables[readingTable];
                """
                return try await web.callAsyncJavaScript(address + "\n" + script,
                    arguments: extra.merging(["readingTable":readingTable]) { _, n in n },
                    in: nil, contentWorld: .page)
            }
            _ = try await web.callAsyncJavaScript("window.ink.load(markdown); return true", arguments: ["markdown": fixture], in: nil, contentWorld: .page)
            try await Task.sleep(nanoseconds: 240_000_000)
            _ = try await inspect("""
            body.focus(); cell.scrollIntoView({block:'center'});
            getSelection().setBaseAndExtent(cell.firstChild, 2, cell.firstChild, end);
            return true;
            """, ["end": edit == .insertion ? 2 : 6])
            let edited: String
            switch edit {
            case .deletion:
                try key("\u{7f}", 51, [])
                edited = "保留结尾"
            case .insertion, .replacement:
                try key("x", 7, [])
                edited = edit == .insertion ? "保留x临时内容结尾" : "保留x结尾"
            }
            try await Task.sleep(nanoseconds: 20_000_000)
            let actual = try await inspect("return cell.textContent") as? String
            guard actual == edited else {
                throw CheckError(message: "\(route) · \(edit) 表格编辑未生效 · " + String(describing: actual))
            }
            // Keep the caret in the edited cell while the reader scrolls several screens away.
            // Cover both sides of the editor's deferred history checkpoint.
            if route != "Ctrl+Z" || edit == .replacement { try await Task.sleep(nanoseconds: 300_000_000) }
            for action in ["undo", "redo"] {
                guard let view = try await inspect("""
                reading.scrollIntoView({block:'center'});
                body.scrollTop += offset; reading.scrollLeft = horizontal;
                const gap = Math.abs(cell.getBoundingClientRect().top - reading.getBoundingClientRect().top);
                return gap > body.clientHeight && reading.scrollLeft >= 80 ?
                  {top:body.scrollTop, anchor:reading.getBoundingClientRect().top, left:reading.scrollLeft} : null;
                """, ["offset":action == "undo" ? 15 : -40, "horizontal":action == "undo" ? 90 : 150]) as? [String: Double] else {
                    throw CheckError(message: route + " 未能滚动到远处的宽表")
                }
                switch route {
                case "编辑菜单":
                    guard let window = web.window?.windowController as? EditorWindow else { throw CheckError(message: "编辑菜单没有文档窗口") }
                    let item = NSMenuItem()
                    item.tag = action == "undo" ? 0 : 1
                    window.historyAction(item)
                case "工具栏":
                    _ = try await inspect("editor.vditor.toolbar.elements[action].querySelector('button').click(); return true", ["action":action])
                default:
                    try key("z", 6, action == "undo" ? .control : [.control, .shift])
                }
                try await Task.sleep(nanoseconds: 300_000_000)
                let check = try await inspect("""
                const actual = {top:body.scrollTop, anchor:reading.getBoundingClientRect().top, left:reading.scrollLeft};
                if (cell.textContent === text && Object.keys(view).every(k => Math.abs(actual[k] - view[k]) <= 2)) return true;
                return JSON.stringify({text:cell.textContent, expected:text, actual, view});
                """, ["text":action == "undo" ? "保留临时内容结尾" : edited, "view":view])
                guard check as? Bool == true else { throw CheckError(message: "\(route) · \(edit) · \(action) 后的文字或阅读位置有误 · " + String(describing: check)) }
            }
        }
    }

    @MainActor private static func checkTableHistoryAfterReflow(in web: WKWebView,
        key: (String, UInt16, NSEvent.ModifierFlags) throws -> Void) async throws {
        let long = String(repeating: "一二三四五六七八九十", count: 72)
        let rows = (1...60).map { "| 项目 \($0) | 说明 \($0) |" }.joined(separator: "\n")
        let tail = (1...60).map { "后文 \($0)" }.joined(separator: "\n\n")
        let fixture = "| 名称 | 状态 |\n| --- | --- |\n| 编辑 | 起\(long)尾 |\n" + rows + "\n\n" + tail
        _ = try await web.callAsyncJavaScript("window.ink.load(markdown); return true", arguments:["markdown":fixture], in:nil, contentWorld:.page)
        try await Task.sleep(nanoseconds: 240_000_000)
        func inspect(_ script: String, _ args: [String: Any] = [:]) async throws -> Any? {
            let address = """
            const body = editor.vditor.wysiwyg.element, table = body.querySelector('table');
            const cell = table.rows[1].cells[1];
            const target = inTable ? table.rows[30] : Array.from(body.querySelectorAll('p')).find(p => p.textContent === '后文 33');
            """
            return try await web.callAsyncJavaScript(address + "\n" + script,
                arguments: ["inTable":false].merging(args) { _, n in n }, in:nil, contentWorld:.page)
        }
        guard let tall = try await inspect("""
        body.focus(); const n = cell.firstChild;
        getSelection().setBaseAndExtent(n, 1, n, n.length-1);
        return cell.getBoundingClientRect().height;
        """) as? Double else { throw CheckError(message: "无法测量长单元格") }
        try key("\u{7f}", 51, [])
        try await Task.sleep(nanoseconds: 260_000_000)
        guard try await inspect("return cell.textContent === '起尾' && tall - cell.getBoundingClientRect().height > 60", ["tall":tall]) as? Bool == true else {
            throw CheckError(message: "删除长文本后表格行高没有明显缩小")
        }
        // Undo from a paragraph below the table. Redo from a later row inside the same table.
        for redo in [false,true] {
            guard let y = try await inspect("""
            body.scrollTop += target.getBoundingClientRect().top - body.getBoundingClientRect().top - 180;
            return target.getBoundingClientRect().top;
            """, ["inTable":redo]) as? Double else { throw CheckError(message: "无法测量阅读位置") }
            try key("z", 6, redo ? [.control,.shift] : .control)
            try await Task.sleep(nanoseconds: 260_000_000)
            let result = try await inspect("""
            const actual = target.getBoundingClientRect().top;
            return cell.textContent === expected && Math.abs(actual-y) <= 1 ? true :
                JSON.stringify({reader:target.textContent, actual,y, chars:cell.textContent.length});
            """, ["inTable":redo, "y":y, "expected":redo ? "起尾" : "起"+long+"尾"])
            guard result as? Bool == true else {
                throw CheckError(message: "表格行高变化后正在阅读的内容移动了 · " + String(describing: result))
            }
        }
    }

    @MainActor private static func checkIndependentTableDeletes(in web: WKWebView,
        key: (String, UInt16, NSEvent.ModifierFlags) throws -> Void) async throws {
        let setup = """
        const columns = Array(14).fill('列'), filler = Array(40).fill('说明文字').join('\\n\\n');
        const grid = n => [columns, columns.map(()=>'---'),
          ...Array.from({length:12},(_,row)=>columns.map((_,col)=>'表'+n+'数据'+row+'示例'+col+'末'))]
          .map(row=>'| '+row.join(' | ')+' |').join('\\n');
        window.ink.load(['开头', filler, grid(1), filler, grid(2), filler].join('\\n\\n'));
        const body = editor.vditor.wysiwyg.element;
        body.focus(); getSelection().collapse(body.firstElementChild.firstChild, 2);
        return true;
        """
        _ = try await web.callAsyncJavaScript(setup, arguments: [:], in: nil, contentWorld: .page)
        try await Task.sleep(nanoseconds: 240_000_000)
        try key("x", 7, [])
        func measure(_ script: String, table: Int, extra: [String: Any] = [:]) async throws -> Any? {
            let base = """
            const body = editor.vditor.wysiwyg.element, table = body.querySelectorAll('table')[index];
            const cell = table.rows[7].cells[12], sel = getSelection();
            """
            return try await web.callAsyncJavaScript(base + "\n" + script, arguments: extra.merging(["index":table]) { _, n in n },
                                                     in: nil, contentWorld: .page)
        }
        for i in 0..<2 {
            // These independent edits intentionally happen before Vditor's undo timer.
            guard let left = try await measure("""
            cell.scrollIntoView({block:'center',inline:'center'});
            sel.setBaseAndExtent(cell.firstChild, 4, cell.firstChild, 1);
            return table.scrollLeft;
            """, table: i) as? Double, left > 100 else {
                throw CheckError(message: "宽表历史测试没有滚动到右侧")
            }
            try key("\u{7f}", 51, [])
            try await Task.sleep(nanoseconds: 20_000_000)
            guard try await measure("return cell.textContent === '表6示例12末'", table: i) as? Bool == true else {
                let detail = try await measure("return JSON.stringify([cell.textContent, sel.toString(), body.firstElementChild.textContent])", table:i)
                throw CheckError(message: "连续跨表编辑时，反向选中的三个字未被删除 · " + String(describing: detail))
            }
        }
        for (step, i) in [1,0,0,1].enumerated() {
            let redo = step >= 2
            let position = "return [body.scrollTop, ...Array.from(body.querySelectorAll('table'), t => t.scrollLeft)];"
            guard let view = try await measure(position, table: i) as? [Double] else {
                throw CheckError(message: "无法读取连续跨表编辑的滚动位置")
            }
            try key("z", 6, redo ? [.control, .shift] : .control)
            try await Task.sleep(nanoseconds: 100_000_000)
            let result = try await measure("""
            const current = body.firstElementChild.textContent;
            const removed = (index+1) + '数据', expected = redo ? '表6示例12末' : '表' + removed + '6示例12末';
            const actual = [body.scrollTop, ...Array.from(body.querySelectorAll('table'), t => t.scrollLeft)];
            return current === '开头x' && cell.contains(sel.anchorNode) && cell.contains(sel.focusNode) &&
              (redo ? sel.isCollapsed : sel.toString() === removed) && cell.textContent === expected &&
              actual.every((n,k) => Math.abs(n-view[k]) <= 2) ? true :
              JSON.stringify({current,text:cell.textContent,selection:sel.toString(),actual,view});
            """, table: i, extra: ["view":view, "redo":redo])
            guard result as? Bool == true else { throw CheckError(message: "连续撤销重做未还原对应表格的内容、选区或视口 · " + String(describing: result)) }
        }
    }

}
