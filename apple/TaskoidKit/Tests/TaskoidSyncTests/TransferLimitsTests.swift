import Foundation
import Network
import Testing
@testable import TaskoidSync

@Suite struct TransferLimitsTests {
    @Test func snapshotKeepsTheIdleLimitAndOutlastsOtherRequests() {
        #expect(TransferLimits.request == .init(idle: 30, total: 30))
        #expect(TransferLimits.snapshot.idle == TransferLimits.request.idle)
        #expect(TransferLimits.snapshot.total > TransferLimits.request.total)
        let snapshot = HTTPSyncTransport.session(limits: .snapshot)
        let request = HTTPSyncTransport.session()
        defer {
            snapshot.invalidateAndCancel()
            request.invalidateAndCancel()
        }
        #expect(snapshot.configuration.timeoutIntervalForResource == TransferLimits.snapshot.total)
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

    private static func snapshotBody() throws -> Data {
        try Data(#"{"ok":true,"data":"#.utf8) + WireJSON.encode(SyncFixture.snapshot()) + Data("}".utf8)
    }

    private static func transport(_ server: SlowServer, request: TransferLimits, snapshot: TransferLimits) throws -> HTTPSyncTransport {
        let identity = SyncFixture.identity
        return try HTTPSyncTransport(
            scope: .init(origin: server.origin, principalId: identity.principalId, workspaceId: identity.workspaceId),
            workspaceSlug: "acme", sessionID: UUID(), host: "test", requestLimits: request, snapshotLimits: snapshot
        )
    }
}

private struct SlowServer {
    let origin: String
    private let listener: NWListener

    static func start(body: Data, chunks: Int, pause: Duration) async throws -> Self {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { connection in
            connection.start(queue: .global())
            Task { try? await respond(on: connection, body: body, chunks: chunks, pause: pause) }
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

    private static func respond(on connection: NWConnection, body: Data, chunks: Int, pause: Duration) async throws {
        defer { connection.cancel() }
        var request = Data()
        while request.range(of: Data("\r\n\r\n".utf8)) == nil { request += try await receive(on: connection) }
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
