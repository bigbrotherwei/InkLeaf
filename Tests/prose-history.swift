import AppKit
import WebKit

extension Verify {
    private static let proseSelection = """
    const body = editor.vditor.wysiwyg.element, sel = getSelection(), paragraphs = body.querySelectorAll('p');
    function offset(node, position) {
      const p = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('p');
      if (!p || !body.contains(p)) return null;
      const r = document.createRange();
      r.selectNodeContents(p); r.setEnd(node, position);
      return [Array.prototype.indexOf.call(paragraphs, p), r.toString().length];
    }
    """

    @MainActor static func checkProseDeleteHistory(in web: WKWebView,
        key: (String, UInt16, NSEvent.ModifierFlags) throws -> Void) async throws {
        let padding = (1...60).map { "正文第 \($0) 段" }.joined(separator: "\n\n")
        let prefix = String(repeating: "用于测试换行的普通文字", count: 90)
        let sample = [padding, prefix + "保留临时内容结尾", "头段保留待删除", "跨段文本继续写", padding].joined(separator: "\n\n")
        let common = proseSelection + "\nconst target = paragraphs[scenario === '跨段删除' ? 61 : 60];"
        for scenario in ["跨段删除", "长段单字退格", "首次编辑删除选区"] {
            let base = ["scenario":scenario, "prefix":prefix]
            func js(_ script: String, _ extra: [String: Any] = [:]) async throws -> Any? {
                try await web.callAsyncJavaScript(common + "\n" + script, arguments: extra.merging(base) { _, v in v },
                                                  in: nil, contentWorld: .page)
            }
            _ = try await web.callAsyncJavaScript("window.ink.load(markdown); return true",
                arguments: ["markdown":sample], in: nil, contentWorld: .page)
            try await Task.sleep(nanoseconds: 260_000_000)
            if scenario != "首次编辑删除选区" {
                _ = try await js("body.focus(); sel.collapse(paragraphs[0].firstChild,0); return true")
                try key("x", 7, [])
                try await Task.sleep(nanoseconds: 260_000_000)
            }
            guard let originalTop = try await js("""
            body.focus();
            if (scenario === '跨段删除') {
              sel.setBaseAndExtent(paragraphs[62].firstChild,4,target.firstChild,4);
            } else {
              const n = target.firstChild, end = prefix.length + 6;
              sel.setBaseAndExtent(n, end, n, scenario === '长段单字退格' ? end : end-4);
            }
            const r = sel.getRangeAt(0).cloneRange();
            r.collapse(false);
            const b = body.getBoundingClientRect();
            body.scrollTop += r.getBoundingClientRect().top - b.top - b.height * 0.57;
            return body.scrollTop > body.clientHeight ? body.scrollTop : null;
            """) as? Double else { throw CheckError(message: scenario + " 场景未滚动到文档深处") }
            try key("\u{7f}", 51, [])
            let expectedDeleted = scenario == "跨段删除" ? "头段保留继续写" :
                prefix + (scenario == "长段单字退格" ? "保留临时内结尾" : "保留结尾")
            guard let editedTop = try await js("""
            return target.textContent === expected && sel.isCollapsed ? body.scrollTop : null;
            """, ["expected":expectedDeleted]) as? Double else {
                throw CheckError(message: scenario + " 的真实退格未删除预期文字")
            }
            if scenario == "长段单字退格" { try await Task.sleep(nanoseconds: 260_000_000) }
            for redo in [false, true] {
                if scenario == "长段单字退格" {
                    _ = try await js("editor.vditor.toolbar.elements[action].querySelector('button').click(); return true",
                                     ["action":redo ? "redo" : "undo"])
                } else {
                    try key("z", 6, redo ? [.control,.shift] : .control)
                }
                try await Task.sleep(nanoseconds: 260_000_000)
                let result = try await js("""
                const across = scenario === '跨段删除', single = scenario === '长段单字退格';
                const anchor = offset(sel.anchorNode, sel.anchorOffset), focus = offset(sel.focusNode, sel.focusOffset);
                const original = across ? '头段保留待删除' : prefix + '保留临时内容结尾';
                const wantedAnchor = across ? (redo ? [61,4] : [62,4]) : [60,prefix.length + (redo ? (single ? 5 : 2) : 6)];
                const wantedFocus = across ? [61,4] : [60,prefix.length + (single ? (redo ? 5 : 6) : 2)];
                if (target.textContent === (redo ? expected : original) &&
                    (!across || redo || paragraphs[62].textContent === '跨段文本继续写') &&
                    String(anchor) === String(wantedAnchor) && String(focus) === String(wantedFocus) &&
                    Math.abs(body.scrollTop - top) <= 4 &&
                    (scenario === '首次编辑删除选区' || paragraphs[0].textContent === 'x正文第 1 段')) return true;
                return JSON.stringify({anchor,focus,wantedAnchor,wantedFocus,scroll:body.scrollTop,expectedScroll:top,
                  excerpt:target.textContent.slice(-18),selected:sel.toString().slice(0,24)});
                """, ["redo":redo, "expected":expectedDeleted, "top":redo ? editedTop : originalTop])
                guard result as? Bool == true else {
                    throw CheckError(message: scenario + (redo ? " 重做" : " 撤销") + " 后正文、选区或滚动位置不正确 · " + String(describing: result))
                }
            }
        }
        try await checkMultiPageDeleteHistory(in: web, key: key)
        try await checkRepeatedUndoPosition(in: web, key: key)
        try await checkLongLineEditing(in: web, key: key)
    }

    @MainActor private static func checkRepeatedUndoPosition(in web: WKWebView,
        key: (String, UInt16, NSEvent.ModifierFlags) throws -> Void) async throws {
        func js(_ script: String) async throws -> Any? {
            try await web.callAsyncJavaScript(proseSelection + "\n" + script, arguments: [:], in: nil, contentWorld: .page)
        }
        _ = try await js("""
        window.ink.load(Array.from({length:100}, (_, i) => '海岸线观察记录第' + i + '段').join('\\n\\n'));
        const p = body.querySelectorAll('p')[50];
        body.focus(); sel.collapse(p.firstChild, 6); p.scrollIntoView({block:'center'});
        return true;
        """)
        for _ in 0..<5 {
            // Simulate a small caret reveal between beforeinput and the settled edit.
            _ = try await js("body.addEventListener('input', () => body.scrollTop += 5, {once:true}); return true")
            try key("\u{7f}", 51, [])
            _ = try await js("checkpointPendingEdits(editor); return true")
        }
        guard let top = try await js("return body.scrollTop") as? Double, top > 0 else {
            throw CheckError(message: "没有滚动到文档中间")
        }
        for step in 1...5 {
            try key("z", 6, .control)
            try await Task.sleep(nanoseconds: 70_000_000)
            guard try await js("return paragraphs[50].textContent.length === \(step + 6) && Math.abs(body.scrollTop - \(top)) <= 1") as? Bool == true else {
                throw CheckError(message: "连续撤销第 \(step) 次时正文或阅读位置改变")
            }
        }
    }

    @MainActor private static func checkLongLineEditing(in web: WKWebView,
        key: (String, UInt16, NSEvent.ModifierFlags) throws -> Void) async throws {
        let setup = """
        const body = editor.vditor.wysiwyg.element, p = body.querySelector('p'), selection = getSelection();
        """
        func js(_ script: String) async throws -> Any? {
            try await web.callAsyncJavaScript(setup + "\n" + script, arguments:[:], in:nil, contentWorld:.page)
        }
        _ = try await web.evaluateJavaScript("window.ink.load('首' + '段落'.repeat(450) + '尾'); true")
        let firstTop = try await js("""
        body.focus(); selection.collapse(p.firstChild,1);
        return selection.getRangeAt(0).getBoundingClientRect().top - p.getBoundingClientRect().top;
        """) as? Double
        try key("\u{f701}", 125, [.function, .numericPad])
        try await Task.sleep(nanoseconds: 160_000_000)
        let geometry = """
        const caret = selection.getRangeAt(0).getBoundingClientRect(), viewport = body.getBoundingClientRect();
        const shown = p.contains(selection.focusNode) && caret.height && caret.left >= viewport.left-2 && caret.right <= viewport.right+2 &&
          caret.top >= viewport.top-2 && caret.bottom <= viewport.bottom+2;
        """
        guard let firstTop, let next = try await js(geometry + """
        return shown ? [caret.top-p.getBoundingClientRect().top, selection.focusOffset] : null;
        """) as? [Double], next[0] > firstTop + 4, next[1] > 1, next[1] < 902 else {
            throw CheckError(message:"向下方向键没有移至同一段的下一条显示行")
        }
        for _ in 0..<15 { try key("x", 7, []) }
        try await Task.sleep(nanoseconds: 240_000_000)
        guard try await js(geometry + """
        const original = '首' + '段落'.repeat(450) + '尾', i = \(Int(next[1]));
        const expected = original.slice(0,i) + 'x'.repeat(15) + original.slice(i);
        return shown && p.textContent === expected && (await window.ink.flush()).trimEnd() === expected;
        """) as? Bool == true else {
            throw CheckError(message:"在软折行中继续输入后，正文、光标或保存的原始行有误")
        }
    }

    @MainActor private static func checkMultiPageDeleteHistory(in web: WKWebView,
        key: (String, UInt16, NSEvent.ModifierFlags) throws -> Void) async throws {
        func js(_ script: String, _ args: [String: Any] = [:]) async throws -> Any? {
            try await web.callAsyncJavaScript(proseSelection + "\n" + script, arguments: args, in: nil, contentWorld: .page)
        }
        _ = try await js("""
        window.ink.load(Array.from({length:190}, (_,i) => '段落' + i + '，描述内容可以继续阅读。').join('\\n\\n'));
        return true;
        """)
        try await Task.sleep(nanoseconds: 260_000_000)
        guard let start = try await js("""
        body.focus();
        sel.setBaseAndExtent(paragraphs[45].firstChild, 2, paragraphs[121].firstChild, 4);
        paragraphs[121].scrollIntoView({block:'center'});
        return {top:body.scrollTop, text:sel.toString()};
        """) as? [String: Any], let originalTop = start["top"] as? Double, let selected = start["text"] as? String else {
            throw CheckError(message: "未能创建跨越多屏的向下选区")
        }
        try key("\u{7f}", 51, [])
        try await Task.sleep(nanoseconds: 40_000_000)
        guard let editedTop = try await js("""
        return paragraphs.length === 114 && paragraphs[45].textContent === '段落1，描述内容可以继续阅读。' &&
          sel.isCollapsed && String(offset(sel.focusNode,sel.focusOffset)) === '45,2' &&
          originalTop - body.scrollTop > body.clientHeight ? body.scrollTop : null;
        """, ["originalTop":originalTop]) as? Double else {
            throw CheckError(message: "跨屏删除场景未合并 76 段或未把光标滚动至删除起点")
        }
        for redo in [false,true] {
            try key("z", 6, redo ? [.control,.shift] : .control)
            // WebKit may scroll to the range's start after the key event has returned.
            try await Task.sleep(nanoseconds: 260_000_000)
            let result = try await js("""
            const a = offset(sel.anchorNode,sel.anchorOffset), f = offset(sel.focusNode,sel.focusOffset);
            if (Math.abs(body.scrollTop - top) <= 4 && String(a) === '45,2' &&
                String(f) === (redo ? '45,2' : '121,4') && sel.toString() === (redo ? '' : selected) &&
                paragraphs.length === (redo ? 114 : 190)) return true;
            return JSON.stringify({scroll:body.scrollTop,expectedScroll:top,anchor:a,focus:f,paragraphs:paragraphs.length});
            """, ["redo":redo, "top":redo ? editedTop : originalTop, "selected":selected])
            guard result as? Bool == true else {
                throw CheckError(message: "跨屏" + (redo ? "重做" : "撤销") + "未还原选区和阅读位置 · " + String(describing: result))
            }
        }
    }
}
