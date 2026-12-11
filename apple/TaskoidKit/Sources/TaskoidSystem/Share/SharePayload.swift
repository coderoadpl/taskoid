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

    public static func extract(title: String? = nil, url: URL? = nil, text: String? = nil) throws -> SharePayload {
        let plain = normalize(text ?? "")
        let raw: String
        if let url {
            guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
                  let host = url.host(), !host.isEmpty, url.user == nil, url.password == nil else {
                throw Failure.unsupportedURL
            }
            let link = url.absoluteString
            guard !link.unicodeScalars.contains(where: isSeparator) else { throw Failure.unsupportedURL }
            let title = normalize(title ?? "")
            raw = [title.isEmpty ? (plain == link ? "" : plain) : title, link].filter { !$0.isEmpty }.joined(separator: " ")
        } else {
            raw = plain.isEmpty ? normalize(title ?? "") : plain
        }
        guard !raw.isEmpty else { throw Failure.empty }
        guard raw.utf16.count <= textLimit else { throw Failure.tooLong }
        return SharePayload(text: raw)
    }

    private static func normalize(_ text: String) -> String {
        text.unicodeScalars.split(whereSeparator: isSeparator).map(String.init).joined(separator: " ")
    }

    private static func isSeparator(_ scalar: Unicode.Scalar) -> Bool {
        CharacterSet.whitespacesAndNewlines.contains(scalar) || scalar.properties.generalCategory == .control
    }
}
