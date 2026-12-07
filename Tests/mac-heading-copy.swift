import AppKit
import WebKit

extension Verify {
    @MainActor static func checkHeadingCopy(in web: WKWebView, source: String,
                                            selectAndCopy: () async throws -> Void, typeLetter: () throws -> Void) async throws {
        let original = source.replacingOccurrences(of:"## 星册 5", with:"## Paper Observatory\n\n### Quiet meadow `Q4`")
        guard original != source else { throw CheckError(message:"Heading fixture is missing its fifth table") }
        func js(_ script: String, _ args: [String:Any] = [:]) async throws -> Any? {
            try await web.callAsyncJavaScript(script, arguments:args, in:nil, contentWorld:.page)
        }
        func click(_ point: [CGFloat]) async throws {
            let hit = try await deliveredMouse(.leftMouseDown,in:web,at:point)
            _ = try await deliveredMouse(.leftMouseUp,in:web,at:point,capturedBy:hit)
        }
        // Count blue-highlighted pixels, sampled every other point, inside the
        // actual WKWebView. The private test document is never written to disk.
        func bluePixels(in rect: CGRect) async throws -> Int {
            let conf = WKSnapshotConfiguration()
            conf.rect = rect
            conf.snapshotWidth = NSNumber(value: Double(rect.width))
            conf.afterScreenUpdates = true
            let image = try await web.takeSnapshot(configuration:conf)
            guard let cg = image.cgImage(forProposedRect:nil, context:nil, hints:nil) else {
                throw CheckError(message:"Cannot read WebKit's rendered selection")
            }
            let width = cg.width, height = cg.height
            var bytes = [UInt8](repeating:0,count:width*height*4)
            return try bytes.withUnsafeMutableBytes { raw in
                guard let cgContext = CGContext(data:raw.baseAddress,width:width,height:height,bitsPerComponent:8,
                    bytesPerRow:width*4,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue) else {
                    throw CheckError(message:"Cannot sample the selected headings")
                }
                cgContext.draw(cg,in:CGRect(x:0,y:0,width:width,height:height))
                let rgba = raw.bindMemory(to:UInt8.self)
                var count = 0
                for y in stride(from:0,to:height,by:2) {
                    for x in stride(from:0,to:width,by:2) {
                        let idx=4*(y*width+x), r=Int(rgba[idx]), g=Int(rgba[idx+1]), b=Int(rgba[idx+2])
                        if b-r>20 && b-g>8 && r>110 { count+=1 }
                    }
                }
                return count
            }
        }
        func wheel(_ point: [CGFloat], distance: CGFloat) throws {
            guard let win=web.window, let screen=NSScreen.screens.first else { throw CheckError(message:"Missing wheel window") }
            let v=NSPoint(x:point[0],y:web.isFlipped ? point[1] : web.bounds.height-point[1])
            let w=web.convert(v,to:nil)
            guard let ev=CGEvent(scrollWheelEvent2Source:nil,units:.pixel,wheelCount:1,wheel1:Int32(-distance.rounded()),wheel2:0,wheel3:0),
                  let receiver=win.contentView?.hitTest(w) else { throw CheckError(message:"Missing wheel target") }
            ev.location=CGPoint(x:w.x,y:screen.frame.maxY-w.y)
            guard let event=NSEvent(cgEvent:ev) else { throw CheckError(message:"Cannot create native wheel event") }
            receiver.scrollWheel(with:event)
        }
        var failures=[String]()
        let fromBelow=source.contains("](data:image/")
        _ = try await js("""
            window.ink.load(s);
            const b=editor.vditor.wysiwyg.element;
            await Promise.all([...b.querySelectorAll("img")].map(i=>i.decode().catch(()=>{})));
            await new Promise(r=>setTimeout(r,160));
            window.headingH2=()=>[...b.querySelectorAll("h2")].find(n=>n.textContent.includes("Paper Observatory"));
            window.headingH3=()=>headingH2().nextElementSibling;
            window.headingOrigin=()=>{
                if (fromBelow) return headingH3().nextElementSibling.nextElementSibling;
                let n=headingH2().previousElementSibling;
                while(n && !(n.tagName==="P" && n.textContent.startsWith("FernLeaf"))) n=n.previousElementSibling;
                return n;
            };
            window.entireHeadingDocSelected=()=>!getSelection().isCollapsed && getSelection().containsNode(b.querySelector("h1"),true) &&
                getSelection().containsNode(b.lastElementChild,true);
            return true;
            """,["s":original,"fromBelow":fromBelow])
        for site in ["h2-tail","between","h3-tail","before-table"] {
            guard let start = try await js("""
                const origin=headingOrigin();
                if (origin.tagName!=="P" || !origin.textContent.startsWith("FernLeaf")) throw Error("Missing separate source paragraph");
                origin.scrollIntoView({block:"center"});
                await new Promise(r=>setTimeout(r,60));
                const rect=origin.getBoundingClientRect();
                return [rect.left+18,rect.top+10];
                """) as? [CGFloat] else { throw CheckError(message:"Missing selection starting point") }
            try await click(start.map{$0 * web.pageZoom})
            _ = try await js("""
                const b=editor.vditor.wysiwyg.element;
                if (!headingOrigin().contains(getSelection().focusNode)) throw Error("Not in source paragraph");
                window.wheelStats={start:0,wheels:0,scrolls:0,kept:true,down:0};
                window.wheelCapture=new AbortController();
                const opts={capture:true,signal:wheelCapture.signal};
                b.addEventListener("wheel",e=>{if (e.isTrusted) wheelStats.wheels++;},opts);
                b.addEventListener("scroll",()=>{wheelStats.scrolls++;wheelStats.kept&&=entireHeadingDocSelected();},opts);
                b.addEventListener("pointerdown",()=>{wheelStats.down++;},opts);
                return true;
                """)
            try await selectAndCopy()
            _ = try await js("wheelStats.start=editor.vditor.wysiwyg.element.scrollTop;return true")
            // Scrolling is native. Between Copy and the test click there is
            // no editor click, programmatic scroll, snapshot or repaint wait.
            var arrived=false
            for _ in 0..<68 {
                guard let pos = try await js("""
                    const b=editor.vditor.wysiwyg.element, r=b.getBoundingClientRect(),h=headingH2().getBoundingClientRect();
                    const d=h.top-r.top-r.height*.32;
                    return [r.left+r.width*.56,r.top+r.height*.48,d,b.scrollTop-wheelStats.start,wheelStats.wheels];
                    """) as? [CGFloat] else { throw CheckError(message:"Missing wheel coordinates") }
                if abs(pos[2]) < 65 && abs(pos[3])>150 && pos[4]>0 { arrived=true;break }
                _ = try await js("""
                    const b=editor.vditor.wysiwyg.element;
                    window.scrollDelivery=new Promise(resolve=>{
                        const done=()=>{clearTimeout(timer);resolve(true)};
                        const timer=setTimeout(()=>{b.removeEventListener("scroll",done);resolve(false)},110);
                        b.addEventListener("scroll",done,{once:true});
                    });
                    return true;
                    """)
                try wheel(Array(pos.prefix(2)).map{$0 * web.pageZoom},distance:min(650,max(-650,pos[2]*web.pageZoom)))
                _ = try await js("return await scrollDelivery")
            }
            guard arrived else { throw CheckError(message:"Native wheel did not reach the other section") }
            guard let pos = try await js("""
                const b=editor.vditor.wysiwyg.element,h2=headingH2(),h3=headingH3(),table=h3.nextElementSibling;
                const a=h2.getBoundingClientRect(),d=h3.getBoundingClientRect(),t=table.getBoundingClientRect(),br=b.getBoundingClientRect();
                const glyph=document.createRange();glyph.selectNodeContents(h2);
                const x=a.left+a.width*.85;
                if (glyph.getBoundingClientRect().right>=x) throw Error("Test point overlaps glyphs");
                const y=site==="h2-tail"?a.top+a.height/2:site==="between"?(a.bottom+d.top)/2:
                    site==="h3-tail"?d.top+d.height/2:(d.bottom+t.top)/2;
                window.initialHeadings=[h2,h3].map(n=>n.textContent);
                if (!entireHeadingDocSelected() || !wheelStats.kept || wheelStats.down || !wheelStats.scrolls)
                    throw Error("Full selection changed before click: "+JSON.stringify(wheelStats));
                wheelCapture.abort();
                return [x,y,a.left,a.top-3,a.width,Math.min(br.bottom-2,t.top+100)-a.top+3,wheelStats.wheels,wheelStats.scrolls,b.scrollTop-wheelStats.start];
                """,["site":site]) as? [CGFloat] else { throw CheckError(message:"Missing heading geometry") }
            guard fromBelow ? pos[8] < -150 : pos[8] > 150 else { throw CheckError(message:"Unexpected wheel direction") }
            let target=Array(pos[0...1]).map{$0 * web.pageZoom}
            let area=CGRect(x:pos[2]*web.pageZoom,y:pos[3]*web.pageZoom,width:pos[4]*web.pageZoom,height:pos[5]*web.pageZoom)
            let began = ProcessInfo.processInfo.systemUptime
            try await click(target)
            let landed = try await js("""
                const s=getSelection(), p=s.focusNode?.nodeType===1?s.focusNode:s.focusNode?.parentElement;
                return [s.isCollapsed,p?.closest("h2,h3,td,th,p")?.tagName||"-",s.focusOffset,
                    !!document.querySelector("dialog[open]") || !!document.querySelector(".table-axis-menu").getClientRects().length];
                """) as? [Any]
            let firstFrame = try await bluePixels(in:area)
            let firstFrameMS = Int((ProcessInfo.processInfo.systemUptime-began)*1000)
            let clearLimit = max(150,Int(area.width*area.height*0.025))
            var after = firstFrame
            while after >= clearLimit && ProcessInfo.processInfo.systemUptime-began < 0.30 {
                try await Task.sleep(nanoseconds:12_000_000)
                after = try await bluePixels(in:area)
            }
            let paintElapsed = Int((ProcessInfo.processInfo.systemUptime-began)*1000)
            try typeLetter()
            _ = try await js("await new Promise(r=>setTimeout(r,50));return true")
            let typed = try await js("""
                const cleaned=s=>s.replace(/[\\u200b\\ufeff]/g,"").trimEnd();
                return [headingH2(),headingH3()].map((n,i)=>cleaned(n.textContent)===cleaned(initialHeadings[i])+"z");
                """) as? [Bool]
            let allowed = site=="h2-tail" ? [0] : (site=="between" ? [0,1] : [1])
            // Establish each crop's highlighted control only after the first
            // real click, repaint and edit, so it cannot delay that operation.
            try await selectAndCopy()
            var selected=try await bluePixels(in:area)
            for _ in 0..<8 where selected < clearLimit*2 {
                try await Task.sleep(nanoseconds:15_000_000)
                selected=try await bluePixels(in:area)
            }
            let blueCleared = selected>clearLimit*2 && after<clearLimit
            let passed = landed?.first as? Bool == true && landed?.last as? Bool == false &&
                blueCleared && allowed.contains(where:{typed?[$0] == true})
            print("Heading",site,"hit",String(describing:landed),"typedH2/H3",typed ?? [],"pixels selected/first/clear",selected,firstFrame,after,"wheel/scroll/distance",Array(pos[6...8]),
                  "first/clear ms",firstFrameMS,paintElapsed,passed ? "PASS" : "FAIL")
            if !passed { failures.append(site) }
        }
        if !failures.isEmpty { throw CheckError(message:"Heading click failed: " + failures.joined(separator:", ")) }
    }
}
