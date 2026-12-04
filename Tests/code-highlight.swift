import AppKit
import WebKit

extension Verify {
    // Sample the strongest ink pixels inside a word's visible WebKit range.
    // This checks the painted result for both DOM and CSS range highlighting.
    @MainActor static func checkCodeHighlight(in web: WKWebView, project: URL) async throws {
        let script = try String(contentsOf: project.appendingPathComponent("Tests/code-highlight.js"), encoding: .utf8)
        func distance(_ a: SIMD3<Double>, _ b: SIMD3<Double>) -> Double {
            let delta = a - b
            return max(abs(delta.x), abs(delta.y), abs(delta.z))
        }
        func ink(at box: [CGFloat]) async throws -> SIMD3<Double> {
            guard box.count == 4, box[2] > 0, box[3] > 0 else { throw CheckError(message: "代码不在窗口内") }
            let config = WKSnapshotConfiguration()
            config.rect = CGRect(x: box[0], y: box[1], width: box[2], height: box[3]).integral
            let shot = try await web.takeSnapshot(configuration: config)
            guard let tiff = shot.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff) else {
                throw CheckError(message: "读取代码文字快照失败")
            }
            var pixels: [SIMD3<Double>] = []
            for y in 0..<bitmap.pixelsHigh {
                for x in 0..<bitmap.pixelsWide {
                    guard let c = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
                    pixels.append(SIMD3(Double(c.redComponent), Double(c.greenComponent), Double(c.blueComponent)))
                }
            }
            guard let background = pixels.first else { throw CheckError(message: "代码文字没有像素") }
            pixels.sort { distance($0, background) > distance($1, background) }
            let result = pixels[pixels.count / 32]
            guard distance(result, background) > 0.18 else { throw CheckError(message: "快照内没有可见的代码文字") }
            return result
        }
        for phase in ["read", "edit", "python", "type", "undo", "plain"] {
            let value = try await web.callAsyncJavaScript(script, arguments: ["phase": phase], in: nil, contentWorld: .page)
            guard let boxes = value as? [[CGFloat]], boxes.count >= 3 else { throw CheckError(message: phase + " 缺少文字坐标") }
            var colors: [SIMD3<Double>] = []
            for box in boxes { colors.append(try await ink(at: box)) }
            // Across the same fixture C++ colors constexpr, Python colors pass,
            // and both leave value as normal text. Plain text colors neither.
            let cpp = phase == "read" || phase == "edit"
            let python = ["python", "type", "undo"].contains(phase)
            guard (distance(colors[0], colors[2]) > 0.16) == cpp,
                  (distance(colors[1], colors[2]) > 0.16) == python,
                  phase != "type" || distance(colors[3], colors[2]) > 0.16 else {
                throw CheckError(message: "可见代码未按语言着色（" + phase + "）" + String(describing: colors))
            }
        }
    }
}
