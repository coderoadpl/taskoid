import Foundation
import Testing
@testable import TaskoidFeatures

@Suite
struct MarkdownDocumentTests {
    @Test func blocksKeepTheirStructure() {
        let source = """
            # Plan
            First line
            second **line**

            - milk
              - oat
            1. one
            - [x] paid
            > quoted
            ---
            ```swift
            let a = "**raw**"
            ```
            """
        let shapes = MarkdownDocument(source).blocks.map { block in
            switch block {
            case .heading(let level, let text): "h\(level):\(plain(text))"
            case .paragraph(let text): "p:\(plain(text))"
            case .item(let marker, let depth, let text): "\(depth)\(marker)\(plain(text))"
            case .quote(let text): "q:\(plain(text))"
            case .code(let text): "c:\(text)"
            case .rule: "rule"
            }
        }
        #expect(shapes == ["h1:Plan", "p:First line\nsecond line", "0•milk", "1•oat", "01.one", "0☑paid", "q:quoted", "rule", #"c:let a = "**raw**""#])
    }

    @Test func onlyWebAndMailLinksAreClickable() {
        #expect(links("[site](https://example.test/a) and [mail](mailto:a@example.test)") == ["https://example.test/a", "mailto:a@example.test"])
        #expect(links("[x](javascript:alert) [y](file:///etc/passwd) [z](taskoid://open)").isEmpty)
        #expect(links("See https://example.test/path?q=1.") == ["https://example.test/path?q=1"])
        #expect(links("`https://example.test`").isEmpty)
    }

    @Test(arguments: ["**never closed", "[broken](", "```\nopen fence", "# ", "####### seven", "- ", "|a|b|\n|-", "\u{0}\u{FFFD}\u{202E}abc", "<script>alert(1)</script>", "\\", "&#xZZ;", ""])
    func malformedInputStaysReadable(source: String) {
        let text = MarkdownDocument(source).blocks.map(text).joined()
        #expect(text.isEmpty == source.isEmpty)
    }

    @Test func hugeOrDeeplyNestedInputFallsBackToPlainText() {
        let inputs = [
            String(repeating: "a **b** ", count: 200_000), String(repeating: "[", count: 20_000), String(repeating: "*", count: 3_999),
            String(repeating: "> ", count: 15_000), String(repeating: "- a\n", count: 10_000), String(repeating: "\n", count: 39_000),
            String(repeating: " ", count: 39_000) + "- deep", String(repeating: "👩‍👩‍👧‍👦", count: 3_000), String(repeating: "`", count: 39_999),
        ]
        for input in inputs {
            let document = MarkdownDocument(input)
            #expect(document.blocks.count <= MarkdownDocument.maximumBlocks + 2)
        }
        let long = String(repeating: "a **b** ", count: 200_000)
        #expect(MarkdownDocument(long).blocks == [.paragraph(AttributedString(long))])
    }

    private func plain(_ text: AttributedString) -> String { String(text.characters) }

    private func text(_ block: MarkdownBlock) -> String {
        switch block {
        case .heading(_, let text), .paragraph(let text), .item(_, _, let text), .quote(let text): plain(text)
        case .code(let text): text
        case .rule: "-"
        }
    }

    private func links(_ source: String) -> [String] {
        MarkdownDocument(source).blocks.flatMap { block -> [String] in
            guard case .paragraph(let text) = block else { return [] }
            return text.runs.compactMap { $0.link?.absoluteString }
        }
    }
}
