#if DEBUG
import Foundation
import TaskoidStore

package actor WorkspaceUITestTransport: WorkspaceReadTransport, PortfolioReadTransport {
    package nonisolated let scope: StoreIdentity
    package nonisolated let receiptBinding = UUID().uuidString.lowercased()
    private var current: SyncSnapshot
    private let afterConflict: SyncSnapshot
    private let overviewData: SyncOverview
    private var offline = false

    package init(scope: StoreIdentity, snapshot: Data, afterConflict: Data, overview: Data) throws {
        self.scope = scope
        current = try WireJSON.decode(SyncSnapshot.self, from: snapshot)
        self.afterConflict = try WireJSON.decode(SyncSnapshot.self, from: afterConflict)
        overviewData = try WireJSON.decode(SyncOverview.self, from: overview)
    }

    package func goOffline() { offline = true }

    package func verifyScope() throws -> VerifiedScope {
        if offline { throw SyncError.network }
        return .init(identity: scope, workspaceSlug: "ui-tests", timezone: "UTC", inboxProjectId: "inbox", actorID: "actor")
    }

    package func hasChanges(since: String) -> Bool { current.seq != since }
    package func snapshot() -> SyncSnapshot { current }
    package func overview() -> SyncOverview { overviewData }
    package func portfolio(_ query: PortfolioQuery) -> SyncPortfolio {
        .init(today: "2026-01-02", timezone: "UTC", projects: [], unassignedEpics: [])
    }
    package func previewQuick(_ request: QuickRequest) -> QuickPreview {
        .init(blockers: [.init(.unknownName, request.text)])
    }

    package func send(_ command: SyncCommand, idempotencyKey: String) throws -> SyncReceipt {
        if offline { throw SyncError.network }
        if case .updateTask = command {
            current = afterConflict
            throw SyncError.problem(.preconditionFailed)
        }
        throw SyncError.network
    }

    package func readPortfolio(_ days: PortfolioDays) -> PortfolioData { .init(timezone: "UTC", groups: []) }
    package func workLog(id: String) throws -> EpicWorkLog {
        guard !offline else { throw SyncError.network }
        return .init(id: id, title: "Recorded a WorkLog", host: "stub", agentKind: "test", state: "completed",
                     timestamp: Date(timeIntervalSince1970: 1_767_312_000), action: .url("https://example.test/threads/fixture"))
    }

    package func epicSummary(id: String) throws -> EpicSummary {
        guard !offline else { throw SyncError.network }
        return .init(name: "Launch the app", ref: "E-1", description: "Everything needed for launch day", state: "active",
                     percent: 50, completed: 1, total: 2)
    }
    package func epicTasks(epicID: String, cursor: String?) -> PortfolioPage<EpicTask> { .init(items: [], nextCursor: nil) }
    package func epicWorkLogs(epicID: String, cursor: String?) -> PortfolioPage<EpicWorkLog> { .init(items: [], nextCursor: nil) }
    package func taskWorkLogs(taskID: String, cursor: String?) -> PortfolioPage<EpicWorkLog> {
        .init(items: [
            .init(id: "log", title: "Recorded a WorkLog", host: "stub", agentKind: "test", state: "completed",
                  timestamp: Date(timeIntervalSince1970: 1_767_312_000), action: .url("https://example.test/threads/fixture")),
            .init(id: "older-log", title: "Started verification", host: "stub", agentKind: "test", state: "active",
                  timestamp: Date(timeIntervalSince1970: 1_767_311_999), action: .terminal(["taskoid", "resume", "fixture"])),
        ], nextCursor: nil)
    }
}
#endif
