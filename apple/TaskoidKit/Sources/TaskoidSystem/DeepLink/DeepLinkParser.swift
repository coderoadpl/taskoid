import Foundation

public enum DeepLinkError: Error, Equatable, Sendable {
    case scheme, route, identifier, query, fieldLength, invalidCharacters
}

public enum DeepLinkParser {
    public static let titleLimit = 500
    public static let dueLimit = 64

    public static func parse(_ url: URL) throws -> DeepLink { try parse(url.absoluteString) }

    public static func parse(_ raw: String) throws -> DeepLink {
        guard raw.hasPrefix("taskoid://") else { throw DeepLinkError.scheme }
        guard !hasControlCharacters(raw), !raw.contains("#"),
              URL(string: raw, encodingInvalidCharacters: false) != nil else { throw DeepLinkError.invalidCharacters }
        let address = raw.dropFirst("taskoid://".count).split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        guard let path = address.first else { throw DeepLinkError.route }
        if path == "add" {
            return try .add(address.count == 1 ? .init() : capture(address[1]))
        }
        let route = path.split(separator: "/", omittingEmptySubsequences: false)
        guard address.count == 1 || route.first == "task" else { throw DeepLinkError.query }
        guard route.count == 2, !route[1].isEmpty else { throw DeepLinkError.route }
        let id = String(route[1])
        switch route[0] {
        case "task":
            guard id.wholeMatch(of: /tsk_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}/) != nil ||
                  id.wholeMatch(of: /[A-Z]{2,6}-[1-9][0-9]*/) != nil else { throw DeepLinkError.identifier }
            guard address.count == 2 else { return .task(id) }
            let query = address[1]
            let storeKey = query.dropFirst("store=".count)
            guard query.hasPrefix("store="), storeKey.wholeMatch(of: /[0-9a-f]{64}/) != nil else { throw DeepLinkError.query }
            return .scopedTask(id, storeKey: String(storeKey))
        case "epic":
            guard id.wholeMatch(of: /epc_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}/) != nil else { throw DeepLinkError.identifier }
            return .epic(id)
        case "project":
            guard isProjectReference(id) else { throw DeepLinkError.identifier }
            return .project(id)
        case "worklog":
            return try .workLog(canonicalWorkLogID(id))
        case "view":
            guard let view = DeepLink.View(rawValue: id) else { throw DeepLinkError.route }
            return .view(view)
        default: throw DeepLinkError.route
        }
    }

    static func canonicalWorkLogID(_ id: String) throws -> String {
        let canonical = id.hasPrefix("wlg_") ? "wl_" + id.dropFirst(4) : id
        guard canonical.wholeMatch(of: /wl_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}/) != nil else { throw DeepLinkError.identifier }
        return canonical
    }

    public static func isProjectReference(_ value: String) -> Bool {
        value.wholeMatch(of: /[A-Z]{2,6}|prj_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}/) != nil
    }

    private static func capture(_ query: Substring) throws -> DeepLink.Capture {
        guard !query.isEmpty else { throw DeepLinkError.query }
        var values: [Substring: String] = [:]
        for field in query.split(separator: "&", omittingEmptySubsequences: false) {
            let pair = field.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            guard pair.count == 2, ["title", "project", "due"].contains(pair[0]), values[pair[0]] == nil else {
                throw DeepLinkError.query
            }
            let encoded = pair[1].replacingOccurrences(of: "+", with: " ")
            guard let value = encoded.removingPercentEncoding, !hasControlCharacters(value) else {
                throw DeepLinkError.invalidCharacters
            }
            values[pair[0]] = value
        }
        guard (values["title"]?.utf16.count ?? 0) <= titleLimit, (values["due"]?.utf16.count ?? 0) <= dueLimit else {
            throw DeepLinkError.fieldLength
        }
        if let project = values["project"], !isProjectReference(project) { throw DeepLinkError.identifier }
        return .init(title: values["title"], project: values["project"], due: values["due"])
    }

    private static func hasControlCharacters(_ value: String) -> Bool {
        value.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
    }
}
