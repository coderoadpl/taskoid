import Foundation
import Network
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

    @Test func snapshotStopsAtItsTotalLimitWhileATokenRefreshHangs() async throws {
        let server = try await SlowServer.start(body: Self.snapshotBody(), chunks: 1, pause: .zero, rejection: .init(token: "stale", delay: .zero))
        defer { server.stop() }
        let refresh = Task<Void, Never> { try? await Task.sleep(for: .seconds(60)) }
        defer { refresh.cancel() }
        let authorizer = RefreshingAuthorizer(waitingFor: refresh)
        let transport = try Self.transport(server, request: .request, snapshot: .init(idle: 10, total: 2), authorizer: authorizer)
        let clock = ContinuousClock()
        let started = clock.now
        await #expect(throws: SyncError.network) { try await transport.snapshot() }
        #expect(clock.now - started < .seconds(30))
        #expect(await authorizer.refreshes == 1)
        #expect(!refresh.isCancelled)
    }

    @Test func cancelledSnapshotStaysACancellation() async throws {
        let server = try await SlowServer.start(body: Self.snapshotBody(), chunks: 1, pause: .zero, rejection: .init(token: "stale", delay: .zero))
        defer { server.stop() }
        let refresh = Task<Void, Never> { try? await Task.sleep(for: .seconds(60)) }
        defer { refresh.cancel() }
        let authorizer = RefreshingAuthorizer(waitingFor: refresh)
        let transport = try Self.transport(server, request: .request, snapshot: .init(idle: 10, total: 60), authorizer: authorizer)
        let caller = Task { try await transport.snapshot() }
        while await authorizer.refreshes == 0 { try await Task.sleep(for: .milliseconds(5)) }
        caller.cancel()
        await #expect(throws: CancellationError.self) { try await caller.value }
        #expect(!refresh.isCancelled)
    }

    private static func snapshotBody() throws -> Data {
        try Data(#"{"ok":true,"data":"#.utf8) + WireJSON.encode(SyncFixture.snapshot()) + Data("}".utf8)
    }

    private static func transport(_ server: SlowServer, request: TransferLimits, snapshot: TransferLimits,
                                  authorizer: RefreshingAuthorizer? = nil) throws -> HTTPSyncTransport {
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
    private let refresh: Task<Void, Never>?

    init(waitingFor refresh: Task<Void, Never>? = nil) { self.refresh = refresh }

    func accessToken() -> String { "stale" }

    func refreshAccessToken(rejected: String) async -> String {
        refreshes += 1
        await refresh?.value
        return "fresh"
    }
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
