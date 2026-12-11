import Foundation
import TaskoidSystem
import Testing

struct SharePayloadExtractorTests {
    @Test func combinesTitleWithTheWholeWebLink() throws {
        let address = "https://example.test/a%20b?q=one%2Btwo#part"
        let url = try #require(URL(string: address))
        #expect(try SharePayloadExtractor.extract(title: " \tRelease\0\n notes ", url: url).text == "Release notes \(address)")
        #expect(try SharePayloadExtractor.extract(url: url, text: address).text == address)
        #expect(try SharePayloadExtractor.extract(url: url, text: "Release notes").text == "Release notes \(address)")
    }

    @Test func normalizesPlainTextWithoutTreatingItAsExecutable() throws {
        #expect(try SharePayloadExtractor.extract(text: " \0 Zapisz\u{0085}\r\n\t👩🏽‍💻  javascript:example() ").text == "Zapisz 👩🏽‍💻 javascript:example()")
        #expect(throws: SharePayloadExtractor.Failure.empty) { try SharePayloadExtractor.extract(text: "\n\0\u{0002} ") }
    }

    @Test(arguments: ["javascript:example()", "file:///tmp/test", "ftp://example.test", "https:relative", "https://name:password@example.test"])
    func rejectsUnsupportedURLAttachments(address: String) throws {
        let url = try #require(URL(string: address))
        #expect(throws: SharePayloadExtractor.Failure.unsupportedURL) {
            try SharePayloadExtractor.extract(title: "Not a fallback", url: url)
        }
    }

    @Test func rejectsOversizeInputRatherThanCuttingAURLOrGrapheme() throws {
        let boundary = String(repeating: "😀", count: 1_000)
        #expect(try SharePayloadExtractor.extract(text: "\n\(boundary) ").text == boundary)
        #expect(throws: SharePayloadExtractor.Failure.tooLong) { try SharePayloadExtractor.extract(text: boundary + "a") }
        let longURL = try #require(URL(string: "https://example.test/" + String(repeating: "a", count: 2_000)))
        #expect(throws: SharePayloadExtractor.Failure.tooLong) { try SharePayloadExtractor.extract(url: longURL) }
        let shortURL = try #require(URL(string: "https://example.test"))
        #expect(throws: SharePayloadExtractor.Failure.tooLong) { try SharePayloadExtractor.extract(title: boundary, url: shortURL) }
    }
}
