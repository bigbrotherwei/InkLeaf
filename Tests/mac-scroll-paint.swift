import AppKit
import ScreenCaptureKit
import WebKit

// Inspect only the editor in this test process's window. Keep measurements,
// never screenshots. Dark glyphs and chart marks survive the selection tint.
@available(macOS 14.4, *)
private final class PageFrames: NSObject, SCStreamOutput {
    struct Frame {
        let rows: [Int]
        let gap: Range<Int>
        let inkSignature: Int
        let wordTint: Double
        let marginTint: Double
        let time: Double
        var emptyBand: Double { Double(gap.count) / Double(rows.count) }
    }
    let crop: CGRect, word: CGRect, margin: CGRect
    var frames = [Frame]()
    init(crop: CGRect, word: CGRect, margin: CGRect) { self.crop = crop; self.word = word; self.margin = margin }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        // Idle and suspended ScreenCaptureKit samples do not represent a new painted frame.
        guard type == .screen,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = attachments.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue,
              let pixels = CMSampleBufferGetImageBuffer(sample) else { return }
        CVPixelBufferLockBaseAddress(pixels, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixels, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(pixels) else { return }
        let bytes = base.assumingMemoryBound(to: UInt8.self), pitch = CVPixelBufferGetBytesPerRow(pixels)
        let bounds = CGRect(x: 0, y: 0, width: CVPixelBufferGetWidth(pixels), height: CVPixelBufferGetHeight(pixels))
        let region = crop.intersection(bounds).integral
        guard !region.isEmpty else { return }
        var gap = 0..<0, empty = 0, signature = 0
        var rows = [Int]()
        for y in Int(region.minY)..<Int(region.maxY) {
            var ink = 0
            for x in stride(from: Int(region.minX), to: Int(region.maxX), by: 2) {
                let offset = y * pitch + x * 4
                if min(bytes[offset], bytes[offset+1], bytes[offset+2]) < 136 { ink += 1 }
            }
            rows.append(ink)
            empty = ink >= 2 ? 0 : empty + 1
            if empty > gap.count { gap = (rows.count - empty)..<rows.count }
            signature = (signature &* 31) &+ ink
        }
        func tint(_ rect: CGRect) -> Double {
            let r = rect.intersection(bounds).integral
            guard !r.isEmpty else { return 0 }
            var blue = 0
            for y in Int(r.minY)..<Int(r.maxY) {
                for x in Int(r.minX)..<Int(r.maxX) {
                    let i = y*pitch + x*4
                    if Int(bytes[i])-Int(bytes[i+2]) > 20 && Int(bytes[i])-Int(bytes[i+1]) > 8 && bytes[i+2] > 110 { blue += 1 }
                }
            }
            return Double(blue)/(r.width*r.height)
        }
        frames.append(Frame(rows: rows, gap: gap, inkSignature: signature, wordTint: tint(word),
                            marginTint: tint(margin), time: CMSampleBufferGetPresentationTimeStamp(sample).seconds))
    }
}

extension Verify {
    static func startPaintWatchdog() {
        // A locked or hidden desktop can suspend WebKit animation frames and
        // window capture callbacks indefinitely, including during test startup.
        DispatchQueue.global().asyncAfter(deadline: .now() + 45) {
            FileHandle.standardError.write(Data("FAIL · Visible editor frame test timed out. Check that the Mac desktop is visible.\n".utf8))
            exit(1)
        }
    }

    @MainActor static func checkScrollPaint(in web: WKWebView, window: NSWindow, source: String,
                                            selectDocument: () async throws -> Void, copy: () throws -> Void) async throws {
        guard #available(macOS 14.4, *) else { print("SKIP · Window capture requires macOS 14.4"); return }
        // Retain the fictional Markdown and its tables. Give each illustration
        // its own vector text/line geometry, as a bitmap has different paint costs.
        var plate = 0
        let fixture = source.components(separatedBy: "\n").map { line -> String in
            guard line.hasPrefix("![") else { return line }
            plate += 1
            let rows = (0..<22).map { i in
                let y = 18 + i*17
                return "<path d='M10 \(y) H790' stroke='#cbd5e1'/><rect x='165' y='\(y-8)' width='\(30+(17*plate+29*i)%550)' height='6' fill='#37619a'/><text x='14' y='\(y)' font-size='12'>Lunar atlas \(plate) / \(i)</text>"
            }.joined()
            let svg = "<svg xmlns='http://www.w3.org/2000/svg' width='800' height='396'>\(rows)</svg>"
            return "<img alt=\"Atlas \(plate)\" width=\"800\" src=\"data:image/svg+xml;base64,\(Data(svg.utf8).base64EncodedString())\">"
        }.joined(separator: "\n")
        guard plate == 20 else { throw CheckError(message: "Unexpected number of charts in paint fixture") }
        let geometry = try await web.callAsyncJavaScript("""
            ink.load(fixture);
            const b=editor.vditor.wysiwyg.element, images=[...b.querySelectorAll('img')];
            if(images.length!==20) throw Error('Missing charts');
            await Promise.all(images.map(i=>i.decode()));
            b.focus({preventScroll:true}); const p=b.querySelector('p'), w=document.createRange();
            w.setStart(p.firstChild,0); w.setEnd(p.firstChild,5);
            getSelection().collapse(p.firstChild,0);
            const r=b.getBoundingClientRect(), q=p.getBoundingClientRect(), t=w.getBoundingClientRect();
            return [r.x+18,r.y+12,r.width-36,r.height-24,t.x,t.y,t.width,t.height,q.right-40,t.y,20,t.height];
            """, arguments: ["fixture":fixture], in: nil, contentWorld: .page)
        let windows = try await SCShareableContent.currentProcess.windows
        guard let target = windows.first(where: { $0.windowID == CGWindowID(window.windowNumber) }),
              let rect = geometry as? [CGFloat], rect.count == 12 else { throw CheckError(message: "Cannot locate the editor window") }
        let viewport = web.convert(web.bounds, to: nil), zoom = web.pageZoom
        let config = SCStreamConfiguration()
        config.width = Int(window.frame.width / 2); config.height = Int(window.frame.height / 2)
        config.minimumFrameInterval = CMTime(value: 1, timescale: 60)
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.showsCursor = false; config.ignoreShadowsSingleWindow = true
        func captureRect(_ i: Int) -> CGRect {
            CGRect(x: (viewport.minX+rect[i]*zoom)/2, y: (window.frame.height-viewport.maxY+rect[i+1]*zoom)/2,
                   width: rect[i+2]*zoom/2, height: rect[i+3]*zoom/2)
        }
        let output = PageFrames(crop: captureRect(0),word: captureRect(4),margin: captureRect(8))
        let queue = DispatchQueue(label: "InkLeaf.Tests.ScrollPaint")
        let stream = SCStream(filter: SCContentFilter(desktopIndependentWindow: target), configuration: config, delegate: nil)
        try stream.addStreamOutput(output, type: .screen, sampleHandlerQueue: queue)
        try await stream.startCapture()
        do {
            let location = web.convert(NSPoint(x: (rect[0]+rect[2]/2)*zoom,
                y: web.isFlipped ? (rect[1]+40)*zoom : web.bounds.height-(rect[1]+40)*zoom), to: nil)
            guard let receiver = window.contentView?.hitTest(location), let screen = NSScreen.screens.first else {
                throw CheckError(message: "No native wheel receiver")
            }
            func settle(at top: Int) async throws {
                _ = try await web.callAsyncJavaScript("""
                    const b=editor.vditor.wysiwyg.element; b.scrollTop=top;
                    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
                    """, arguments: ["top":top], in: nil, contentWorld: .page)
                try await Task.sleep(nanoseconds: 120_000_000)
            }
            for selected in [false, true] {
                if selected { try await selectDocument() }
                let start = selected ? 6000 : 800
                try await settle(at: start)
                let first = queue.sync { output.frames.count }
                for _ in 0..<60 {
                    guard let cg = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1,
                                           wheel1: -100, wheel2: 0, wheel3: 0) else { throw CheckError(message: "Cannot construct wheel event") }
                    cg.location = CGPoint(x: location.x, y: screen.frame.maxY-location.y)
                    guard let event = NSEvent(cgEvent: cg) else { throw CheckError(message: "Invalid wheel event") }
                    receiver.scrollWheel(with: event)
                    try await Task.sleep(nanoseconds: 16_000_000)
                }
                let frames = queue.sync { Array(output.frames.dropFirst(first)) }
                let top = try await web.evaluateJavaScript("editor.vditor.wysiwyg.element.scrollTop") as? Double ?? 0
                guard top > Double(start+1000), Set(frames.map(\.inkSignature)).count >= 5 else {
                    throw CheckError(message: "Wheel input did not visibly move through the document")
                }
                // Sample the same route at rest after the run so reference
                // collection cannot prepaint newly exposed tiles for the test.
                var reference = 0.0
                var atlas = [Int]()
                let scale = zoom * CGFloat(config.height) / window.frame.height
                // Overlap adjacent reference viewports so an ordinary table or chart
                // margin cannot fall entirely between two stationary samples.
                let step = max(1, Int(rect[3] / 2))
                let positions = Array(stride(from: start, to: Int(top), by: step)) + [Int(top)]
                for position in positions {
                    try await settle(at: position)
                    guard let resting = queue.sync(execute: { output.frames.last }) else { throw CheckError(message: "No visible reference frame") }
                    reference = max(reference, resting.emptyBand)
                    let offset = Int((CGFloat(position-start)*scale).rounded())
                    if atlas.count < offset+resting.rows.count {
                        atlas.append(contentsOf: repeatElement(0, count: offset+resting.rows.count-atlas.count))
                    }
                    atlas.replaceSubrange(offset..<offset+resting.rows.count, with: resting.rows)
                }
                guard reference < 0.30 else { throw CheckError(message: "Fixture has an unexpected empty area at rest") }
                let limit = max(0.16, reference + 0.08)
                let measured = String(format: "selected=%@ · %d frames · still %.0f%% · moving %.0f%%",
                    String(selected), frames.count, 100*reference, 100*(frames.map(\.emptyBand).max() ?? 0))
                var previous: Double?, missingFrames = 0, unlocated = 0, longest = 0.0, firstMissing = 0.0
                for frame in frames {
                    guard frame.emptyBand > limit else { previous = nil; continue }
                    // Identify the visible document position from ink above and below the band.
                    // Bright areas in an illustration or naturally blank table margins are valid.
                    let outside = stride(from: 0, to: frame.rows.count, by: 3).filter { !frame.gap.contains($0) }
                    var best = 1.0, location = 0
                    if outside.contains(where: { frame.rows[$0] >= 2 }) {
                        for offset in 0...atlas.count-frame.rows.count {
                            var error = 0, ink = 0
                            for i in outside {
                                let actual = frame.rows[i], expected = atlas[offset+i]
                                error += abs(actual-expected); ink += actual+expected
                            }
                            let score = Double(error)/Double(max(1,ink))
                            if score < best { best = score; location = offset }
                        }
                    }
                    let entirelyBlank = frame.emptyBand > 0.85 && frame.rows.reduce(0,+) < 16
                    if !entirelyBlank && best > 0.45 { unlocated += 1; previous = nil; continue }
                    let expected = frame.gap.reduce(0) { $0+atlas[location+$1] }
                    let actual = frame.rows[frame.gap].reduce(0,+)
                    guard entirelyBlank || (expected > 40 && actual*6 < expected) else { previous = nil; continue }
                    if previous == nil { firstMissing = frame.time }
                    longest = max(longest,frame.time-firstMissing)
                    previous = frame.time; missingFrames += 1
                }
                let comparison = String(format: "%@ · %d frames missing reference ink · longest %.0f ms · %d unlocated", measured,missingFrames,1000*longest,unlocated)
                print("paint · " + comparison)
                guard longest == 0 else { throw CheckError(message: "Successive frames lost reference ink · " + comparison) }
                guard unlocated < max(2,frames.count/8) else { throw CheckError(message:"Could not match moving frames to static content · " + comparison) }
            }
            try await settle(at: 0)
            let full = try await web.evaluateJavaScript("""
                (()=>{const b=editor.vditor.wysiwyg.element,s=getSelection();
                return s.containsNode(b.firstElementChild,true)&&s.containsNode(b.lastElementChild,true)})()
                """) as? Bool
            guard full == true, let frame = queue.sync(execute:{ output.frames.last }), frame.wordTint > 0.12, frame.marginTint > 0.6 else {
                throw CheckError(message:"Full selection did not visibly cover the paragraph and its margin")
            }
            try copy()
            for _ in 0..<80 {
                if NSPasteboard.general.string(forType: .string) == fixture { break }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            guard NSPasteboard.general.string(forType: .string) == fixture else { throw CheckError(message: "Full copy after scrolling lost Markdown") }
            _ = try await web.callAsyncJavaScript("""
                const p=editor.vditor.wysiwyg.element.querySelector('p');
                const word=[...p.childNodes].find(n=>n.nodeType===3 && n.length>=5);
                if(!word) throw Error('Missing sample word');
                getSelection().setBaseAndExtent(word,0,word,5); return true;
                """, arguments: [:], in: nil, contentWorld: .page)
            try await settle(at: 0)
            guard let partial = queue.sync(execute:{ output.frames.last }), partial.wordTint > 0.12, partial.marginTint < 0.1 else {
                throw CheckError(message:"Selecting five letters lost their highlight or left the whole page tinted")
            }
            let point = [(rect[8]+10)*zoom, (rect[9]+rect[11]/2)*zoom]
            let view = try await deliveredMouse(.leftMouseDown, in:web, at:point)
            _ = try await deliveredMouse(.leftMouseUp, in:web, at:point,capturedBy:view)
            try await settle(at: 0)
            guard try await web.evaluateJavaScript("getSelection().isCollapsed") as? Bool == true,
                  let caret = queue.sync(execute:{ output.frames.last }), caret.wordTint < 0.1, caret.marginTint < 0.1 else {
                throw CheckError(message:"Clicking the margin left a visible highlight")
            }
        } catch {
            try? await stream.stopCapture()
            throw error
        }
        try await stream.stopCapture()
    }
}
