import Foundation
import Synchronization
import TaskoidStore
import TaskoidSync
import Testing

@Suite(.serialized) struct UntrustedDenialTests {
    private static let proxyBodies = [
        "<html><body>Sign in to the network</body></html>",
        #"{"error":"forbidden","message":"Access denied by the gateway"}"#,
        "",
    ]

    @Test(arguments: [401, 403], proxyBodies)
    func aDenialThatIsNotFromTaskoidKeepsTheCacheAndUnsentEdits(status: Int, body: String) async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let edit = try await fixture.engine.enqueue(SyncFixture.create())

        await #expect(throws: SyncError.httpDenial(status: status)) {
            try await Self.sync(fixture.store, answering: status, body: body)
        }

        #expect(try await fixture.store.meta()[.accessRevoked] == nil)
        #expect(try await fixture.store.tasks().map(\.title) == ["Seed task"])
        #expect(try await fixture.store.outbox.entries() == [edit])
    }

    @Test(arguments: [(401, "unauthorized"), (401, "auth_required"), (403, "forbidden"), (403, "insufficient_scope"),
                      (404, "workspace_not_found")])
    func aTaskoidAccessErrorStillPurges(status: Int, code: String) async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        try await fixture.engine.enqueue(SyncFixture.create())

        await #expect(throws: SyncError.accessLost) {
            try await Self.sync(fixture.store, answering: status, body: Self.problem(status: status, code: code))
        }

        #expect(try await fixture.store.meta()[.accessRevoked] == "true")
        #expect(try await fixture.store.tasks().isEmpty)
        #expect(try await fixture.store.outbox.entries().map(\.blockReason) == ["access_lost"])
    }

    @Test(arguments: [401, 403])
    func aReadDenialThatIsNotFromTaskoidKeepsTheCache(status: Int) async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        await fixture.transport.onSnapshot { throw SyncError.httpDenial(status: status) }

        await #expect(throws: SyncError.httpDenial(status: status)) { try await fixture.engine.sync() }

        let meta = try await fixture.store.meta()
        #expect(meta[.accessRevoked] == nil && meta[.cursorSeq] == "7")
        #expect(try await fixture.store.tasks().map(\.title) == ["Seed task"])
    }

    @Test(arguments: ["recent_auth_required", "proposal_required"])
    func aTaskoidPolicyRefusalBlocksTheEditInsteadOfRetryingIt(code: String) async throws {
        let refusal = try await Self.refusal(code: code)
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setWriteError(refusal)

        try await fixture.engine.sync()
        fixture.clock.advance(1_800)
        try await fixture.engine.sync()

        #expect(await fixture.transport.sent.count == 1)
        #expect(try await fixture.store.outbox.entries().map(\.blockReason) == ["rejected:\(code)"])
        #expect(try await fixture.store.meta()[.accessRevoked] == nil)
    }

    private static func refusal(code: String) async throws -> SyncError {
        DenyingProtocol.answer(403, problem(status: 403, code: code))
        let session = DenyingProtocol.session()
        defer { session.invalidateAndCancel() }
        let transport = try HTTPSyncTransport(scope: SyncFixture.identity, workspaceSlug: "acme", sessionID: UUID(), host: "test",
                                              session: session)
        return try #require(await #expect(throws: SyncError.self) {
            try await transport.send(SyncFixture.create(), idempotencyKey: UUID().uuidString)
        })
    }

    private static func sync(_ store: GRDBTaskoidStore, answering status: Int, body: String) async throws {
        DenyingProtocol.answer(status, body)
        let session = DenyingProtocol.session()
        defer { session.invalidateAndCancel() }
        let transport = try HTTPSyncTransport(scope: store.identity, workspaceSlug: "acme", sessionID: UUID(), host: "test",
                                              session: session)
        try await SyncEngine(store: store, transport: transport).sync()
    }

    private static func problem(status: Int, code: String) -> String {
        """
        {"ok":false,"code":"\(code)","type":"https://example.invalid/errors#\(code)","title":"\(code)","status":\(status),
        "detail":"Denied","instance":"/api/v1/me","requestId":"test","retryable":false}
        """
    }
}

private final class DenyingProtocol: URLProtocol, @unchecked Sendable {
    private static let reply = Mutex<(status: Int, body: String)>((500, ""))

    static func answer(_ status: Int, _ body: String) { reply.withLock { $0 = (status, body) } }

    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [DenyingProtocol.self]
        return URLSession(configuration: configuration)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let (status, body) = Self.reply.withLock { $0 }
        let type = body.hasPrefix("<") ? "text/html" : body.contains(#""ok""#) ? "application/problem+json" : "application/json"
        guard let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": type]) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
