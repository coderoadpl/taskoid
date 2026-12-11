import Foundation
import TaskoidAPI
import TaskoidStore

package protocol WorkspaceReadTransport: SyncTransport {
    func workLog(id: String) async throws -> EpicWorkLog
    func taskWorkLogs(taskID: String, cursor: String?) async throws -> PortfolioPage<EpicWorkLog>
}

package struct WorkspaceOverview: Sendable {
    package struct Row: Identifiable, Sendable {
        package let id: String
        package let title: String
        package let detail: String
    }

    package let projects: [Row]
    package let epics: [Row]
    package let needsDecision: [Row]
    package let blocked: [Row]
    package let activeWorkLogs: [Row]
    package let unroutedWorkLogs: [Row]

    init(_ data: SyncOverview) {
        projects = data.projects.map { .init(id: $0.id, title: $0.name, detail: "\($0.openCount) open · \($0.startedCount) started") }
        epics = data.epics.map {
            .init(id: $0.id, title: $0.name, detail: "\($0.ref) · \($0.progress.completed) of \($0.progress.total) done")
        }
        needsDecision = data.needsDecision.map { .init(id: $0.id, title: $0.title, detail: $0.ref) }
        blocked = data.blocked.map { .init(id: $0.id, title: $0.title, detail: $0.ref) }
        activeWorkLogs = data.activeWorkLogs.map { .init(id: $0.id, title: $0.agentKind, detail: $0.host) }
        unroutedWorkLogs = data.unroutedWorkLogs.map { .init(id: $0.id, title: $0.title ?? "Untitled WorkLog", detail: $0.agentKind) }
    }
}

package struct WorkspaceReads: Sendable {
    private let store: GRDBTaskoidStore
    private let transport: any WorkspaceReadTransport
    private let access: AccessGuard

    package init(store: GRDBTaskoidStore, transport: any WorkspaceReadTransport, activeStore: ActiveStoreKey?, effects: SyncEffects) {
        self.store = store
        self.transport = transport
        access = AccessGuard(store: store, transport: transport, effects: effects, activeStore: activeStore)
    }

    package func cachedOverview() async throws -> WorkspaceOverview? {
        try await retrySuperseded {
            let initial = try await store.meta()
            guard initial[.accessRevoked] == nil else { throw SyncError.accessLost }
            let cache = try await store.readModel(kind: "overview", key: "")
            try await validate(initial[.accessEpoch])
            return try cache.map { try WorkspaceOverview(WireJSON.decode(SyncOverview.self, from: $0.json)) }
        }
    }

    package func overview() async throws -> WorkspaceOverview {
        try await scoped { epoch in
            let overview = try await transport.overview()
            let cache = try ReadModelRecord(kind: "overview", key: "", json: WireJSON.encode(overview), fetchedAt: .now)
            try Task.checkCancellation()
            try await store.write { transaction in
                guard try transaction.meta(.accessEpoch) == epoch else { throw SyncError.superseded }
                guard try transaction.meta(.accessRevoked) == nil else { throw SyncError.accessLost }
                try transaction.putReadModel(cache)
            }
            return WorkspaceOverview(overview)
        }
    }

    package func workLog(id: String) async throws -> EpicWorkLog {
        try await scoped(detail: true) { _ in try await transport.workLog(id: id) }
    }

    package func taskWorkLogs(taskID: String, cursor: String? = nil) async throws -> PortfolioPage<EpicWorkLog> {
        try await scoped(detail: true) { _ in try await transport.taskWorkLogs(taskID: taskID, cursor: cursor) }
    }

    package func latestTaskWorkLogAction(taskID: String) async throws -> EpicWorkLog.Action? {
        try await scoped(detail: true) { _ in
            var latest: EpicWorkLog?
            var cursor: String?
            var seen: Set<String> = []
            repeat {
                try Task.checkCancellation()
                let page = try await transport.taskWorkLogs(taskID: taskID, cursor: cursor)
                for log in page.items where log.action != nil {
                    if latest.map({ ($0.timestamp, $0.id) < (log.timestamp, log.id) }) ?? true { latest = log }
                }
                cursor = page.nextCursor
                if let cursor, !seen.insert(cursor).inserted { throw SyncError.invalidResponse }
            } while cursor != nil
            return latest?.action
        }
    }

    private func scoped<T>(detail: Bool = false, operation: (String?) async throws -> T) async throws -> T {
        try await retrySuperseded {
            let initial = try await store.meta()
            guard initial[.accessRevoked] == nil else { throw SyncError.accessLost }
            let epoch = initial[.accessEpoch]
            var phase = AccessGuard.Phase.verification
            do {
                _ = try await access.verify()
                phase = detail ? .replay : .read
                let result = try await operation(epoch)
                try await validate(epoch)
                return result
            } catch let error as SyncError {
                if await access.confirmsLoss(error, phase: phase) {
                    try Task.checkCancellation()
                    guard try await access.purge(expectedEpoch: epoch) else { throw SyncError.superseded }
                    throw SyncError.accessLost
                }
                throw error
            }
        }
    }

    private func retrySuperseded<T>(_ operation: () async throws -> T) async throws -> T {
        do { return try await operation() }
        catch SyncError.superseded {
            try Task.checkCancellation()
            return try await operation()
        }
    }

    private func validate(_ epoch: String?) async throws {
        try Task.checkCancellation()
        let final = try await store.meta()
        guard final[.accessRevoked] == nil else { throw SyncError.accessLost }
        guard final[.accessEpoch] == epoch else { throw SyncError.superseded }
    }
}
