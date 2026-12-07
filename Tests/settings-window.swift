import AppKit
import WebKit

@main enum SettingsCheck {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            do { try await verify(); print("PASS · 设置入口、快捷键、排版、跨窗口同步和重新打开"); exit(0) }
            catch { print("FAIL · \(error)"); exit(1) }
        }
        app.run()
    }

    @MainActor static func verify() async throws {
        let resources = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let suite = "InkLeaf.test." + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        func open(_ markdown: String = "") throws -> (MarkdownDocument, EditorWindow) {
            let doc = MarkdownDocument()
            try doc.read(from: Data(markdown.utf8), ofType: "Markdown")
            let window = EditorWindow(document: doc, resources: resources, readingDefaults: defaults, joinOpenDocuments: false)
            doc.addWindowController(window)
            window.showWindow(nil)
            return (doc, window)
        }
        func expect(_ window: EditorWindow, _ expr: String) async throws {
            for _ in 0..<100 {
                if (try? await window.web.evaluateJavaScript(expr)) as? Bool == true { return }
                try await Task.sleep(nanoseconds: 50_000_000)
            }
            throw NSError(domain: "Settings", code: 1, userInfo: [NSLocalizedDescriptionKey: expr])
        }
        let (doc, first) = try open("花园的 fern 标签和苗圃的 fern 标签。")
        try await expect(first, "window.ink?.ready === true")
        try await expect(first, "!!document.querySelector('footer #open-settings')?.getClientRects().length")
        let (otherDoc, second) = try open()
        try await expect(second, "window.ink?.ready === true")
        first.openFind(replace: false)
        try await expect(first, "document.activeElement.name === 'query'")
        _ = try await first.web.evaluateJavaScript("""
            (() => {
              const input = document.activeElement, button = document.querySelector('#open-settings');
              input.value = 'fern';
              input.dispatchEvent(new Event('input', {bubbles:true}));
              document.querySelector('[data-find="next"]').click();
              input.setSelectionRange(1, 2);
              if (button.dispatchEvent(new MouseEvent('mousedown', {bubbles:true, cancelable:true}))) button.focus();
              button.click();
            })()
            """)
        try await expect(first, "document.querySelector('#app-settings').open")
        try await expect(first, """
            (() => {
              if (!window.Highlight || !CSS.highlights || !CSS.supports('selector(::highlight(ink-find-active))')) return true;
              const color = (el, name) => getComputedStyle(el, '::highlight(' + name + ')').backgroundColor;
              return ['ink-find-active','ink-find-results'].every(name =>
                color(document.querySelector('#settings-title'), name) === 'rgba(0, 0, 0, 0)' &&
                color(document.querySelector('.vditor-wysiwyg .vditor-reset p'), name) !== 'rgba(0, 0, 0, 0)');
            })()
            """)
        _ = try await first.web.evaluateJavaScript("document.querySelector('[data-settings-close]').click()")
        try await expect(first, """
            document.activeElement.name === 'query' && document.activeElement.value === 'fern' &&
            document.activeElement.selectionStart === 1 && document.activeElement.selectionEnd === 2 &&
            document.querySelector('#document-find output').textContent === '2 / 2'
            """)
        first.showEditorSettings(nil)
        try await expect(first, "document.activeElement.id === 'settings-tab-general'")
        _ = try await first.web.evaluateJavaScript("""
            (() => {
              let field = document.querySelector('#setting-font-size');
              field.value = '18'; field.dispatchEvent(new Event('change',{bubbles:true}));
              document.querySelector('[data-settings-tab="shortcuts"]').click();
              document.querySelector('[data-shortcut="outlineKey"]').click();
              document.dispatchEvent(new KeyboardEvent('keydown',{key:'F9', bubbles:true}));
              document.querySelector('#app-settings').close();
            })()
            """)
        let size = "getComputedStyle(document.querySelector('.vditor-wysiwyg > .vditor-reset')).fontSize === '18px'"
        try await expect(second, size)
        let (newDoc, reopened) = try open()
        try await expect(reopened, "window.ink?.ready === true")
        try await expect(reopened, size)
        _ = try await reopened.web.evaluateJavaScript("document.dispatchEvent(new KeyboardEvent('keydown',{key:'F9',bubbles:true}))")
        try await expect(reopened, "!document.querySelector('#editor').classList.contains('with-outline')")
        try await expect(reopened, "getComputedStyle(document.querySelector('#open-settings')).display !== 'none'")
        for item in [doc, otherDoc, newDoc] { precondition(!item.isDocumentEdited); item.close() }
    }
}
