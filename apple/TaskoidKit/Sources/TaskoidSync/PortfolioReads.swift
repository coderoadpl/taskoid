import Foundation
import TaskoidAPI
import TaskoidStore

package enum WorkspaceAuthorization: String, Codable, Sendable {
    case oauth
}

package struct WorkspaceConnection: Codable, Equatable, Sendable {
    package let origin: URL
    package let principalID: String
    package let workspaceID: String
    package let slug: String
    package let name: String
    package let timezone: String
    package let weekStart: Int
    package let authorization: WorkspaceAuthorization?
    package var grantID: UUID?
    package var storeInstallID: String?

    package init(origin: URL, principalID: String, workspaceID: String, slug: String, name: String, timezone: String, weekStart: Int,
                 authorization: WorkspaceAuthorization? = nil) {
        self.origin = origin
        self.principalID = principalID
        self.workspaceID = workspaceID
        self.slug = slug
        self.name = name
        self.timezone = timezone
        self.weekStart = weekStart
        self.authorization = authorization
    }

    package var identity: StoreIdentity {
        .init(origin: origin.absoluteString, principalId: principalID, workspaceId: workspaceID)
    }

    package var withoutBindings: Self {
        var connection = self
        connection.grantID = nil
        connection.storeInstallID = nil
        return connection
    }

    package func mayUseStore(_ installID: String?) -> Bool {
        guard let storeInstallID, let installID else { return true }
        return storeInstallID == installID
    }

    package func mayShareStore(with other: Self) -> Bool {
        identity == other.identity && mayUseStore(other.storeInstallID)
    }

    package static func validateOrigin(_ value: String) throws -> URL {
        try HTTPSyncTransport.origin(value.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    package static func discover(_ url: URL, session: URLSession? = nil, oauth: OAuthSession? = nil) async throws -> Self {
        let origin = try validateOrigin(url.absoluteString)
        if let oauth, oauth.issuer != origin { throw SyncError.scopeMismatch }
        let client = TaskoidClient(serverURL: origin, workspaceSlug: nil, sessionID: UUID(), host: "taskoid-onboarding",
                                  session: session ?? HTTPSyncTransport.session(), authorizer: oauth)
        let me = try await HTTPSyncTransport.normalized { try await client.currentMe().data }
        guard me.actor?.kind == .human else { throw SyncError.accessLost }
        return .init(origin: origin, principalID: me.user.id, workspaceID: me.workspace.id, slug: me.workspace.slug,
                     name: me.workspace.name, timezone: me.workspace.timezone, weekStart: me.workspace.weekStart,
                     authorization: oauth.map { _ in .oauth })
    }
}

package struct PortfolioDays: Codable, Equatable, Sendable {
    package let from: String
    package let through: String

    package init(from: String, through: String) {
        self.from = from
        self.through = through
    }

    package func contains(_ other: Self) -> Bool { from <= other.from && other.through <= through }
}

package struct PortfolioData: Codable, Sendable {
    package struct Group: Codable, Sendable {
        package let id: String
        package let key: String?
        package let name: String
        package let bars: [Bar]

        package init(id: String, key: String?, name: String, bars: [Bar]) {
            self.id = id
            self.key = key
            self.name = name
            self.bars = bars
        }
    }

    package struct Bar: Codable, Sendable {
        package let epicID: String?
        package let ref: String?
        package let name: String
        package let start: String
        package let end: String
        package let endSource: String
        package let percent: Double?
        package let blocked: Bool
        package let ticks: [Date]

        package init(epicID: String?, ref: String?, name: String, start: String, end: String, endSource: String,
                     percent: Double?, blocked: Bool, ticks: [Date]) {
            self.epicID = epicID
            self.ref = ref
            self.name = name
            self.start = start
            self.end = end
            self.endSource = endSource
            self.percent = percent
            self.blocked = blocked
            self.ticks = ticks
        }
    }

    package let timezone: String
    package let groups: [Group]

    package init(timezone: String, groups: [Group]) {
        self.timezone = timezone
        self.groups = groups
    }

    init(_ payload: SyncPortfolio) {
        timezone = payload.timezone
        var groups = payload.projects.map { project in
            var bars = project.epics.map {
                Bar(epicID: $0.id, ref: $0.ref, name: $0.name, start: $0.span.start, end: $0.span.end, endSource: $0.span.endSource,
                    percent: $0.percent.map(Double.init), blocked: $0.blocked, ticks: $0.ticks.map(\.at))
            }
            if let row = project.unplanned {
                bars.append(.init(epicID: nil, ref: nil, name: String(localized: "Unplanned"), start: row.span.start, end: row.span.end,
                                  endSource: row.span.endSource, percent: row.percent.map(Double.init), blocked: row.blocked,
                                  ticks: row.ticks.map(\.at)))
            }
            return Group(id: project.id, key: project.key, name: project.name, bars: bars)
        }
        if !payload.unassignedEpics.isEmpty {
            groups.append(.init(id: "unassigned", key: nil, name: String(localized: "No home project"), bars: payload.unassignedEpics.map {
                Bar(epicID: $0.id, ref: $0.ref, name: $0.name, start: $0.span.start, end: $0.span.end, endSource: $0.span.endSource,
                    percent: $0.percent.map(Double.init), blocked: $0.blocked, ticks: $0.ticks.map(\.at))
            }))
        }
        self.groups = groups
    }
}

package struct EpicSummary: Sendable {
    package let name: String
    package let ref: String
    package let description: String
    package let state: String
    package let percent: Double?
    package let completed: Int
    package let total: Int

    package init(name: String, ref: String, description: String, state: String, percent: Double?, completed: Int, total: Int) {
        self.name = name
        self.ref = ref
        self.description = description
        self.state = state
        self.percent = percent
        self.completed = completed
        self.total = total
    }
}

package struct EpicTask: Identifiable, Sendable {
    package let id: String
    package let ref: String
    package let title: String
    package let status: String

    package init(id: String, ref: String, title: String, status: String) {
        self.id = id
        self.ref = ref
        self.title = title
        self.status = status
    }
}

package struct EpicWorkLog: Identifiable, Sendable {
    package enum Action: Equatable, Sendable {
        case url(String)
        case terminal([String])
        case copy(String, label: String)
    }

    package let id: String
    package let title: String
    package let host: String
    package let agentKind: String
    package let state: String
    package let timestamp: Date
    package let action: Action?

    package init(id: String, title: String, host: String, agentKind: String, state: String, timestamp: Date, action: Action?) {
        self.id = id
        self.title = title
        self.host = host
        self.agentKind = agentKind
        self.state = state
        self.timestamp = timestamp
        self.action = action
    }

    init(_ log: Components.Schemas.WorkLogsResponse.DataPayload.ItemsPayloadPayload) {
        let action: Action? = switch log.open {
        case .case1(let open): .url(open.url)
        case .case2(let open): .terminal(open.argv)
        case .case3(let open): .copy(open.text, label: open.label)
        case .case4: nil
        }
        self.init(id: log.id, title: log.title ?? String(localized: "Untitled WorkLog"), host: log.host, agentKind: log.agentKind, state: log.state,
                  timestamp: log.lastActivityAt, action: action)
    }
}

package struct PortfolioPage<Item: Sendable>: Sendable {
    package let items: [Item]
    package let nextCursor: String?

    package init(items: [Item], nextCursor: String?) {
        self.items = items
        self.nextCursor = nextCursor
    }
}

package protocol PortfolioReadTransport: ScopedTransport {
    func readPortfolio(_ days: PortfolioDays) async throws -> PortfolioData
    func epicSummary(id: String) async throws -> EpicSummary
    func epicTasks(epicID: String, cursor: String?) async throws -> PortfolioPage<EpicTask>
    func epicWorkLogs(epicID: String, cursor: String?) async throws -> PortfolioPage<EpicWorkLog>
}
