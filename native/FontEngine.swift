import AppKit
import CoreText
import Foundation
import Vision

private let languageOrder = ["latin", "zh-Hans", "zh-Hant", "ja", "ko", "numbers", "symbols"]

private enum Script: String, Decodable {
    case kana, hangul

    func contains(_ character: Character) -> Bool {
        character.unicodeScalars.contains { scalar in
            switch self {
            case .kana: return (0x3041...0x3096).contains(scalar.value) || (0x30A1...0x30FA).contains(scalar.value)
            case .hangul: return (0xAC00...0xD7A3).contains(scalar.value)
            }
        }
    }
}

private struct CoverageRule: Decodable {
    let core: String
    let common: String
    let minCore: Double
    let minOverall: Double
    let requiredScript: Script?
    let excludePostScript: [String]?
}

private struct CoverageConfig: Decodable {
    let excludePostScript: [String]?
    let languages: [String: CoverageRule]

    static func load() throws -> CoverageConfig {
        let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        let checkout = URL(fileURLWithPath: CommandLine.arguments[0])
            .standardizedFileURL.deletingLastPathComponent().deletingLastPathComponent()
        let paths = [cwd, checkout].map { $0.appendingPathComponent("config/coverage.json") }
        guard let path = CommandLine.arguments.dropFirst().first.map({ URL(fileURLWithPath: $0) })
                ?? paths.first(where: { FileManager.default.fileExists(atPath: $0.path) }) else {
            throw CocoaError(.fileNoSuchFile)
        }
        return try JSONDecoder().decode(CoverageConfig.self, from: Data(contentsOf: path))
    }
}

private func sampleCharacters(_ value: String) -> [Character] {
    var seen = Set<Character>()
    return value.filter { character in
        !character.isWhitespace && character.unicodeScalars.contains { scalar in
            switch scalar.properties.generalCategory {
            case .control, .format, .nonspacingMark, .spacingMark, .enclosingMark: return false
            default: return true
            }
        } && seen.insert(character).inserted
    }
}

private struct CoverageProbe {
    let language: String
    let core: [Character]
    let overall: [Character]
    let minCore: Double
    let minOverall: Double
    let requiredScript: Script?
    let excluded: Set<String>

    init(language: String, rule: CoverageRule, globallyExcluded: [String]) throws {
        self.language = language
        core = sampleCharacters(rule.core)
        overall = sampleCharacters(rule.core + " " + rule.common)
        minCore = rule.minCore
        minOverall = rule.minOverall
        requiredScript = language == "ja" ? .kana : language == "ko" ? .hangul : rule.requiredScript
        excluded = Set(globallyExcluded + (rule.excludePostScript ?? []))
        guard !core.isEmpty, (0...1).contains(minCore), (0...1).contains(minOverall),
              requiredScript.map({ script in core.contains(where: script.contains) }) ?? true else {
            throw CocoaError(.fileReadCorruptFile)
        }
    }

    func evaluate(id: String, supports: Set<Character>) -> (supported: Bool, details: [String: Any]) {
        let matchedCore = core.count(where: supports.contains)
        let missing = overall.filter { !supports.contains($0) }
        let matchedOverall = overall.count - missing.count
        let coreRatio = Double(matchedCore) / Double(core.count)
        let ratio = Double(matchedOverall) / Double(overall.count)
        let missingCore = core.filter { !supports.contains($0) }
        let reason: String
        if excluded.contains(id) { reason = "excluded-font" }
        else if matchedCore == 0 { reason = "no-coverage" }
        else if let script = requiredScript,
                !core.contains(where: { script.contains($0) && supports.contains($0) }) {
            reason = "required-script-missing"
        } else if coreRatio < minCore { reason = "below-core-threshold" }
        else if ratio < minOverall { reason = "partial-coverage" }
        else { reason = "supported" }
        let supported = reason == "supported" || reason == "partial-coverage"
        return (supported, [
            "supported": supported, "coreRatio": coreRatio, "ratio": ratio,
            "missing": missing.map(String.init), "missingCore": missingCore.map(String.init),
            "reason": reason,
            "matchedCore": matchedCore, "matchedOverall": matchedOverall,
            "totalCore": core.count, "totalOverall": overall.count
        ])
    }
}

private func origin(_ descriptor: CTFontDescriptor) -> URL? {
    (CTFontDescriptorCopyAttribute(descriptor, kCTFontURLAttribute) as? URL)?
        .standardizedFileURL.resolvingSymlinksInPath()
}

private func origin(_ font: CTFont) -> URL? {
    (CTFontCopyAttribute(font, kCTFontURLAttribute) as? URL)?
        .standardizedFileURL.resolvingSymlinksInPath()
}

private struct Variation {
    let variable: Bool
    let issue: String?
}

private func variation(_ font: CTFont, descriptor: CTFontDescriptor) -> Variation {
    let axes = CTFontCopyVariationAxes(font) as? [[String: Any]] ?? []
    let instance = CTFontCopyVariation(font) as? [NSNumber: NSNumber] ?? [:]
    let requested = CTFontDescriptorCopyAttribute(descriptor, kCTFontVariationAttribute) as? [NSNumber: NSNumber] ?? [:]
    let problem = Variation(variable: true, issue: "无法确认可变字体实例的轴值。")
    if axes.isEmpty {
        return instance.isEmpty && requested.isEmpty ? Variation(variable: false, issue: nil) : problem
    }
    var identifiers = Set<NSNumber>()
    for axis in axes {
        guard let id = axis[kCTFontVariationAxisIdentifierKey as String] as? NSNumber,
              let minimum = (axis[kCTFontVariationAxisMinimumValueKey as String] as? NSNumber)?.doubleValue,
              let maximum = (axis[kCTFontVariationAxisMaximumValueKey as String] as? NSNumber)?.doubleValue,
              let standard = (axis[kCTFontVariationAxisDefaultValueKey as String] as? NSNumber)?.doubleValue,
              minimum.isFinite, maximum.isFinite, standard.isFinite,
              minimum <= standard, standard <= maximum,
              identifiers.insert(id).inserted else { return problem }
        let value = instance[id]?.doubleValue ?? standard
        guard value.isFinite, value >= minimum, value <= maximum else { return problem }
        if let expected = requested[id]?.doubleValue,
           !expected.isFinite || abs(expected - value) > 0.001 { return problem }
    }
    guard Set(instance.keys).isSubset(of: identifiers), Set(requested.keys).isSubset(of: identifiers) else { return problem }
    return Variation(variable: true, issue: nil)
}

private func kind(_ font: CTFont) -> (serif: Bool, sans: Bool) {
    let fontClass = CTFontGetSymbolicTraits(font).rawValue >> 28
    switch fontClass {
    case 1...5, 7: // CoreText's six serif classes.
        return (true, false)
    case 8:
        return (false, true)
    case 0:
        // OpenType OS/2 offsets 32–33 are the PANOSE family and serif-style bytes.
        if let data = CTFontCopyTable(font, CTFontTableTag(0x4F532F32), []) as Data?, data.count >= 34, data[32] == 2 {
            switch data[33] {
            case 2...10: return (true, false)
            case 11...15: return (false, true)
            default: break
            }
        }
        return (false, false)
    default:
        return (false, false)
    }
}

private struct Face {
    let descriptor: CTFontDescriptor
    let font: CTFont
    let url: URL?
    let axes: Variation
}

private struct Cluster {
    let character: Character
    let start: Int
    let end: Int
}

private func clusters(in text: String) -> [Cluster] {
    var start = 0
    return text.map { character in
        let end = start + character.utf16.count
        defer { start = end }
        return Cluster(character: character, start: start, end: end)
    }
}

private func lineText(_ text: String, font: CTFont) -> NSAttributedString {
    NSAttributedString(string: text, attributes: [
        NSAttributedString.Key(kCTFontAttributeName as String): font,
        NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 1, alpha: 0.9)
    ])
}

private struct Diagnostics {
    private(set) var fallback = Set<String>()
    private(set) var fallbackBlocked = false
    private(set) var missing = Set<Int>()

    mutating func inspect(_ line: CTLine, font: CTFont, id: String, url: URL?, offset: Int, clusters: [Cluster],
                          draw: ((CTRun, CFRange) -> Void)? = nil) {
        func markMissing(_ start: Int, _ end: Int) {
            for (index, cluster) in clusters.enumerated()
            where cluster.start < offset + end && cluster.end > offset + start && !cluster.character.isWhitespace {
                missing.insert(index)
            }
        }
        for run in CTLineGetGlyphRuns(line) as! [CTRun] {
            let count = CTRunGetGlyphCount(run)
            if count == 0 { continue }
            let source = CTRunGetStringRange(run)
            let end = source.location + source.length
            let attributes = CTRunGetAttributes(run) as NSDictionary
            guard let runFont = attributes[kCTFontAttributeName] else {
                fallbackBlocked = true
                markMissing(source.location, end)
                continue
            }
            let shaped = runFont as! CTFont
            if shaped !== font {
                let shapedName = CTFontCopyPostScriptName(shaped) as String
                if shapedName != id || (url != nil && origin(shaped) != url) {
                    fallbackBlocked = true
                    fallback.insert(shapedName)
                    markMissing(source.location, end)
                    continue
                }
            }
            var glyphs = Array(repeating: CGGlyph(0), count: count)
            CTRunGetGlyphs(run, CFRange(location: 0, length: count), &glyphs)
            if !glyphs.contains(0) {
                draw?(run, CFRange(location: 0, length: count))
                continue
            }
            var indices = Array(repeating: CFIndex(0), count: count)
            CTRunGetStringIndices(run, CFRange(location: 0, length: count), &indices)
            let starts = Set(indices).sorted()
            for position in glyphs.indices where glyphs[position] == 0 {
                let start = indices[position]
                markMissing(start, starts.first(where: { $0 > start }) ?? end)
            }
            if let draw {
                var current = 0
                while current < count {
                    if glyphs[current] == 0 { current += 1; continue }
                    let first = current
                    repeat { current += 1 } while current < count && glyphs[current] != 0
                    draw(run, CFRange(location: first, length: current - first))
                }
            }
        }
    }
}

private struct Paragraph {
    let text: String
    let offset: Int
}

private struct PreviewLine {
    let line: CTLine
    let offset: Int
    let ascent: CGFloat
    let descent: CGFloat
    let xOffset: CGFloat
    let width: CGFloat

    init(_ line: CTLine, offset: Int, font: CTFont) {
        self.line = line
        self.offset = offset
        let ink = CTLineGetBoundsWithOptions(line, [.useGlyphPathBounds])
        ascent = max(CTFontGetAscent(font), ink.maxY)
        descent = max(CTFontGetDescent(font), -ink.minY)
        xOffset = max(0, -ink.minX)
        let advance = CTLineGetTypographicBounds(line, nil, nil, nil) - CTLineGetTrailingWhitespaceWidth(line)
        width = max(advance, ink.maxX) + xOffset
    }
}

private func paragraphs(in text: String) -> [Paragraph] {
    var parts: [Paragraph] = []
    var offset = 0
    var start = 0
    var paragraph = ""
    for character in text {
        offset += character.utf16.count
        if character.isNewline {
            parts.append(Paragraph(text: paragraph, offset: start))
            paragraph = ""
            start = offset
        } else {
            paragraph.append(character)
        }
    }
    parts.append(Paragraph(text: paragraph, offset: start))
    return parts
}

private func layout(_ paragraphs: [Paragraph], font: CTFont, width: CGFloat) -> [PreviewLine] {
    paragraphs.flatMap { paragraph -> [PreviewLine] in
        let text = lineText(paragraph.text, font: font)
        if text.length == 0 {
            return [PreviewLine(CTLineCreateWithAttributedString(text), offset: paragraph.offset, font: font)]
        }
        let boundaries = clusters(in: paragraph.text).map(\.end)
        let typesetter = CTTypesetterCreateWithAttributedString(text)
        var start = 0
        var lines: [PreviewLine] = []
        while start < text.length {
            // Word wrapping where possible. Keep whole graphemes when a long word breaks.
            let suggested = start + CTTypesetterSuggestLineBreak(typesetter, start, width)
            guard let next = boundaries.first(where: { $0 > start }) else { break }
            let end = max(next, boundaries.last(where: { $0 <= suggested }) ?? next)
            let line = CTTypesetterCreateLine(typesetter, CFRange(location: start, length: end - start))
            lines.append(PreviewLine(line, offset: paragraph.offset, font: font))
            start = end
        }
        return lines
    }
}

// Outline recognition deliberately accepts a proposal only after comparing its
// real CoreText outlines. OCR and layer names are candidate sources, not evidence.
private struct OutlineSignature {
    let path: CGPath
    let bounds: CGRect
    let pixels: [UInt8]

    init?(_ path: CGPath, resolution: Int = 128) {
        let bounds = path.boundingBoxOfPath
        guard !bounds.isNull, bounds.width > 0.00001, bounds.height > 0.00001 else { return nil }
        self.path = path
        self.bounds = bounds
        var data = [UInt8](repeating: 0, count: resolution * resolution)
        let rendered = data.withUnsafeMutableBytes { bytes -> Bool in
            guard let context = CGContext(data: bytes.baseAddress, width: resolution, height: resolution,
                                          bitsPerComponent: 8, bytesPerRow: resolution,
                                          space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0) else { return false }
            context.setFillColor(gray: 1, alpha: 1)
            let extent = CGFloat(resolution - 4)
            context.translateBy(x: 2, y: 2)
            context.scaleBy(x: extent / bounds.width, y: extent / bounds.height)
            context.translateBy(x: -bounds.minX, y: -bounds.minY)
            context.addPath(path)
            context.fillPath(using: .evenOdd)
            return true
        }
        guard rendered else { return nil }
        pixels = data
    }

    func distance(_ other: OutlineSignature) -> Double {
        let aspect = abs(log(Double((bounds.width / bounds.height) / (other.bounds.width / other.bounds.height))))
        guard aspect < 0.025, pixels.count == other.pixels.count else { return 1 }
        var difference = 0.0, union = 0.0
        for index in pixels.indices {
            difference += Double(abs(Int(pixels[index]) - Int(other.pixels[index])))
            union += Double(max(pixels[index], other.pixels[index]))
        }
        return difference / max(1, union) + aspect
    }
}

private struct OutlineCandidate {
    let text: String
    let font: String
    let path: CGPath
    let parts: [CGPath]
    let score: Double
    let size: Double
    let baseline: Double
    let mode: String
}

private final class OutlineRecognizer {
    private func point(_ value: Any?) -> CGPoint? {
        guard let numbers = value as? [NSNumber], numbers.count == 2,
              numbers.allSatisfy({ $0.doubleValue.isFinite && abs($0.doubleValue) < 1e9 }) else { return nil }
        return CGPoint(x: numbers[0].doubleValue, y: numbers[1].doubleValue)
    }

    private func parse(_ shapes: [[String: Any]]) -> CGPath? {
        guard !shapes.isEmpty, shapes.count <= 256 else { return nil }
        let path = CGMutablePath()
        var segmentCount = 0
        for shape in shapes {
            guard let curves = shape["curves"] as? [[String: Any]], !curves.isEmpty else { return nil }
            for curve in curves {
                guard curve["closed"] as? Bool != false,
                      let start = point(curve["start"]),
                      let segments = curve["segments"] as? [[NSNumber]], !segments.isEmpty else { return nil }
                path.move(to: start)
                for segment in segments {
                    segmentCount += 1
                    guard segmentCount <= 100_000,
                          segment.allSatisfy({ $0.doubleValue.isFinite && abs($0.doubleValue) < 1e9 }) else { return nil }
                    let p = segment.map { CGFloat($0.doubleValue) }
                    if p.count == 2 { path.addLine(to: CGPoint(x: p[0], y: p[1])) }
                    else if p.count == 6 {
                        path.addCurve(to: CGPoint(x: p[4], y: p[5]),
                                      control1: CGPoint(x: p[0], y: p[1]), control2: CGPoint(x: p[2], y: p[3]))
                    } else { return nil }
                }
                path.closeSubpath()
            }
        }
        return path
    }

    // Merge contours whose x ranges overlap: counters and detached dots belong
    // to their glyph. Whole-line matching remains available for connected type.
    private func parts(_ path: CGPath) -> [CGPath] {
        var contours: [CGPath] = []
        var current = CGMutablePath()
        var hasCurrent = false
        path.applyWithBlock { pointer in
            let element = pointer.pointee
            switch element.type {
            case .moveToPoint:
                if hasCurrent { contours.append(current); current = CGMutablePath() }
                current.move(to: element.points[0]); hasCurrent = true
            case .addLineToPoint: current.addLine(to: element.points[0])
            case .addQuadCurveToPoint: current.addQuadCurve(to: element.points[1], control: element.points[0])
            case .addCurveToPoint: current.addCurve(to: element.points[2], control1: element.points[0], control2: element.points[1])
            case .closeSubpath: current.closeSubpath()
            @unknown default: break
            }
        }
        if hasCurrent { contours.append(current) }
        contours.sort { $0.boundingBoxOfPath.minX < $1.boundingBoxOfPath.minX }
        var groups: [CGMutablePath] = []
        for contour in contours {
            let box = contour.boundingBoxOfPath
            guard box.width > 0, box.height > 0 else { continue }
            if let last = groups.last, box.minX < last.boundingBoxOfPath.maxX - 0.00001 {
                last.addPath(contour)
            } else {
                let group = CGMutablePath(); group.addPath(contour); groups.append(group)
            }
        }
        return groups
    }

    private func textPath(_ text: String, font: CTFont, id: String, kerning: Bool = true) -> CGPath? {
        let attributed = NSMutableAttributedString(attributedString: lineText(text, font: font))
        if !kerning {
            attributed.addAttribute(NSAttributedString.Key(kCTKernAttributeName as String), value: 0,
                                    range: NSRange(location: 0, length: attributed.length))
        }
        let line = CTLineCreateWithAttributedString(attributed)
        let path = CGMutablePath()
        for run in CTLineGetGlyphRuns(line) as! [CTRun] {
            let attributes = CTRunGetAttributes(run) as NSDictionary
            guard let value = attributes[kCTFontAttributeName] else { return nil }
            let actual = value as! CTFont
            guard CTFontCopyPostScriptName(actual) as String == id, origin(actual) == origin(font) else { return nil }
            let count = CTRunGetGlyphCount(run)
            var glyphs = [CGGlyph](repeating: 0, count: count)
            var positions = [CGPoint](repeating: .zero, count: count)
            CTRunGetGlyphs(run, CFRange(), &glyphs)
            CTRunGetPositions(run, CFRange(), &positions)
            for index in glyphs.indices {
                guard glyphs[index] != 0 else { return nil }
                guard let glyph = CTFontCreatePathForGlyph(actual, glyphs[index], nil) else {
                    // A space has an advance but no ink.
                    continue
                }
                var transform = CGAffineTransform(a: 1, b: 0, c: 0, d: -1,
                                                  tx: positions[index].x, ty: -positions[index].y)
                if let shifted = glyph.copy(using: &transform) { path.addPath(shifted) }
            }
        }
        return path.isEmpty ? nil : path
    }

    // Some Affinity artistic-text stories place isolated Arabic letters in storage order.
    private func isolatedArabicPath(_ text: String, font: CTFont, id: String) -> CGPath? {
        let path = CGMutablePath()
        var x: CGFloat = 0
        for character in text {
            let value = String(character)
            if !character.isWhitespace {
                guard let glyph = textPath(value, font: font, id: id) else { return nil }
                path.addPath(glyph, transform: CGAffineTransform(translationX: x, y: 0))
            }
            let line = CTLineCreateWithAttributedString(lineText(value, font: font))
            x += CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
        }
        return path.isEmpty ? nil : path
    }

    private func compare(_ input: OutlineSignature, inputParts: [OutlineSignature],
                         path: CGPath, parts: [CGPath], resolution: Int = 128) -> (Double, Double, Double, String)? {
        guard let full = OutlineSignature(path, resolution: resolution) else { return nil }
        var score = input.distance(full)
        var scale = Double(input.bounds.height / full.bounds.height)
        var baseline = Double(input.bounds.minY) - Double(full.bounds.minY) * scale
        var mode = "line"
        if inputParts.count > 1, inputParts.count == parts.count {
            let proposed = parts.compactMap { OutlineSignature($0, resolution: resolution) }
            if proposed.count == parts.count {
                let scales = zip(inputParts, proposed).map { Double($0.bounds.height / $1.bounds.height) }
                let average = scales.reduce(0, +) / Double(scales.count)
                let baselines = zip(inputParts, proposed).map { Double($0.bounds.minY) - Double($1.bounds.minY) * average }
                let base = baselines.reduce(0, +) / Double(baselines.count)
                let scaleError = scales.map { abs($0 / average - 1) }.max() ?? 0
                let baseError = baselines.map { abs($0 - base) / max(1e-9, average * 100) }.max() ?? 0
                let distances = zip(inputParts, proposed).map { $0.distance($1) }
                // Every glyph must verify; whole-line area cannot conceal one
                // incorrect character, size or baseline in a long word.
                let partScore = (distances.max() ?? 1) + scaleError + baseError
                if score <= 0.025 {
                    score = max(score, partScore)
                } else if scaleError < 0.015, baseError < 0.01, partScore < score {
                    score = partScore; scale = average; baseline = base; mode = "glyphs"
                }
            }
        }
        if inputParts.count != parts.count { score = max(score, 0.03) }
        return (score, scale * 100, baseline, mode)
    }

    // Align the surviving OCR letters to the outline before testing omitted glyphs.
    private func recoverOmissions(_ text: String, input: [OutlineSignature], font: CTFont, id: String) -> [String] {
        let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")
        let characters = Array(text)
        let missing = input.count - characters.count
        guard (1...2).contains(missing), input.count <= 32, !characters.isEmpty,
              characters.allSatisfy({ alphabet.contains($0) }) else { return [] }
        var signatures: [Character: OutlineSignature] = [:]
        func signature(_ character: Character) -> OutlineSignature? {
            if let value = signatures[character] { return value }
            guard let path = textPath(String(character), font: font, id: id), let value = OutlineSignature(path) else { return nil }
            signatures[character] = value
            return value
        }
        var best: (Double, [Int])?
        func align(_ characterIndex: Int, _ start: Int, _ indices: [Int], _ total: Double) {
            if characterIndex == characters.count {
                if best == nil || total < best!.0 { best = (total, indices) }
                return
            }
            guard let proposed = signature(characters[characterIndex]) else { return }
            let last = input.count - (characters.count - characterIndex)
            guard start <= last else { return }
            for index in start...last {
                let score = input[index].distance(proposed)
                guard score < 0.065, best == nil || total + score < best!.0 else { continue }
                align(characterIndex + 1, index + 1, indices + [index], total + score)
            }
        }
        align(0, 0, [], 0)
        guard let alignment = best else { return [] }
        let scales = zip(characters, alignment.1).compactMap { character, index -> Double? in
            guard let glyph = signature(character) else { return nil }
            return Double(input[index].bounds.height / glyph.bounds.height)
        }
        let scale = scales.reduce(0, +) / Double(scales.count)
        let baselines = zip(characters, alignment.1).compactMap { character, index -> Double? in
            guard let glyph = signature(character) else { return nil }
            return Double(input[index].bounds.minY) - Double(glyph.bounds.minY) * scale
        }
        let baseline = baselines.reduce(0, +) / Double(baselines.count)
        guard scales.allSatisfy({ abs($0 / scale - 1) < 0.015 }),
              baselines.allSatisfy({ abs($0 - baseline) < scale }) else { return [] }
        var options = [[Character]](repeating: [], count: input.count)
        for (character, index) in zip(characters, alignment.1) { options[index] = [character] }
        for index in input.indices where options[index].isEmpty {
            var found: [(Character, Double)] = []
            for character in alphabet {
                guard let glyph = signature(character) else { continue }
                let heightError = abs(Double(input[index].bounds.height / glyph.bounds.height) / scale - 1)
                let baseError = abs(Double(input[index].bounds.minY) - Double(glyph.bounds.minY) * scale - baseline) / (scale * 100)
                guard heightError < 0.015, baseError < 0.01 else { continue }
                let score = input[index].distance(glyph) + heightError + baseError
                if score < 0.04 { found.append((character, score)) }
            }
            found.sort { $0.1 < $1.1 }
            options[index] = found.prefix(4).map(\.0)
            if options[index].isEmpty { return [] }
        }
        return options.reduce([""]) { strings, characters in
            strings.flatMap { prefix in characters.map { prefix + String($0) } }
        }
    }

    private func correctedWord(_ text: String, glyphs: [OutlineSignature], font: CTFont, id: String) -> [String] {
        let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")
        let characters = Array(text)
        let ink = characters.indices.filter { !characters[$0].isWhitespace }
        guard ink.count == glyphs.count, (4...24).contains(ink.count),
              ink.allSatisfy({ alphabet.contains(characters[$0]) }) else { return [] }
        var variants = characters.map { [$0] }
        var missing: [Int] = []
        let threshold = 0.012
        func matches(_ character: Character, at index: Int) -> Bool {
            guard let path = textPath(String(character), font: font, id: id) else { return false }
            let box = path.boundingBoxOfPath, target = glyphs[index].bounds
            guard box.width > 0, box.height > 0,
                  abs(log(Double((box.width / box.height) / (target.width / target.height)))) < threshold,
                  let signature = OutlineSignature(path) else { return false }
            return glyphs[index].distance(signature) <= threshold
        }
        for i in ink.indices where !matches(characters[ink[i]], at: i) {
            missing.append(i)
            if missing.count > 2 { return [] }
        }
        guard !missing.isEmpty else { return [] }
        var combinations = 1
        for i in missing {
            variants[ink[i]] = alphabet.filter { matches($0, at: i) }
            combinations *= variants[ink[i]].count
            if combinations == 0 || combinations > 16 { return [] }
        }
        return variants.reduce([""]) { prefixes, choices in prefixes.flatMap { prefix in choices.map { prefix + String($0) } } }
    }

    private func proposals(_ path: CGPath) -> [String] {
        let bounds = path.boundingBoxOfPath
        let scale = min(1600 / bounds.width, 220 / bounds.height)
        let width = Int(ceil(bounds.width * scale)) + 40
        let height = Int(ceil(bounds.height * scale)) + 40
        guard width > 0, height > 0,
              let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                      bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return [] }
        context.setFillColor(gray: 1, alpha: 1); context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.setFillColor(gray: 0, alpha: 1)
        context.translateBy(x: 20, y: CGFloat(height) - 20)
        context.scaleBy(x: scale, y: -scale)
        context.translateBy(x: -bounds.minX, y: -bounds.minY)
        context.addPath(path); context.fillPath(using: .evenOdd)
        guard let image = context.makeImage() else { return [] }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        if #available(macOS 13, *), let supported = try? request.supportedRecognitionLanguages() {
            request.recognitionLanguages = ["en-US", "zh-Hans", "zh-Hant", "ja-JP", "ko-KR", "ar-SA"]
                .filter(supported.contains)
            request.automaticallyDetectsLanguage = true
        }
        do { try VNImageRequestHandler(cgImage: image).perform([request]) }
        catch { return [] }
        guard let observations = request.results, let first = observations.first else { return [] }
        if observations.count == 1 { return first.topCandidates(3).map(\.string) }
        let words = observations.sorted { $0.boundingBox.minX < $1.boundingBox.minX }
        let boxes = words.map(\.boundingBox)
        guard let top = boxes.map(\.maxY).min(), let bottom = boxes.map(\.minY).max(),
              let height = boxes.map(\.height).min(), top - bottom >= height * 0.55,
              zip(boxes, boxes.dropFirst()).allSatisfy({ $0.maxX <= $1.minX + 0.02 }) else { return [] }
        let pieces = words.compactMap { $0.topCandidates(1).first?.string }
        guard pieces.count == words.count else { return [] }
        return [pieces.joined(separator: " "), pieces.joined()]
    }

    func recognize(_ request: [String: Any]) -> [String: Any] {
        let payload = request["payload"] as? [String: Any] ?? request
        func failure(_ reason: String, _ message: String) -> [String: Any] {
            ["recognized": false, "reason": reason, "message": message, "candidates": []]
        }
        guard let shapes = payload["shapes"] as? [[String: Any]], let path = parse(shapes),
              let input = OutlineSignature(path) else {
            return failure("invalid-outline", "需要闭合的非空轮廓，线段为 2 个数，三次曲线为 6 个数。")
        }
        let hint = (payload["hint"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard hint.count <= 128, !hint.contains(where: \.isNewline) else {
            return failure("unsupported-layout", "一次仅识别一行、最多 128 个字符。")
        }
        let available = Set(CTFontManagerCopyAvailablePostScriptNames() as! [String])
        let requested = payload["fonts"] as? [String]
        let ids = requested.map { Array(Set($0)).sorted() } ?? available.sorted()
        guard !ids.isEmpty, ids.count <= 20_000 else { return failure("no-fonts", "没有可供匹配的本机字体。") }
        guard ids.contains(where: available.contains) else {
            var result = failure("font-unavailable", "指定的 PostScript 字款在本机不可用，不能用替代字体证明原轮廓。")
            result["unavailableFonts"] = ids
            return result
        }
        var texts = hint.isEmpty ? proposals(path) : [hint]
        texts = Array(NSOrderedSet(array: texts).array as? [String] ?? [])
        guard !texts.isEmpty else {
            var result = failure("no-text-proposal", "本机 OCR 未得到单行候选；可提供文字提示后验证轮廓。")
            result["proposedTexts"] = texts
            result["proposalSource"] = hint.isEmpty ? "vision" : "hint"
            return result
        }
        let inputParts = parts(path).compactMap { OutlineSignature($0) }
        let leafGlyphs = shapes.compactMap { parse([$0]).flatMap { OutlineSignature($0) } }
            .sorted { $0.bounds.minX < $1.bounds.minX }
        let omissionGlyphs = leafGlyphs.count > inputParts.count ? leafGlyphs : inputParts
        var candidates: [OutlineCandidate] = []
        for id in ids where available.contains(id) {
            let font = CTFontCreateWithName(id as CFString, 100, nil)
            guard CTFontCopyPostScriptName(font) as String == id else { continue }
            let recovered = hint.isEmpty ? texts.flatMap { recoverOmissions($0, input: omissionGlyphs, font: font, id: id) } : []
            for text in Array(Set(texts + recovered)).sorted() {
                guard let proposedPath = textPath(text, font: font, id: id) else { continue }
                func candidate(_ path: CGPath?, text: String) -> OutlineCandidate? {
                    guard let path else { return nil }
                    let components = parts(path)
                    guard let match = compare(input, inputParts: inputParts, path: path, parts: components),
                          match.0 < 0.12 else { return nil }
                    return OutlineCandidate(text: text, font: id, path: path, parts: components,
                                            score: match.0, size: match.1, baseline: match.2, mode: match.3)
                }
                var best = candidate(proposedPath, text: text)
                if let shaped = best, shaped.score > 0.012 || shaped.mode != "line",
                   let unkerned = candidate(textPath(text, font: font, id: id, kerning: false), text: text),
                   unkerned.mode == "line", unkerned.score < shaped.score || (shaped.mode != "line" && unkerned.score <= 0.012) {
                    best = unkerned
                }
                let arabic = text.unicodeScalars.contains { (0x0620...0x064A).contains($0.value) }
                    && text.unicodeScalars.allSatisfy { (0x0600...0x06FF).contains($0.value) || $0 == " " }
                if arabic {
                    if let isolated = candidate(isolatedArabicPath(text, font: font, id: id), text: text),
                       isolated.score < (best?.score ?? 1) { best = isolated }
                    let reversed = String(text.reversed())
                    if hint.isEmpty, reversed != text,
                       let visualOrder = candidate(isolatedArabicPath(reversed, font: font, id: id), text: reversed) {
                        candidates.append(visualOrder)
                    }
                }
                if let best { candidates.append(best) }
            }
        }
        if hint.isEmpty, !candidates.contains(where: { $0.mode == "line" && $0.score <= 0.012 }),
           (4...24).contains(shapes.count) {
            let words = texts.filter { word in
                word.filter { !$0.isWhitespace }.count == shapes.count
                    && word.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == " ") }
            }
            if !words.isEmpty {
                for id in ids where available.contains(id) {
                    let font = CTFontCreateWithName(id as CFString, 100, nil)
                    guard CTFontCopyPostScriptName(font) as String == id else { continue }
                    for text in Set(words.flatMap { correctedWord($0, glyphs: leafGlyphs, font: font, id: id) }) {
                        guard let path = textPath(text, font: font, id: id) else { continue }
                        let components = parts(path)
                        guard let match = compare(input, inputParts: inputParts, path: path, parts: components),
                              match.3 == "line", match.0 <= 0.025 else { continue }
                        candidates.append(OutlineCandidate(text: text, font: id, path: path, parts: components,
                                                           score: match.0, size: match.1, baseline: match.2, mode: match.3))
                    }
                }
            }
        }
        func ranked(_ a: OutlineCandidate, _ b: OutlineCandidate) -> Bool {
            let fullA = a.mode == "line" && a.score <= 0.012, fullB = b.mode == "line" && b.score <= 0.012
            if fullA != fullB { return fullA }
            if a.score != b.score { return a.score < b.score }
            return a.font == b.font ? a.text < b.text : a.font < b.font
        }
        candidates.sort(by: ranked)
        let fineInput = OutlineSignature(path, resolution: 384)!
        let fineParts = parts(path).compactMap { OutlineSignature($0, resolution: 384) }
        var refined = candidates.prefix(80).compactMap { item -> OutlineCandidate? in
            guard let match = compare(fineInput, inputParts: fineParts, path: item.path, parts: item.parts, resolution: 384) else { return nil }
            return OutlineCandidate(text: item.text, font: item.font, path: item.path, parts: item.parts,
                                    score: match.0, size: match.1, baseline: match.2, mode: match.3)
        }.sorted(by: ranked)
        guard let best = refined.first else {
            var result = failure("outline-mismatch", "候选文字与本机字体轮廓不匹配。")
            result["proposedTexts"] = texts
            result["proposalSource"] = hint.isEmpty ? "vision" : "hint"
            return result
        }
        if hint.isEmpty && best.mode == "line" && best.score <= 0.012 && best.text.contains(where: { $0.isASCII && $0.isLetter }) {
            let font = CTFontCreateWithName(best.font as CFString, 100, nil)
            let spellings = [best.text.uppercased(), best.text.lowercased(), best.text.capitalized]
            for spelling in NSOrderedSet(array: spellings).array as? [String] ?? [] where spelling != best.text {
                guard !refined.contains(where: { $0.font == best.font && $0.text == spelling }),
                      let path = textPath(spelling, font: font, id: best.font) else { continue }
                let components = parts(path)
                guard let match = compare(fineInput, inputParts: fineParts, path: path, parts: components, resolution: 384),
                      match.3 == "line", match.0 <= 0.012 else { continue }
                refined.insert(OutlineCandidate(text: spelling, font: best.font, path: path, parts: components,
                                                score: match.0, size: match.1, baseline: match.2, mode: match.3), at: 1)
            }
        }
        let verified = best.score <= 0.012
        let alternatives = refined.dropFirst().filter { ($0.text != best.text || $0.font != best.font)
            && $0.mode == best.mode && $0.score <= best.score + 0.015 }
        let ambiguous = verified && !alternatives.isEmpty
        let textAmbiguous = verified && alternatives.contains { $0.text != best.text }
        let summaries: [[String: Any]] = refined.prefix(8).map {
            ["origin": ["x": Double(input.bounds.minX) - Double($0.path.boundingBoxOfPath.minX) * $0.size / 100, "y": $0.baseline],
             "outlineVerified": $0.score <= 0.012, "layoutVerified": $0.mode == "line", "text": $0.text, "font": $0.font, "size": $0.size, "distance": $0.score,
             "confidence": max(0, 1 - $0.score), "verification": $0.mode]
        }
        let bounds = path.boundingBoxOfPath
        let layoutVerified = best.mode == "line"
        return ["recognized": verified && !ambiguous && layoutVerified, "text": best.text, "font": best.font,
                "outlineVerified": verified, "layoutVerified": layoutVerified,
                "origin": ["x": Double(input.bounds.minX) - Double(best.path.boundingBoxOfPath.minX) * best.size / 100, "y": best.baseline],
                "size": best.size, "baseline": best.baseline, "confidence": max(0, 1 - best.score),
                "distance": best.score, "fontAmbiguous": ambiguous && !textAmbiguous, "textAmbiguous": textAmbiguous,
                "reason": !verified ? "outline-mismatch" : textAmbiguous ? "ambiguous-text" : ambiguous ? "ambiguous-font" : !layoutVerified ? "layout-mismatch" : "verified-outline",
                "message": !verified ? "轮廓差异过大，未确认识别。" : textAmbiguous ? "多个文字候选的轮廓相同，需要确认原文。" : ambiguous ? "多个本机字款的轮廓过于相似，需要选择字款。" : !layoutVerified ? "字形匹配，但原字距无法以默认排版恢复。" : "已用本机字体轮廓验证。",
                "candidates": summaries, "verification": best.mode,
                "bounds": ["x": bounds.minX, "y": bounds.minY, "width": bounds.width, "height": bounds.height],
                "proposalSource": hint.isEmpty ? "vision" : "hint", "proposedTexts": texts]
    }
}

private final class FontEngine {
    private let outlineRecognizer = OutlineRecognizer()

    func recognizeOutline(_ request: [String: Any]) -> [String: Any] {
        outlineRecognizer.recognize(request)
    }

    private var faces: [String: Face] = [:]
    private var fontList: [[String: Any]]?
    private let probes: [CoverageProbe]
    private let basicSamples: [Character]
    private let basicUnits: [UniChar]
    private let clusterSamples: [Character]

    init() throws {
        let config = try CoverageConfig.load()
        probes = try languageOrder.map { language in
            guard let rule = config.languages[language] else { throw CocoaError(.fileReadCorruptFile) }
            return try CoverageProbe(language: language, rule: rule, globallyExcluded: config.excludePostScript ?? [])
        }
        let samples = sampleCharacters(probes.map { String($0.overall) }.joined(separator: " "))
        var basic: [Character] = []
        var units: [UniChar] = []
        var clusters: [Character] = []
        for character in samples {
            if character.utf16.count == 1, let unit = character.utf16.first {
                basic.append(character)
                units.append(unit)
            } else {
                clusters.append(character)
            }
        }
        basicSamples = basic
        basicUnits = units
        clusterSamples = clusters
    }

    private func coverage(font: CTFont, id: String, url: URL?) -> (supports: [String], details: [String: Any]) {
        // Direct native mapping cannot trigger system fallback. Map simple probes
        // in one batch, then shape multi-unit probes to verify whole graphemes.
        var glyphs = Array(repeating: CGGlyph(0), count: basicUnits.count)
        if !basicUnits.isEmpty {
            _ = CTFontGetGlyphsForCharacters(font, basicUnits, &glyphs, basicUnits.count)
        }
        var available = Set(basicSamples.indices.compactMap { glyphs[$0] == 0 ? nil : basicSamples[$0] })
        if !clusterSamples.isEmpty {
            let charset = CTFontCopyCharacterSet(font) as CharacterSet
            let candidates = clusterSamples.filter { character in
                character.unicodeScalars.allSatisfy { scalar in
                    scalar.properties.isVariationSelector || scalar.properties.generalCategory == .format || charset.contains(scalar)
                }
            }
            let text = candidates.map(String.init).joined(separator: " ")
            let samples = clusters(in: text)
            let line = CTLineCreateWithAttributedString(lineText(text, font: font))
            var diagnostics = Diagnostics()
            diagnostics.inspect(line, font: font, id: id, url: url, offset: 0, clusters: samples)
            for (index, sample) in samples.enumerated()
            where !sample.character.isWhitespace && !diagnostics.missing.contains(index) {
                available.insert(sample.character)
            }
        }
        var supported: [String] = []
        var details: [String: Any] = [:]
        for probe in probes {
            let result = probe.evaluate(id: id, supports: available)
            details[probe.language] = result.details
            if result.supported { supported.append(probe.language) }
        }
        return (supported, details)
    }

    func fonts(refresh: Bool = false) -> [[String: Any]] {
        if refresh {
            fontList = nil
            faces.removeAll()
        }
        if let fontList { return fontList }
        let collection = CTFontCollectionCreateFromAvailableFonts(nil)
        let descriptors = CTFontCollectionCreateMatchingFontDescriptors(collection) as? [CTFontDescriptor] ?? []
        var byName: [String: [CTFontDescriptor]] = [:]
        for descriptor in descriptors {
            guard let id = CTFontDescriptorCopyAttribute(descriptor, kCTFontNameAttribute) as? String else { continue }
            byName[id, default: []].append(descriptor)
        }

        var records: [[String: Any]] = []
        var identities: [URL: AnyHashable] = [:]
        for id in byName.keys.sorted() {
            guard let candidates = byName[id] else { continue }
            var files = Set<AnyHashable>()
            var candidatesByURL: [(CTFontDescriptor, URL?)] = []
            for descriptor in candidates {
                let url = origin(descriptor)
                if let url {
                    let identity = identities[url]
                        ?? ((try? url.resourceValues(forKeys: [.fileResourceIdentifierKey]))?.fileResourceIdentifier as? AnyHashable)
                        ?? AnyHashable(url)
                    identities[url] = identity
                    if !files.insert(identity).inserted { continue }
                }
                candidatesByURL.append((descriptor, url))
            }
            if candidatesByURL.count > 1 {
                // A PostScript name cannot distinguish conflicting installed files. Use the
                // same file CoreText resolves by name first, while reporting the conflict.
                let preferred = origin(CTFontCreateWithName(id as CFString, 12, nil))
                candidatesByURL.sort { a, b in
                    if a.1 == b.1 { return false }
                    if let preferred {
                        if a.1 == preferred { return true }
                        if b.1 == preferred { return false }
                    }
                    return (a.1?.path ?? "") < (b.1?.path ?? "")
                }
            }
            for (descriptor, url) in candidatesByURL {
                let font = CTFontCreateWithFontDescriptor(descriptor, 12, nil)
                guard CTFontCopyPostScriptName(font) as String == id,
                      url == nil || origin(font) == url else { continue }
                let axes = variation(font, descriptor: descriptor)
                faces[id] = Face(descriptor: descriptor, font: font, url: url, axes: axes)
                let category = kind(font)
                let classification = coverage(font: font, id: id, url: url)
                records.append([
                    "id": id,
                    "family": CTFontCopyFamilyName(font) as String,
                    "style": CTFontCopyName(font, kCTFontStyleNameKey) as String? ?? "",
                    "isSerif": category.serif,
                    "isSansSerif": category.sans,
                    "isMonospaced": CTFontGetSymbolicTraits(font).contains(.traitMonoSpace),
                    "supports": classification.supports,
                    "languages": classification.supports + (classification.supports.contains("numbers") ? ["digits"] : []),
                    "coverage": classification.details,
                    "duplicateCount": max(1, files.count),
                    "variable": axes.variable,
                    "variationIssue": axes.issue as Any? ?? NSNull()
                ])
                break
            }
        }
        fontList = records
        return records
    }

    private func alternateSpecimen(for text: String, face: Face, id: String) -> (language: String, text: String)? {
        let charset = CTFontCopyCharacterSet(face.font) as CharacterSet
        let letters = text.unicodeScalars.filter { CharacterSet.letters.contains($0) }
        guard !letters.isEmpty, letters.filter({ charset.contains($0) }).count * 2 < letters.count else { return nil }

        let samples = [
            ("ar", "جمال الحروف العربية"), ("he", "אמנות האותיות"), ("zh-Hans", "春夏秋冬 山水天地"),
            ("ja", "いろはにほへと"), ("ko", "한글의 아름다움"), ("th", "ศิลปะตัวอักษร"),
            ("hi", "अक्षर और आकार"), ("el", "Γράμματα"), ("ru", "Искусство букв"),
            ("latin", "FORM AND SPACE"), ("digits", "0123456789")
        ]
        for (language, sample) in samples {
            guard sample.unicodeScalars.allSatisfy({ $0 == " " || charset.contains($0) }) else { continue }
            let line = CTLineCreateWithAttributedString(lineText(sample, font: face.font))
            var diagnostics = Diagnostics()
            diagnostics.inspect(line, font: face.font, id: id, url: face.url, offset: 0, clusters: clusters(in: sample))
            if diagnostics.missing.isEmpty && !diagnostics.fallbackBlocked { return (language, sample) }
        }
        return nil
    }

    func preview(_ request: [String: Any]) -> [String: Any] {
        let width = min(1400, max(1, (request["width"] as? NSNumber)?.intValue ?? 480))
        let scale = min(3, max(1, (request["scale"] as? NSNumber)?.doubleValue ?? 2))
        let fit = request["mode"] as? String == "fit"
        let minimumSize: CGFloat = fit ? 18 : 6
        var size = CGFloat(min(96, max(minimumSize, (request["size"] as? NSNumber)?.doubleValue ?? 32)))
        var result: [String: Any] = [
            "width": Int(ceil(Double(width) * scale)), "height": 0,
            "layoutWidth": width, "layoutHeight": 0, "fontSize": size,
            "mode": fit ? "fit" : "wrap", "lineCount": 0,
            "image": NSNull(), "png": NSNull(), "missing": [String](), "fallback": [String](),
            "fallbackBlocked": false, "loadError": NSNull(),
            "variationIssue": NSNull(), "actualPostscript": NSNull()
        ]
        _ = fonts()
        guard let id = request["id"] as? String, let face = faces[id] else {
            result["loadError"] = "这个字款在 macOS 中不可用。"
            return result
        }

        var text = String(((request["text"] as? String) ?? "").prefix(500))
        if request["autoSample"] as? Bool == true, let specimen = alternateSpecimen(for: text, face: face, id: id) {
            text = specimen.text
            result["sampleText"] = text
            result["sampleLanguage"] = specimen.language
            result["autoSample"] = true
        }
        let paragraphs = paragraphs(in: text)
        let padding: CGFloat = 5
        let availableWidth = max(1, CGFloat(width) - 2 * padding)
        func faceAtSize(_ value: CGFloat) -> CTFont {
            CTFontCreateCopyWithAttributes(face.font, value, nil, nil)
        }
        var font = faceAtSize(size)
        func fits(_ candidate: CTFont) -> Bool {
            paragraphs.allSatisfy { paragraph in
                let line = CTLineCreateWithAttributedString(lineText(paragraph.text, font: candidate))
                return PreviewLine(line, offset: paragraph.offset, font: candidate).width <= availableWidth
            }
        }
        if fit && !fits(font) {
            // Use the largest size that fits each hard line. If even 18 does not
            // fit, retain 18 and let the same typesetter wrap it.
            size = minimumSize
            font = faceAtSize(size)
            if fits(font) {
                var low = Int(minimumSize) + 1
                var high = Int(min(96, (request["size"] as? NSNumber)?.doubleValue ?? 32))
                while low <= high {
                    let middle = (low + high) / 2
                    let candidate = faceAtSize(CGFloat(middle))
                    if fits(candidate) {
                        size = CGFloat(middle)
                        font = candidate
                        low = middle + 1
                    } else {
                        high = middle - 1
                    }
                }
            }
        }

        let actual = CTFontCopyPostScriptName(font) as String
        result["actualPostscript"] = actual
        result["fontSize"] = size
        guard actual == id, face.url == nil || origin(font) == face.url else {
            result["loadError"] = "CoreText 没有加载请求的字款。"
            return result
        }
        if let issue = face.axes.issue ?? (face.axes.variable ? variation(font, descriptor: face.descriptor).issue : nil) {
            result["variationIssue"] = issue
            return result
        }

        let lines = layout(paragraphs, font: font, width: availableWidth)
        let leading = max(2, CTFontGetLeading(font))
        // Pathological narrow widths may be smaller than even one grapheme.
        // Expand that image instead of cropping the glyph or changing its shape.
        let layoutWidth = max(CGFloat(width), ceil((lines.map(\.width).max() ?? 0) + 2 * padding))
        let layoutHeight = ceil(lines.reduce(2 * padding) { $0 + $1.ascent + $1.descent }
            + CGFloat(max(0, lines.count - 1)) * leading)
        // Long samples with hundreds of hard breaks still fit a bounded bitmap.
        // A lower raster resolution preserves the layout and every line.
        let rasterScale = min(scale, sqrt(12_000_000 / (layoutWidth * layoutHeight)),
                              30_000 / layoutWidth, 30_000 / layoutHeight)
        let pixelWidth = Int(ceil(layoutWidth * rasterScale))
        let pixelHeight = Int(ceil(layoutHeight * rasterScale))
        result["width"] = pixelWidth
        result["height"] = pixelHeight
        result["layoutWidth"] = layoutWidth
        result["layoutHeight"] = layoutHeight
        result["lineCount"] = lines.count
        result["rasterScale"] = rasterScale
        guard let context = CGContext(data: nil, width: pixelWidth, height: pixelHeight,
                                      bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
            result["loadError"] = "无法创建预览图。"
            return result
        }
        context.scaleBy(x: rasterScale, y: rasterScale)
        context.textMatrix = .identity
        let characters = clusters(in: text)
        var top = layoutHeight - padding
        var diagnostics = Diagnostics()
        for line in lines {
            let baseline = top - line.ascent
            diagnostics.inspect(line.line, font: font, id: id, url: face.url, offset: line.offset, clusters: characters) { run, range in
                context.textPosition = CGPoint(x: padding + line.xOffset, y: baseline)
                CTRunDraw(run, context, range)
            }
            top = baseline - line.descent - leading
        }
        result["fallback"] = diagnostics.fallback.sorted()
        result["fallbackBlocked"] = diagnostics.fallbackBlocked
        var seen = Set<Character>()
        result["missing"] = diagnostics.missing.sorted().compactMap { index -> String? in
            let character = characters[index].character
            return seen.insert(character).inserted ? String(character) : nil
        }
        guard let image = context.makeImage(),
              let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
            result["loadError"] = "无法编码预览图。"
            return result
        }
        let encoded = png.base64EncodedString()
        result["image"] = encoded
        result["png"] = encoded
        return result
    }
}

private let engine: FontEngine
do {
    engine = try FontEngine()
} catch {
    FileHandle.standardError.write(Data("Font Manage: could not load coverage.json: \(error.localizedDescription)\n".utf8))
    exit(2)
}
while let line = readLine() {
    autoreleasepool {
        let request = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any]
        var reply: [String: Any]
        switch request?["op"] as? String {
        case "fonts": reply = ["fonts": engine.fonts(refresh: request?["refresh"] as? Bool ?? false)]
        case "preview": reply = engine.preview(request!)
        case "recognizeOutline": reply = engine.recognizeOutline(request!)
        default: reply = ["error": "未知的字体助手请求。"]
        }
        reply["seq"] = request?["seq"] ?? NSNull()
        if let data = try? JSONSerialization.data(withJSONObject: reply) {
            FileHandle.standardOutput.write(data)
            FileHandle.standardOutput.write(Data([0x0A]))
        }
    }
}
