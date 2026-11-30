// Independent fixture producer: emits CoreText glyph contours in document coordinates.
import Foundation
import CoreText
import CoreGraphics

let id = CommandLine.arguments[1]
let text = CommandLine.arguments[2]
let size = Double(CommandLine.arguments[3])!
let tracking = Double(CommandLine.arguments[4])!
let font = CTFontCreateWithName(id as CFString, size, nil)
var attributes = [NSAttributedString.Key(kCTFontAttributeName as String): font as Any]
if CommandLine.arguments.dropFirst(5).first == "no-kerning" {
    attributes[NSAttributedString.Key(kCTKernAttributeName as String)] = 0
}
let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
var shapes: [[String: Any]] = []
var glyphIndex = 0
for run in CTLineGetGlyphRuns(line) as! [CTRun] {
    let count = CTRunGetGlyphCount(run)
    var glyphs = [CGGlyph](repeating: 0, count: count)
    var positions = [CGPoint](repeating: .zero, count: count)
    CTRunGetGlyphs(run, CFRange(), &glyphs)
    CTRunGetPositions(run, CFRange(), &positions)
    for index in glyphs.indices {
        guard let path = CTFontCreatePathForGlyph(font, glyphs[index], nil) else { continue }
        var curves: [[String: Any]] = []
        var start: [Double] = [], segments: [[Double]] = []
        var previous = CGPoint.zero
        func document(_ point: CGPoint) -> [Double] {
            [Double(point.x + positions[index].x) + 83.25 + tracking * Double(glyphIndex),
             219.5 - Double(point.y + positions[index].y)]
        }
        func flush() {
            if !segments.isEmpty { curves.append(["start": start, "segments": segments, "closed": true]) }
            segments = []
        }
        path.applyWithBlock { pointer in
            let element = pointer.pointee
            switch element.type {
            case .moveToPoint:
                flush(); start = document(element.points[0]); previous = element.points[0]
            case .addLineToPoint:
                segments.append(document(element.points[0])); previous = element.points[0]
            case .addQuadCurveToPoint:
                let control = element.points[0], end = element.points[1]
                let first = CGPoint(x: previous.x + (control.x - previous.x) * 2 / 3,
                                    y: previous.y + (control.y - previous.y) * 2 / 3)
                let second = CGPoint(x: end.x + (control.x - end.x) * 2 / 3,
                                     y: end.y + (control.y - end.y) * 2 / 3)
                segments.append(document(first) + document(second) + document(end)); previous = end
            case .addCurveToPoint:
                segments.append(document(element.points[0]) + document(element.points[1]) + document(element.points[2]))
                previous = element.points[2]
            case .closeSubpath: flush()
            @unknown default: break
            }
        }
        flush()
        shapes.append(["curves": curves])
        glyphIndex += 1
    }
}
let result: [String: Any] = ["shapes": shapes, "hint": text]
let data = try JSONSerialization.data(withJSONObject: result)
print(String(data: data, encoding: .utf8)!)
