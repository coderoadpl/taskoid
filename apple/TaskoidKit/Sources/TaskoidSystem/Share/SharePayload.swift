import Foundation

public struct SharePayload: Equatable, Sendable {
    public let text: String
}

public enum SharePayloadExtractor {
    public enum Failure: LocalizedError, Equatable {
        case empty
        case unsupportedURL
        case tooLong

        public var errorDescription: String? {
            switch self {
            case .empty: "There is no text or web link to share."
            case .unsupportedURL: "Share an HTTP or HTTPS web link without embedded credentials."
            case .tooLong: "This share is too long. Share up to 2,000 characters, including the full link."
            }
        }
    }

    package static let textLimit = 2_000
    private static let rawLimit = 4 * textLimit

    public static func extract(title: String? = nil, url: URL? = nil, text: String? = nil) throws -> SharePayload {
        let link = url?.absoluteString
        for input in [title, text, link].compactMap(\.self) {
            guard input.utf16.prefix(rawLimit + 1).count <= rawLimit else { throw Failure.tooLong }
        }
        let plain = normalize(text ?? "")
        let heading = normalize(title ?? "")
        let raw: String
        if let url, let link {
            guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
                  let host = url.host(), !host.isEmpty, url.user == nil, url.password == nil,
                  !link.unicodeScalars.contains(where: { isSeparator($0) || isSpoofingFormat($0) }) else {
                throw Failure.unsupportedURL
            }
            let literal = heading.isEmpty ? (plain == link ? "" : plain) : heading
            raw = literal.isEmpty ? link : "\(quoted(literal)) \(link)"
        } else {
            let literal = plain.isEmpty ? heading : plain
            guard !literal.isEmpty else { throw Failure.empty }
            raw = quoted(literal)
        }
        guard raw.utf16.count <= textLimit else { throw Failure.tooLong }
        return SharePayload(text: raw)
    }

    private static func quoted(_ text: String) -> String {
        let escaped = text.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        return "\"\(escaped)\""
    }

    private static func normalize(_ text: String) -> String {
        text.unicodeScalars.filter { !isSpoofingFormat($0) }.split(whereSeparator: isSeparator).map(String.init).joined(separator: " ")
    }

    private static func isSpoofingFormat(_ scalar: Unicode.Scalar) -> Bool {
        scalar.properties.generalCategory == .format && scalar.value != 0x200C && scalar.value != 0x200D
    }

    private static func isSeparator(_ scalar: Unicode.Scalar) -> Bool {
        CharacterSet.whitespacesAndNewlines.contains(scalar) || scalar.properties.generalCategory == .control
    }
}
