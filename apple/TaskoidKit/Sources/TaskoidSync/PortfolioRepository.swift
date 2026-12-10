import Foundation
import TaskoidStore

package enum PortfolioCacheSlot: String, CaseIterable, Sendable {
    case week, month, quarter
}

package struct PortfolioWindowRead: Sendable {
    package let data: PortfolioData?
    package let offline: Bool
}

package struct EpicInspection: Sendable {
    package let summary: EpicSummary
    package let tasks: PortfolioPage<EpicTask>
    package let workLogs: PortfolioPage<EpicWorkLog>

    package init(summary: EpicSummary, tasks: PortfolioPage<EpicTask>, workLogs: PortfolioPage<EpicWorkLog>) {
        self.summary = summary
        self.tasks = tasks
        self.workLogs = workLogs
    }
}

package struct PortfolioRepository: Sendable {
    private struct CachedWindow: Codable {
        let days: PortfolioDays
        let data: PortfolioData
    }

    private static let cacheKind = "portfolio-window-v1"
    private let store: any TaskoidStore
    private let transport: any PortfolioReadTransport
    private let access: AccessGuard

    package init(store: any TaskoidStore, transport: any PortfolioReadTransport, activeStore: ActiveStoreKey? = nil) throws {
        guard store.identity == transport.scope else { throw SyncError.scopeMismatch }
        self.store = store
        self.transport = transport
        access = AccessGuard(store: store, transport: transport, effects: .init(), activeStore: activeStore)
    }

    package static func live(connection: WorkspaceConnection, sessionID: UUID, host: String, appGroup: String) throws -> Self {
        let transport = try HTTPSyncTransport(scope: connection.identity, workspaceSlug: connection.slug, sessionID: sessionID, host: host)
        let store = try GRDBTaskoidStore.open(location: StoreLocation.resolve(appGroup: appGroup), identity: transport.scope)
        return try Self(store: store, transport: transport, activeStore: ActiveStoreKey(suiteName: appGroup))
    }

    package func load(visible: PortfolioDays, expanded: PortfolioDays, slot: PortfolioCacheSlot) async throws -> PortfolioWindowRead {
        do {
            let data = try await scopedRead { epoch in
                let data = try await transport.readPortfolio(expanded)
                let window = CachedWindow(days: expanded, data: data)
                let record = try ReadModelRecord(kind: Self.cacheKind, key: slot.rawValue, json: WireJSON.encode(window), fetchedAt: .now)
                try Task.checkCancellation()
                try await store.write { transaction in
                    guard try transaction.meta(.accessEpoch) == epoch else { throw SyncError.superseded }
                    try transaction.putReadModel(record)
                    try transaction.setMeta(.accessRevoked, nil)
                }
                return data
            }
            return .init(data: data, offline: false)
        } catch SyncError.network {
            return try await offlineWindow(visible)
        } catch SyncError.problem(.unavailable), SyncError.problem(.tailnetIdentityUnavailable) {
            return try await offlineWindow(visible)
        }
    }

    package func inspect(epicID: String) async throws -> EpicInspection {
        try await scopedRead(detail: true) { _ in
            async let summary = transport.epicSummary(id: epicID)
            async let tasks = transport.epicTasks(epicID: epicID, cursor: nil)
            async let logs = transport.epicWorkLogs(epicID: epicID, cursor: nil)
            return try await EpicInspection(summary: summary, tasks: tasks, workLogs: logs)
        }
    }

    package func moreTasks(epicID: String, cursor: String) async throws -> PortfolioPage<EpicTask> {
        try await scopedRead(detail: true) { _ in try await transport.epicTasks(epicID: epicID, cursor: cursor) }
    }

    package func moreWorkLogs(epicID: String, cursor: String) async throws -> PortfolioPage<EpicWorkLog> {
        try await scopedRead(detail: true) { _ in try await transport.epicWorkLogs(epicID: epicID, cursor: cursor) }
    }

    private func scopedRead<T>(detail: Bool = false, operation: (String?) async throws -> T) async throws -> T {
        let epoch = try await store.meta()[.accessEpoch]
        var phase = AccessGuard.Phase.verification
        do {
            _ = try await access.verify()
            phase = detail ? .replay : .read
            let result = try await operation(epoch)
            try Task.checkCancellation()
            let meta = try await store.meta()
            guard meta[.accessEpoch] == epoch else { throw SyncError.superseded }
            guard meta[.accessRevoked] == nil else { throw SyncError.accessLost }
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

    private func offlineWindow(_ visible: PortfolioDays) async throws -> PortfolioWindowRead {
        let initial = try await store.meta()
        guard initial[.accessRevoked] == nil else { throw SyncError.accessLost }
        var newest: (date: Int64, data: PortfolioData)?
        for slot in PortfolioCacheSlot.allCases {
            guard let record = try await store.readModel(kind: Self.cacheKind, key: slot.rawValue),
                  let cached = try? WireJSON.decode(CachedWindow.self, from: record.json), cached.days.contains(visible)
            else { continue }
            if newest.map({ $0.date < record.fetchedAt }) ?? true { newest = (record.fetchedAt, cached.data) }
        }
        try Task.checkCancellation()
        let final = try await store.meta()
        guard final[.accessRevoked] == nil else { throw SyncError.accessLost }
        guard final[.accessEpoch] == initial[.accessEpoch] else { throw SyncError.superseded }
        return .init(data: newest?.data, offline: true)
    }
}
