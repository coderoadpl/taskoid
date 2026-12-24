import Foundation

enum MarkdownBlock: Equatable {
    case heading(level: Int, AttributedString)
    case paragraph(AttributedString)
    case item(marker: String, depth: Int, AttributedString)
    case quote(AttributedString)
    case code(String)
    case rule
}

struct MarkdownDocument: Equatable {
    static let maximumLength = 40_000
    static let maximumBlocks = 600
    static let maximumInlineLength = 4_000
    private static let maximumInlineMarkers = 200
    private static let maximumDepth = 6
    private static let linkSchemes: Set = ["http", "https", "mailto"]
    private static let linkDetector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)

    let blocks: [MarkdownBlock]

    init(_ source: String) {
        guard source.utf16.count <= Self.maximumLength, let blocks = Self.blocks(in: source) else {
            blocks = [.paragraph(AttributedString(source))]
            return
        }
        self.blocks = blocks
    }

    private static func blocks(in source: String) -> [MarkdownBlock]? {
        var blocks: [MarkdownBlock] = []
        var paragraph: [Substring] = []
        var quote: [Substring] = []
        var fence: (marker: String, lines: [Substring])?

        func flush() {
            if !paragraph.isEmpty { blocks.append(.paragraph(inline(paragraph.joined(separator: "\n")))) }
            if !quote.isEmpty { blocks.append(.quote(inline(quote.joined(separator: "\n")))) }
            paragraph = []
            quote = []
        }

        for line in source.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline) {
            guard blocks.count < maximumBlocks else { return nil }
            let text = line.drop { $0 == " " || $0 == "\t" }
            if let open = fence {
                if text.hasPrefix(open.marker), text.allSatisfy({ $0 == open.marker.first || $0.isWhitespace }) {
                    blocks.append(.code(open.lines.joined(separator: "\n")))
                    fence = nil
                } else {
                    fence?.lines.append(line)
                }
            } else if let marker = fenceMarker(text) {
                flush()
                fence = (marker, [])
            } else if text.isEmpty {
                flush()
            } else if let heading = heading(text) {
                flush()
                blocks.append(heading)
            } else if isRule(text) {
                flush()
                blocks.append(.rule)
            } else if text.hasPrefix(">") {
                if !paragraph.isEmpty { flush() }
                quote.append(text.drop { $0 == ">" || $0 == " " })
            } else if let item = item(text, indentation: line.prefix(line.count - text.count)) {
                flush()
                blocks.append(item)
            } else {
                if !quote.isEmpty { flush() }
                paragraph.append(line)
            }
        }
        if let fence { blocks.append(.code(fence.lines.joined(separator: "\n"))) }
        flush()
        return blocks
    }

    private static func fenceMarker(_ line: Substring) -> String? {
        guard let first = line.first, first == "`" || first == "~" else { return nil }
        let marker = line.prefix { $0 == first }
        guard marker.count >= 3, !line.dropFirst(marker.count).contains("`") else { return nil }
        return String(marker)
    }

    private static func heading(_ line: Substring) -> MarkdownBlock? {
        let level = line.prefix { $0 == "#" }.count
        let title = line.dropFirst(level).trimmingCharacters(in: .whitespaces)
        guard (1...6).contains(level), line.dropFirst(level).first == " ", !title.isEmpty else { return nil }
        return .heading(level: level, inline(title))
    }

    private static func isRule(_ line: Substring) -> Bool {
        guard let first = line.first, "-*_".contains(first) else { return false }
        return line.count { $0 == first } >= 3 && line.allSatisfy { $0 == first || $0 == " " }
    }

    private static func item(_ line: Substring, indentation: Substring) -> MarkdownBlock? {
        let marker = line.prefix { $0 != " " }
        let content = line.dropFirst(marker.count + 1)
        guard marker.count < line.count, !content.allSatisfy(\.isWhitespace) else { return nil }
        let isOrdered = marker.last == "." && (2...10).contains(marker.count) && marker.dropLast().utf8.allSatisfy { (48...57).contains($0) }
        guard isOrdered || ["-", "*", "+"].contains(marker) else { return nil }
        let width = indentation.prefix(maximumDepth * 4).reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
        let depth = min(maximumDepth, width / 2)
        for (box, symbol) in [("[ ] ", "☐"), ("[x] ", "☑"), ("[X] ", "☑")] where !isOrdered && content.hasPrefix(box) {
            return .item(marker: symbol, depth: depth, inline(String(content.dropFirst(box.count))))
        }
        return .item(marker: isOrdered ? String(marker) : "•", depth: depth, inline(String(content)))
    }

    private static func inline(_ source: String) -> AttributedString {
        guard source.utf16.count <= maximumInlineLength,
              source.utf8.count(where: { "*_~`[]<".utf8.contains($0) }) <= maximumInlineMarkers,
              var text = try? AttributedString(markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) else {
            return AttributedString(source)
        }
        for run in text.runs {
            if let link = run.link, !linkSchemes.contains(link.scheme?.lowercased() ?? "") { text[run.range].link = nil }
            if run.imageURL != nil { text[run.range].imageURL = nil }
        }
        linkBareAddresses(in: &text)
        return text
    }

    private static func linkBareAddresses(in text: inout AttributedString) {
        let plain = String(text.characters)
        guard plain.contains("://"), let linkDetector else { return }
        for match in linkDetector.matches(in: plain, range: NSRange(plain.startIndex..., in: plain)) {
            guard let url = match.url, ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
                  let source = Range(match.range, in: plain), plain[source].lowercased().hasPrefix("http"),
                  let range = Range(match.range, in: text),
                  text[range].runs.allSatisfy({ $0.link == nil && $0.inlinePresentationIntent?.contains(.code) != true }) else { continue }
            text[range].link = url
        }
    }
}
