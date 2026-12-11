import Foundation

public enum DeepLink: Equatable, Sendable {
    public enum View: String, CaseIterable, Sendable {
        case today, inbox, upcoming, portfolio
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

    case task(String), epic(String), project(String), workLog(String), view(View), add(Capture)

    public var url: URL? {
        var parts = URLComponents()
        parts.scheme = "taskoid"
        switch self {
        case .task(let id): parts.host = "task"; parts.path = "/\(id)"
        case .epic(let id): parts.host = "epic"; parts.path = "/\(id)"
        case .project(let id): parts.host = "project"; parts.path = "/\(id)"
        case .workLog(let id): parts.host = "worklog"; parts.path = "/\(id)"
        case .view(let view): parts.host = "view"; parts.path = "/\(view.rawValue)"
        case .add(let capture):
            parts.host = "add"
            let fields = [("title", capture.title), ("project", capture.project), ("due", capture.due)]
                .compactMap { name, value in value.map { URLQueryItem(name: name, value: $0) } }
            if !fields.isEmpty { parts.queryItems = fields }
        }
        guard let url = parts.url, (try? DeepLinkParser.parse(url)) == self else { return nil }
        return url
    }
}
