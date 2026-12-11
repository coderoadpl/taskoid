import Foundation
import Synchronization
import TaskoidAPI
import TaskoidStore
@testable import TaskoidSync

struct SyncFixture {
    static let identity = StoreIdentity(origin: "https://taskoid.example.test", principalId: "owner", workspaceId: "workspace")
    static let now = Date(timeIntervalSince1970: 1_798_243_200)
    static let projectId = "inbox"

    let folder: URL
    let store: GRDBTaskoidStore
    let clock: ManualSyncClock
    let transport: FakeSyncTransport
    let engine: SyncEngine

    init(effects: SyncEffects = .init(), activeStore: ActiveStoreKey? = nil, identity: StoreIdentity = Self.identity) throws {
        folder = FileManager.default.temporaryDirectory.appending(component: "taskoid-sync-\(UUID().uuidString)")
        store = try GRDBTaskoidStore.open(at: folder.appending(component: "store.sqlite"), identity: identity,
                                          options: .init(observesSuspensionNotifications: false))
        clock = ManualSyncClock(Self.now)
        transport = FakeSyncTransport(scope: identity, snapshot: try Self.snapshot(workspaceId: identity.workspaceId))
        engine = try SyncEngine(store: store, transport: transport, clock: clock.clock, activeStore: activeStore, effects: effects)
    }

    func clean() {
        try? store.close()
        try? FileManager.default.removeItem(at: folder)
    }

    static func snapshot(workspaceId: String = identity.workspaceId, seq: String = "7") throws -> SyncSnapshot {
        try WireJSON.decode(SyncSnapshot.self, from: Data("""
            {
              "seq": "\(seq)", "snapshot": {
                "workspace": {"id":"\(workspaceId)","name":"Acme","slug":"acme","timezone":"UTC","weekStart":1,"locale":"en","createdAt":"2026-01-01T00:00:00Z"},
                "projects": [{
                  "id":"inbox","key":"INB","name":"Inbox","isInbox":true,"sensitivity":"normal","description":"",
                  "color":"gray","estimateScheme":"count","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","version":1
                }], "statuses": [], "sections": [], "labels": [], "epics": [], "comments": [], "taskRelations": [],
                "tasks": [{
                  "id":"task-1","title":"Seed task","description":"Seed description","workspaceId":"\(workspaceId)","tenantId":"acme",
                  "projectId":"inbox","statusId":"todo","statusCategory":"unstarted","rank":"V0V","ref":"INB-1","priority":2,
                  "labelIds":["label-1"],"externalRefs":[],"blocked":false,
                  "due":{"kind":"instant","at":"2026-01-02T03:04:05.321Z","tz":"Europe/Warsaw"},
                  "createdBy":"owner","createdByActorId":"actor-1","updatedByActorId":"actor-1",
                  "createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T01:00:00Z","version":1
                }]
              }
            }
            """.utf8))
    }

    static func create(title: String = "Offline task") -> SyncCommand { .createTask(.init(title: title, projectId: projectId)) }
}

final class ManualSyncClock: Sendable {
    private let time: Mutex<Date>

    init(_ initial: Date) { time = Mutex(initial) }

    var clock: SyncClock { SyncClock { self.time.withLock { $0 } } }

    func advance(_ seconds: TimeInterval) { time.withLock { $0.addTimeInterval(seconds) } }
}

actor FakeSyncTransport: WorkspaceReadTransport {
    func workLog(id: String) throws -> EpicWorkLog { throw SyncError.problem(.notFound) }
    func taskWorkLogs(taskID: String, cursor: String?) -> PortfolioPage<EpicWorkLog> { .init(items: [], nextCursor: nil) }

    struct Send: Sendable {
        let key: String
        let command: SyncCommand
        let receipt: SyncReceipt
    }

    nonisolated let scope: StoreIdentity
    nonisolated let receiptBinding: String
    private var currentSnapshot: SyncSnapshot
    private var receipts: [String: SyncReceipt] = [:]
    private(set) var sent: [Send] = []
    private(set) var previews: [QuickRequest] = []
    private(set) var operations: [String] = []
    private var verificationError: SyncError?
    private var cursorError: SyncError?
    private var writeError: SyncError?
    private var revokedOnWrite: SyncError?
    private var blockers = false
    private var timeoutAfterCommit = false
    private var changed = false
    private var beforeSnapshot: (@Sendable () async throws -> Void)?
    private var beforePreview: (@Sendable () async -> Void)?
    private var beforeSend: (@Sendable () async throws -> Void)?

    init(scope: StoreIdentity, snapshot: SyncSnapshot, receiptBinding: String = UUID().uuidString.lowercased()) {
        self.scope = scope
        self.receiptBinding = receiptBinding
        currentSnapshot = snapshot
    }

    func setVerificationError(_ error: SyncError?) { verificationError = error }
    func setCursorError(_ error: SyncError?) { cursorError = error }
    func setWriteError(_ error: SyncError?, revokingWith revocation: SyncError? = nil) {
        writeError = error
        revokedOnWrite = revocation
    }
    func setBlockers(_ value: Bool) { blockers = value }
    func setTimeoutAfterCommit() { timeoutAfterCommit = true }
    func setChanged(_ value: Bool) { changed = value }
    func setSnapshot(_ value: SyncSnapshot) { currentSnapshot = value }
    func onSnapshot(_ handler: @escaping @Sendable () async throws -> Void) { beforeSnapshot = handler }
    func onPreview(_ handler: (@Sendable () async -> Void)?) { beforePreview = handler }
    func onSend(_ handler: @escaping @Sendable () async throws -> Void) { beforeSend = handler }

    func verifyScope() throws -> VerifiedScope {
        operations.append("me")
        if let verificationError { throw verificationError }
        return .init(identity: scope, workspaceSlug: "acme", timezone: "UTC", inboxProjectId: SyncFixture.projectId)
    }

    func hasChanges(since: String) throws -> Bool {
        operations.append("changes:\(since)")
        if let cursorError { throw cursorError }
        return changed
    }

    func snapshot() async throws -> SyncSnapshot {
        operations.append("snapshot")
        try await beforeSnapshot?()
        return currentSnapshot
    }

    func overview() -> SyncOverview {
        operations.append("overview")
        return .init(projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [])
    }

    func portfolio(_ query: PortfolioQuery) -> SyncPortfolio {
        operations.append("portfolio")
        return .init(today: "2026-01-02", timezone: "UTC", projects: [], unassignedEpics: [])
    }

    func previewQuick(_ request: QuickRequest) async -> QuickPreview {
        operations.append("preview")
        previews.append(request)
        await beforePreview?()
        return QuickPreview(blockers: blockers ? [.init(.ambiguousName, "#Project")] : [])
    }

    func send(_ command: SyncCommand, idempotencyKey: String) async throws -> SyncReceipt {
        operations.append("send")
        try await beforeSend?()
        let receipt = SyncReceipt(idempotentReplayed: receipts[idempotencyKey] != nil)
        sent.append(.init(key: idempotencyKey, command: command, receipt: receipt))
        if let writeError {
            if let revokedOnWrite { verificationError = revokedOnWrite }
            throw writeError
        }
        receipts[idempotencyKey] = receipt
        if timeoutAfterCommit {
            timeoutAfterCommit = false
            throw SyncError.network
        }
        return receipt
    }
}

actor SuspensionPoint {
    private var paused: CheckedContinuation<Void, Never>?
    private var entered: CheckedContinuation<Void, Never>?

    func pause() async {
        await withCheckedContinuation { continuation in
            paused = continuation
            entered?.resume()
            entered = nil
        }
    }

    func waitUntilPaused() async {
        if paused != nil { return }
        await withCheckedContinuation { entered = $0 }
    }

    func resume() {
        paused?.resume()
        paused = nil
    }
}
