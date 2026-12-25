import Foundation
import Network
import Synchronization
import TaskoidAPI
import Testing
@testable import TaskoidSync

@Suite struct TransferLimitsTests {
    @Test func snapshotKeepsTheIdleLimitAndOutlastsOtherRequests() {
        #expect(TransferLimits.request == .init(idle: 30, total: 30))
        #expect(TransferLimits.snapshot == .init(idle: 30, total: 300))
        let snapshot = HTTPSyncTransport.session(limits: .snapshot)
        let request = HTTPSyncTransport.session()
        defer {
            snapshot.invalidateAndCancel()
            request.invalidateAndCancel()
        }
        #expect(snapshot.configuration.timeoutIntervalForResource == 300)
        #expect(request.configuration.timeoutIntervalForResource == 30)
    }

    @Test func slowSnapshotOutlastsTheTotalLimitOfOtherRequests() async throws {
        let server = try await SlowServer.start(body: Self.snapshotBody(), chunks: 8, pause: .milliseconds(250))
        defer { server.stop() }
        let transport = try Self.transport(server, request: .init(idle: 10, total: 1), snapshot: .init(idle: 10, total: 60))
        await #expect(throws: SyncError.network) { try await transport.overview() }
        #expect(try await transport.snapshot().seq == "7")
    }

    @Test func stalledSnapshotFailsAtTheIdleLimit() async throws {
        let server = try await SlowServer.start(body: Self.snapshotBody(), chunks: 2, pause: .seconds(30))
        defer { server.stop() }
        let transport = try Self.transport(server, request: .request, snapshot: .init(idle: 1, total: 60))
        let clock = ContinuousClock()
        let started = clock.now
        await #expect(throws: SyncError.network) { try await transport.snapshot() }
        #expect(clock.now - started < .seconds(20))
    }

    @Test func progressingSnapshotFailsAtItsOwnTotalLimit() async throws {
        let server = try await SlowServer.start(body: Self.snapshotBody(), chunks: 40, pause: .milliseconds(250))
        defer { server.stop() }
        let transport = try Self.transport(server, request: .request, snapshot: .init(idle: 5, total: 2))
        await #expect(throws: SyncError.network) { try await transport.snapshot() }
    }

    @Test func snapshotTotalLimitIncludesTheRejectedRequestAndTheRetry() async throws {
        let rejection = SlowServer.Rejection(token: "stale", delay: .seconds(2))
        let server = try await SlowServer.start(body: Self.snapshotBody(), chunks: 10, pause: .milliseconds(250), rejection: rejection)
        defer { server.stop() }
        let authorizer = RefreshingAuthorizer()
        let transport = try Self.transport(server, request: .request, snapshot: .init(idle: 10, total: 4), authorizer: authorizer)
        await #expect(throws: SyncError.network) { try await transport.snapshot() }
        #expect(await authorizer.refreshes == 1)
    }

    @Test func aResultThatArrivesAfterTheLimitIsDiscarded() async throws {
        let error = await #expect(throws: URLError.self) {
            try await HTTPSyncTransport.withDeadline(0.05) {
                try? await Task.sleep(for: .seconds(20))
                return "late"
            }
        }
        #expect(error?.code == .timedOut)
    }

    @Test func limitDuringATokenRotationReturnsOnlyAfterTheRotatedGrantIsSaved() async throws {
        let rotation = try await HeldRotation.start(body: Self.snapshotBody())
        defer { rotation.stop() }
        let transport = try Self.transport(rotation.api, request: .request, snapshot: .init(idle: 10, total: 2), authorizer: rotation)
        let returned = Signal()
        let caller = Task {
            defer { returned.fire() }
            await #expect(throws: SyncError.network) { try await transport.snapshot() }
            return rotation.store.stored
        }
        try await rotation.cancelled.wait()
        try await Task.sleep(for: .milliseconds(200))
        #expect(!returned.isFired)
        rotation.release.fire()
        #expect(await caller.value == OAuthFixture.grant(100))
        #expect(rotation.sentRefreshTokens == [OAuthFixture.token("tkrt", 1)])
    }

    @Test func cancellationDuringATokenRotationReturnsOnlyAfterTheRotatedGrantIsSaved() async throws {
        let rotation = try await HeldRotation.start(body: Self.snapshotBody())
        defer { rotation.stop() }
        let transport = try Self.transport(rotation.api, request: .request, snapshot: .init(idle: 10, total: 60), authorizer: rotation)
        let returned = Signal()
        let caller = Task {
            defer { returned.fire() }
            await #expect(throws: CancellationError.self) { try await transport.snapshot() }
            return rotation.store.stored
        }
        try await rotation.started.wait()
        caller.cancel()
        try await Task.sleep(for: .milliseconds(200))
        #expect(!returned.isFired)
        rotation.release.fire()
        #expect(await caller.value == OAuthFixture.grant(100))
        #expect(rotation.sentRefreshTokens == [OAuthFixture.token("tkrt", 1)])
    }

    @Test func signingInAsAnotherAccountAfterACancelledSnapshotKeepsTheNewGrant() async throws {
        let rotation = try await HeldRotation.start(body: Self.snapshotBody())
        defer { rotation.stop() }
        let transport = try Self.transport(rotation.api, request: .request, snapshot: .init(idle: 10, total: 60), authorizer: rotation)
        let sync = Task { try await transport.snapshot() }
        try await rotation.started.wait()
        let accountSwitch = Task {
            sync.cancel()
            _ = await sync.result
            await OAuthSession.signOut(origin: OAuthFixture.issuer, store: rotation.store, http: rotation.http)
            try rotation.store.save(OAuthFixture.grant(2))
        }
        try await Task.sleep(for: .milliseconds(200))
        rotation.release.fire()
        try await accountSwitch.value
        try await rotation.settle()

        #expect(rotation.store.stored == OAuthFixture.grant(2))
        #expect(rotation.revokedTokens == [OAuthFixture.token("tkrt", 100)])
        #expect(rotation.sentRefreshTokens == [OAuthFixture.token("tkrt", 1)])
    }

    @Test func reopeningTheIssuerAfterACancelledSnapshotNeverRepeatsARefreshToken() async throws {
        let rotation = try await HeldRotation.start(body: Self.snapshotBody())
        defer { rotation.stop() }
        let transport = try Self.transport(rotation.api, request: .request, snapshot: .init(idle: 10, total: 60), authorizer: rotation)
        let sync = Task { try await transport.snapshot() }
        try await rotation.started.wait()
        let reopening = Task {
            sync.cancel()
            _ = await sync.result
            let session = try #require(try OAuthSession.restore(origin: OAuthFixture.issuer, store: rotation.store, http: rotation.http,
                                                                now: { OAuthFixture.now }))
            _ = try await session.refreshAccessToken(rejected: session.accessToken())
        }
        try await Task.sleep(for: .milliseconds(200))
        rotation.release.fire()
        try await reopening.value
        try await rotation.settle()

        #expect(rotation.sentRefreshTokens == [OAuthFixture.token("tkrt", 1), OAuthFixture.token("tkrt", 100)])
        #expect(rotation.store.stored == OAuthFixture.grant(101))
    }

    private static func snapshotBody() throws -> Data {
        try Data(#"{"ok":true,"data":"#.utf8) + WireJSON.encode(SyncFixture.snapshot()) + Data("}".utf8)
    }

    private static func transport(_ server: SlowServer, request: TransferLimits, snapshot: TransferLimits,
                                  authorizer: (any TaskoidBearerAuthorizer)? = nil) throws -> HTTPSyncTransport {
        let identity = SyncFixture.identity
        return try HTTPSyncTransport(
            scope: .init(origin: server.origin, principalId: identity.principalId, workspaceId: identity.workspaceId),
            workspaceSlug: "acme", sessionID: UUID(), host: "test", requestLimits: request, snapshotLimits: snapshot,
            authorizer: authorizer
        )
    }
}

private actor RefreshingAuthorizer: TaskoidBearerAuthorizer {
    private(set) var refreshes = 0

    func accessToken() -> String { "stale" }

    func refreshAccessToken(rejected: String) -> String {
        refreshes += 1
        return "fresh"
    }
}

private final class Signal: Sendable {
    private let fired = Mutex(false)

    var isFired: Bool { fired.withLock { $0 } }

    func fire() { fired.withLock { $0 = true } }

    func wait() async throws {
        let deadline = ContinuousClock.now + .seconds(20)
        while !isFired {
            try #require(ContinuousClock.now < deadline, "The expected step did not happen within 20 seconds")
            try await Task.sleep(for: .milliseconds(5))
        }
    }
}

private struct HeldRotation: TaskoidBearerAuthorizer {
    let api: SlowServer
    let store = MemoryTokenStore(OAuthFixture.grant(1))
    let http: OAuthHTTP
    let started: Signal
    let cancelled = Signal()
    let release: Signal
    private let server: FakeOAuthServer
    private let session: OAuthSession

    static func start(body: Data) async throws -> Self {
        let rejection = SlowServer.Rejection(token: OAuthFixture.token("tkat", 1), delay: .zero)
        return Self(api: try await SlowServer.start(body: body, chunks: 1, pause: .zero, rejection: rejection))
    }

    private init(api: SlowServer) {
        let server = FakeOAuthServer { request, index in
            request.url == OAuthFixture.endpoints.revocation ? (200, "") : (200, OAuthFixture.tokenBody(100 + index))
        }
        let (started, release) = (Signal(), Signal())
        http = OAuthHTTP { request in
            let reply = try await server.http.send(request)
            if request.url == OAuthFixture.endpoints.token {
                started.fire()
                try await release.wait()
            }
            return reply
        }
        session = OAuthSession(grant: OAuthFixture.grant(1), store: store, http: http, now: { OAuthFixture.now })
        (self.api, self.server, self.started, self.release) = (api, server, started, release)
    }

    var sentRefreshTokens: [String?] { server.requests(to: OAuthFixture.endpoints.token).map { OAuthFixture.form($0)["refresh_token"] } }
    var revokedTokens: [String?] { server.requests(to: OAuthFixture.endpoints.revocation).map { OAuthFixture.form($0)["token"] } }

    func accessToken() async throws -> String { try await session.accessToken() }

    func refreshAccessToken(rejected: String) async throws -> String {
        try await withTaskCancellationHandler {
            try await session.refreshAccessToken(rejected: rejected)
        } onCancel: {
            cancelled.fire()
        }
    }

    func settle() async throws { _ = try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1)) }

    func stop() { api.stop() }
}

private struct SlowServer {
    struct Rejection {
        let token: String
        let delay: Duration
    }

    let origin: String
    private let listener: NWListener

    static func start(body: Data, chunks: Int, pause: Duration, rejection: Rejection? = nil) async throws -> Self {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { connection in
            connection.start(queue: .global())
            Task { try? await respond(on: connection, body: body, chunks: chunks, pause: pause, rejection: rejection) }
        }
        let states = AsyncStream<NWListener.State> { continuation in
            listener.stateUpdateHandler = { continuation.yield($0) }
        }
        listener.start(queue: .global())
        for await state in states {
            if case .ready = state { break }
            if case .failed(let error) = state { throw error }
        }
        return try Self(origin: "http://127.0.0.1:\(#require(listener.port).rawValue)", listener: listener)
    }

    func stop() { listener.cancel() }

    private static func respond(on connection: NWConnection, body: Data, chunks: Int, pause: Duration, rejection: Rejection?) async throws {
        defer { connection.cancel() }
        var request = Data()
        while request.range(of: Data("\r\n\r\n".utf8)) == nil { request += try await receive(on: connection) }
        if let rejection, request.range(of: Data("Bearer \(rejection.token)\r\n".utf8)) != nil {
            try await Task.sleep(for: rejection.delay)
            try await send(Data("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8), on: connection)
            return
        }
        let head = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        try await send(Data(head.utf8), on: connection)
        let size = (body.count + chunks - 1) / chunks
        for start in stride(from: 0, to: body.count, by: size) {
            try await send(body[start..<min(start + size, body.count)], on: connection)
            try await Task.sleep(for: pause)
        }
    }

    private static func receive(on connection: NWConnection) async throws -> Data {
        try await withCheckedThrowingContinuation { continuation in
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, _, error in
                if let data { continuation.resume(returning: data) } else { continuation.resume(throwing: error ?? NWError.posix(.ECONNRESET)) }
            }
        }
    }

    private static func send(_ data: Data, on connection: NWConnection) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            connection.send(content: data, completion: .contentProcessed { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            })
        }
    }
}
