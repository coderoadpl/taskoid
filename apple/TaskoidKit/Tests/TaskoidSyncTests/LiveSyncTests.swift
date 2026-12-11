import Foundation
import TaskoidAPI
import TaskoidStore
import Testing
import TaskoidSync

@Suite(.enabled(if: ProcessInfo.processInfo.environment["TASKOID_LIVE_URL"] != nil))
struct LiveSyncTests {
    private static func connect() async throws -> (TaskoidClient, HTTPSyncTransport, Components.Schemas.CurrentMeResponse.DataPayload) {
        let env = ProcessInfo.processInfo.environment
        guard let value = env["TASKOID_LIVE_URL"] else { throw SyncError.invalidOrigin }
        let origin = try HTTPSyncTransport.origin(value)
        let slug = env["TASKOID_LIVE_WORKSPACE"] ?? "acme"
        let sessionID = UUID()
        let host = "taskoid-live-test"
        let credential: SyncCredential?
        if let authorization = env["TASKOID_LIVE_AUTHORIZATION"] {
            credential = .authorization(authorization)
        } else if let host = URLComponents(url: origin, resolvingAgainstBaseURL: false)?.percentEncodedHost,
                  ["localhost", "127.0.0.1", "[::1]"].contains(host) {
            credential = try await Self.demoCredential(origin)
        } else {
            credential = nil
        }
        let client = TaskoidClient(serverURL: origin, workspaceSlug: slug, sessionID: sessionID, host: host,
                                   session: HTTPSyncTransport.session(credential: credential))
        let me = try await client.currentMe().data
        let identity = StoreIdentity(origin: origin.absoluteString, principalId: me.user.id, workspaceId: me.workspace.id)
        let base = try HTTPSyncTransport(scope: identity, workspaceSlug: slug, sessionID: sessionID, host: host, credential: credential)
        return (client, base, me)
    }

    @Test func offlineCreateAndPostCommitTimeoutUseServerReceipts() async throws {
        let (_, base, me) = try await Self.connect()
        let transport = ReceiptObserver(base)
        let fixture = try SyncFixture(identity: base.scope)
        defer { fixture.clean() }
        let engine = try SyncEngine(store: fixture.store, transport: transport)
        let title = "Sync live once \(UUID().uuidString)"
        let uncertainTitle = "Sync live retry \(UUID().uuidString)"

        let first = try await engine.enqueue(.createTask(.init(title: title, projectId: me.inboxProjectId)))
        #expect(await transport.attempts.isEmpty)
        let firstSync = try await engine.sync()
        #expect(firstSync.receipts[first.clientMutationId]?.idempotentReplayed == false)
        #expect(await transport.attempts.map(\.key) == [first.clientMutationId])

        let uncertain = try await engine.enqueue(.createTask(.init(title: uncertainTitle, projectId: me.inboxProjectId)))
        await transport.dropNextReply()
        await #expect(throws: SyncError.network) { try await engine.sync() }
        let retried = try await engine.sync()
        #expect(retried.receipts[uncertain.clientMutationId]?.idempotentReplayed == true)
        #expect(await transport.attempts.map(\.key) == [first.clientMutationId, uncertain.clientMutationId, uncertain.clientMutationId])
        #expect(await transport.attempts.map(\.replayed) == [false, false, true])
        let titles = try await base.snapshot().snapshot.tasks.map(\.title)
        #expect(titles.filter { $0 == title }.count == 1)
        #expect(titles.filter { $0 == uncertainTitle }.count == 1)

        let workspace = try WorkspaceRepository(store: fixture.store, transport: base, timezone: me.workspace.timezone)
        let local = try await workspace.local()
        let task = try #require(local.confirmedTasks.first { $0.title == title })
        let serverTitle = "Server edited \(title)"
        _ = try await base.send(.updateTask(id: task.id, ifMatch: task.etag, body: .init(title: serverTitle)),
                                idempotencyKey: UUID().uuidString.lowercased())
        let draft = WorkspaceTaskEdit(title: "Local edited \(title)", due: .change(.date("2027-01-02")))
        try await workspace.edit(task, change: draft)
        try await workspace.synchronize(poll: false)
        let conflicted = try await workspace.local()
        let conflict = try #require(conflicted.pending.first { $0.isConflict && $0.taskID == task.id })
        let current = try #require(conflicted.confirmedTasks.first { $0.id == task.id })
        #expect(current.title == serverTitle)
        #expect(current.etag != task.etag)
        #expect(conflict.proposedEdit?.title == draft.title)

        try await workspace.edit(current, change: draft, replacing: conflict)
        try await workspace.synchronize(poll: false)
        let resolved = try await workspace.local()
        let edited = try #require(resolved.confirmedTasks.first { $0.id == task.id })
        #expect(edited.title == draft.title)
        #expect(edited.due == .date("2027-01-02"))
        #expect(resolved.pending.isEmpty)
    }

    @Test func offlineCompleteAndReopenEachAdvanceServerVersionOnce() async throws {
        let (client, base, me) = try await Self.connect()
        let transport = ReceiptObserver(base)
        let fixture = try SyncFixture(identity: base.scope)
        defer { fixture.clean() }
        let workspace = try WorkspaceRepository(store: fixture.store, transport: transport, timezone: me.workspace.timezone)
        let title = "Sync live complete and reopen \(UUID().uuidString)"
        let created = try await client.tasksCreate(.init(title: title, projectId: me.inboxProjectId),
                                                   write: .init(clientMutationId: UUID().uuidString.lowercased()))
        let id = try #require(created.data.value1?.task.id)
        var server = try await client.taskGet(id: id)
        let openCategories = ["backlog", "unstarted", "started"]
        try #require(openCategories.contains(server.data.task.statusCategory))
        try await workspace.synchronize(poll: false)

        var expectedKeys: [String] = []
        for kind in [OutboxKind.completeTask, .reopenTask] {
            let before = try await workspace.local()
            let task = try #require(before.confirmedTasks.first { $0.id == id })
            let etag = try #require(server.metadata.etag)
            #expect(task.etag == etag)

            await transport.setOffline(true)
            try await workspace.toggle(task)
            await #expect(throws: SyncError.network) { try await workspace.engine.sync() }
            let offline = try await workspace.local()
            let pending = try #require(offline.pending.first)
            #expect(offline.pending.count == 1 && pending.kind == kind && pending.state == .queued)
            #expect(pending.taskID == id && pending.rejectedETag == etag)
            #expect(offline.tasks.first { $0.id == id }?.isClosed == (kind == .completeTask))
            #expect(await transport.attempts.map(\.key) == expectedKeys)
            let unchanged = try await client.taskGet(id: id)
            #expect(unchanged.metadata.etag == etag)
            #expect(unchanged.data.task.version == server.data.task.version)
            #expect(unchanged.data.task.statusCategory == server.data.task.statusCategory)

            await transport.setOffline(false)
            let report = try await workspace.engine.sync()
            let updated = try await client.taskGet(id: id)
            let nextETag = try #require(updated.metadata.etag)
            #expect(nextETag != etag)
            #expect(updated.data.task.version == server.data.task.version + 1)
            let category = updated.data.task.statusCategory
            #expect(kind == .completeTask ? category == "completed" : openCategories.contains(category))
            #expect(report.receipts[pending.id] == SyncReceipt(idempotentReplayed: false, etag: nextETag))
            expectedKeys.append(pending.id)
            #expect(await transport.attempts.map(\.key) == expectedKeys)
            #expect(try await workspace.local().pending.isEmpty)
            server = updated
        }
    }

    private static func demoCredential(_ origin: URL) async throws -> SyncCredential {
        var request = URLRequest(url: origin.appending(path: "api/auth/sign-in/email"))
        request.httpMethod = "POST"
        request.setValue(origin.absoluteString, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["email": "demo@taskoid.test", "password": "demo-taskoid-1234"])
        let (_, response) = try await HTTPSyncTransport.session().data(for: request)
        guard let response = response as? HTTPURLResponse, response.statusCode == 200,
              let token = response.value(forHTTPHeaderField: "set-auth-token"), !token.isEmpty else {
            throw SyncError.accessLost
        }
        return .authorization("Bearer \(token)")
    }
}

private actor ReceiptObserver: WorkspaceReadTransport {
    struct Attempt: Sendable {
        let key: String
        let replayed: Bool
    }

    private let base: HTTPSyncTransport
    nonisolated let scope: StoreIdentity
    nonisolated let receiptBinding: String
    private var dropNext = false
    private var offline = false
    private(set) var attempts: [Attempt] = []

    init(_ base: HTTPSyncTransport) {
        self.base = base
        scope = base.scope
        receiptBinding = base.receiptBinding
    }

    func dropNextReply() { dropNext = true }
    func setOffline(_ value: Bool) { offline = value }

    func verifyScope() async throws -> VerifiedScope {
        guard !offline else { throw SyncError.network }
        return try await base.verifyScope()
    }
    func hasChanges(since: String) async throws -> Bool { try await base.hasChanges(since: since) }
    func snapshot() async throws -> SyncSnapshot { try await base.snapshot() }
    func overview() async throws -> SyncOverview { try await base.overview() }
    func portfolio(_ query: PortfolioQuery) async throws -> SyncPortfolio { try await base.portfolio(query) }
    func previewQuick(_ request: QuickRequest) async throws -> QuickPreview { try await base.previewQuick(request) }
    func workLog(id: String) async throws -> EpicWorkLog { try await base.workLog(id: id) }
    func taskWorkLogs(taskID: String, cursor: String?) async throws -> PortfolioPage<EpicWorkLog> {
        try await base.taskWorkLogs(taskID: taskID, cursor: cursor)
    }

    func send(_ command: SyncCommand, idempotencyKey: String) async throws -> SyncReceipt {
        let receipt = try await base.send(command, idempotencyKey: idempotencyKey)
        attempts.append(.init(key: idempotencyKey, replayed: receipt.idempotentReplayed))
        if dropNext {
            dropNext = false
            throw SyncError.network
        }
        return receipt
    }
}
