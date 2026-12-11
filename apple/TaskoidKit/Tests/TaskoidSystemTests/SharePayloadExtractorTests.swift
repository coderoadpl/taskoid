import Foundation
import TaskoidSystem
import Testing

struct SharePayloadExtractorTests {
    @Test func combinesTitleWithTheWholeWebLink() throws {
        let address = "https://example.test/a%20b?q=one%2Btwo#part"
        let url = try #require(URL(string: address))
        #expect(try SharePayloadExtractor.extract(title: " \tRelease\0\n notes ", url: url).text == "\"Release notes\" \(address)")
        #expect(try SharePayloadExtractor.extract(url: url, text: address).text == address)
        #expect(try SharePayloadExtractor.extract(url: url, text: "Release notes").text == "\"Release notes\" \(address)")
    }

    @Test func quotesGrammarLikeTextAndEscapesEmbeddedQuotesAndTrailingBackslash() throws {
        let input = #"A "draft" assign:me p2 #Notes\"#
        let quoted = #""A \"draft\" assign:me p2 #Notes\\""#
        let url = try #require(URL(string: "https://example.test/notes"))
        #expect(try SharePayloadExtractor.extract(text: input).text == quoted)
        #expect(try SharePayloadExtractor.extract(title: input).text == quoted)
        #expect(try SharePayloadExtractor.extract(title: input, url: url).text == "\(quoted) \(url.absoluteString)")
        #expect(try SharePayloadExtractor.extract(url: url, text: input).text == "\(quoted) \(url.absoluteString)")
    }

    @Test func stripsSpoofingControlsButPreservesRTLTextAndEmojiJoiners() throws {
        let controls = "\u{061C}\u{200B}\u{200E}\u{200F}\u{202A}\u{202B}\u{202C}\u{202D}\u{202E}\u{2066}\u{2067}\u{2068}\u{2069}\u{FEFF}"
        let text = "العربية שלום 👩🏽‍💻"
        #expect(try SharePayloadExtractor.extract(text: " \0العربية\(controls)\u{0085}\r\n\tשלום 👩🏽‍💻 ").text == "\"\(text)\"")
        #expect(try SharePayloadExtractor.extract(title: "Re\u{202E}lease").text == "\"Release\"")
        #expect(throws: SharePayloadExtractor.Failure.empty) { try SharePayloadExtractor.extract(text: "\n\0\u{0002} \(controls)") }
    }

    @Test(arguments: ["javascript:example()", "file:///tmp/test", "ftp://example.test", "https:relative", "https://name:password@example.test"])
    func rejectsUnsupportedURLAttachments(address: String) throws {
        let url = try #require(URL(string: address))
        #expect(throws: SharePayloadExtractor.Failure.unsupportedURL) {
            try SharePayloadExtractor.extract(title: "Not a fallback", url: url)
        }
    }

    @Test func rejectsOversizeInputRatherThanCuttingAURLOrGrapheme() throws {
        let boundary = String(repeating: "😀", count: 999)
        #expect(try SharePayloadExtractor.extract(text: "\n\(boundary) ").text == "\"\(boundary)\"")
        #expect(throws: SharePayloadExtractor.Failure.tooLong) { try SharePayloadExtractor.extract(text: boundary + "a") }
        let escapes = String(repeating: "\\", count: 1_000)
        #expect(throws: SharePayloadExtractor.Failure.tooLong) { try SharePayloadExtractor.extract(text: escapes) }
        let longURL = try #require(URL(string: "https://example.test/" + String(repeating: "a", count: 2_000)))
        #expect(throws: SharePayloadExtractor.Failure.tooLong) { try SharePayloadExtractor.extract(url: longURL) }
        let shortURL = try #require(URL(string: "https://example.test"))
        #expect(throws: SharePayloadExtractor.Failure.tooLong) { try SharePayloadExtractor.extract(title: boundary, url: shortURL) }
    }

    @Test func rejectsRawOversizeEvenIfNormalizationWouldMakeItFit() throws {
        let boundary = String(repeating: " ", count: 7_997) + "Fit"
        #expect(try SharePayloadExtractor.extract(text: boundary).text == "\"Fit\"")
        #expect(throws: SharePayloadExtractor.Failure.tooLong) { try SharePayloadExtractor.extract(text: " " + boundary) }
        #expect(throws: SharePayloadExtractor.Failure.tooLong) { try SharePayloadExtractor.extract(title: " " + boundary, text: "Small") }
    }
}
