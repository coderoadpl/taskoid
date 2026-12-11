import Foundation
import TaskoidAPI
import TaskoidStore
import Testing
import TaskoidSync

@Suite(.enabled(if: ProcessInfo.processInfo.environment["TASKOID_LIVE_URL"] != nil))
struct LiveSyncTests {
    @Test func offlineCreateAndPostCommitTimeoutUseServerReceipts() async throws {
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
        let transport = ReceiptObserver(base)
        let fixture = try SyncFixture(identity: identity)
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

private actor ReceiptObserver: SyncTransport {
    struct Attempt: Sendable {
        let key: String
        let replayed: Bool
    }

    private let base: HTTPSyncTransport
    nonisolated let scope: StoreIdentity
    nonisolated let receiptBinding: String
    private var dropNext = false
    private(set) var attempts: [Attempt] = []

    init(_ base: HTTPSyncTransport) {
        self.base = base
        scope = base.scope
        receiptBinding = base.receiptBinding
    }

    func dropNextReply() { dropNext = true }
    func verifyScope() async throws -> VerifiedScope { try await base.verifyScope() }
    func hasChanges(since: String) async throws -> Bool { try await base.hasChanges(since: since) }
    func snapshot() async throws -> SyncSnapshot { try await base.snapshot() }
    func overview() async throws -> SyncOverview { try await base.overview() }
    func portfolio(_ query: PortfolioQuery) async throws -> SyncPortfolio { try await base.portfolio(query) }
    func previewQuick(_ request: QuickRequest) async throws -> QuickPreview { try await base.previewQuick(request) }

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
