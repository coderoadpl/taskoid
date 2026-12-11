import Foundation

public enum DeepLink: Equatable, Sendable {
    public enum View: String, CaseIterable, Sendable {
        case today, inbox, upcoming, portfolio, overview
    }

    public struct Capture: Equatable, Sendable {
        public let title: String?
        public let project: String?
        public let due: String?

        public init(title: String? = nil, project: String? = nil, due: String? = nil) {
            self.title = title
            self.project = project
            self.due = due
        }
    }

    case task(String), scopedTask(String, storeKey: String), epic(String), project(String), workLog(String), view(View), add(Capture)

    public var url: URL? {
        var parts = URLComponents()
        parts.scheme = "taskoid"
        switch self {
        case .task(let id): parts.host = "task"; parts.path = "/\(id)"
        case .scopedTask(let id, let storeKey):
            parts.host = "task"
            parts.path = "/\(id)"
            parts.queryItems = [URLQueryItem(name: "store", value: storeKey)]
        case .epic(let id): parts.host = "epic"; parts.path = "/\(id)"
        case .project(let id): parts.host = "project"; parts.path = "/\(id)"
        case .workLog(let id):
            guard let canonical = try? DeepLinkParser.canonicalWorkLogID(id) else { return nil }
            parts.host = "worklog"
            parts.path = "/\(canonical)"
            return parts.url
        case .view(let view): parts.host = "view"; parts.path = "/\(view.rawValue)"
        case .add(let capture):
            parts.host = "add"
            let fields = [("title", capture.title), ("project", capture.project), ("due", capture.due)]
                .compactMap { name, value in value.map { URLQueryItem(name: name, value: $0) } }
            if !fields.isEmpty {
                parts.queryItems = fields
                parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
            }
        }
        guard let url = parts.url, (try? DeepLinkParser.parse(url)) == self else { return nil }
        return url
    }
}
