import Foundation
import TaskoidSync
import Testing

@Suite struct HTTPSyncTransportTests {
    @Test func receiptBindingIsRandomByDefaultAndCanBeRestoredExplicitly() throws {
        let identity = SyncFixture.identity
        let sessionID = UUID()
        let first = try HTTPSyncTransport(scope: identity, workspaceSlug: "acme", sessionID: sessionID, host: "test")
        let second = try HTTPSyncTransport(scope: identity, workspaceSlug: "acme", sessionID: sessionID, host: "test")
        let restored = try HTTPSyncTransport(scope: identity, workspaceSlug: "acme", sessionID: sessionID, host: "test",
                                             receiptBinding: first.receiptBinding)
        #expect(first.receiptBinding != second.receiptBinding)
        #expect(restored.receiptBinding == first.receiptBinding)
        #expect(first.receiptBinding == first.receiptBinding.lowercased())
    }

    @Test func unresolvedQuickAddDecodesFromAnHTTP400Problem() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [UnresolvedQuickAddProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let transport = try HTTPSyncTransport(scope: SyncFixture.identity, workspaceSlug: "acme", sessionID: UUID(),
                                              host: "test", session: session)
        let command = SyncCommand.quickCapture(.init(text: "Call #Unknown", referenceInstant: SyncFixture.now,
                                                      timezone: "UTC", locale: .en))
        await #expect(throws: SyncError.quickAddUnresolved) {
            try await transport.send(command, idempotencyKey: UUID().uuidString)
        }
    }

    @Test func sentCommentReceiptCarriesTheServerCommentID() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CreatedCommentProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let transport = try HTTPSyncTransport(scope: SyncFixture.identity, workspaceSlug: "acme", sessionID: UUID(),
                                              host: "test", session: session)
        let receipt = try await transport.send(.addComment(id: "task", body: .init(body: "Done")), idempotencyKey: UUID().uuidString)
        #expect(receipt == SyncReceipt(idempotentReplayed: true, etag: "\"1\"", commentID: CreatedCommentProtocol.commentID))
    }

    @Test(arguments: [true, false])
    func createdTaskReceiptCarriesTheServerTaskID(quickCapture: Bool) async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CreatedTaskProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let transport = try HTTPSyncTransport(scope: SyncFixture.identity, workspaceSlug: "acme", sessionID: UUID(),
                                              host: "test", session: session)
        let command: SyncCommand = quickCapture ?
            .quickCapture(.init(text: "Release notes", referenceInstant: .now, timezone: "UTC", locale: .en)) :
            .createTask(.init(title: "Release notes"))
        let receipt = try await transport.send(command, idempotencyKey: UUID().uuidString)
        #expect(receipt == SyncReceipt(idempotentReplayed: true, etag: "\"1\"", taskID: "<tsk#1>"))
    }

    @Test(arguments: [
        (SyncCommand.createProject(.init(key: "NAT", name: "Native apps")), SyncReceipt(idempotentReplayed: true, etag: "\"1\"", projectID: "<prj#1>")),
        (.createEpic(.init(name: "Launch")), SyncReceipt(idempotentReplayed: true, etag: "\"1\"", epicID: "<epc#1>")),
        (.transitionEpic(id: "epic", ifMatch: "\"4\"", .init(.start)), SyncReceipt(idempotentReplayed: true, etag: "\"5\"")),
        (.transitionEpic(id: "epic", ifMatch: "\"4\"", .init(.complete, openTasks: .detach)), SyncReceipt(idempotentReplayed: true, etag: "\"5\"")),
        (.deleteComment(id: "comment", ifMatch: "\"4\""), SyncReceipt(idempotentReplayed: true, etag: "\"5\"")),
    ])
    func catalogAndCommentWritesReachTheirOwnRoute(command: SyncCommand, expected: SyncReceipt) async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CatalogWriteProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let transport = try HTTPSyncTransport(scope: SyncFixture.identity, workspaceSlug: "acme", sessionID: UUID(),
                                              host: "test", session: session)
        #expect(try await transport.send(command, idempotencyKey: UUID().uuidString) == expected)
    }

    @Test func rejectsAnIdentityDerivedReceiptBinding() {
        let identity = SyncFixture.identity
        #expect(throws: SyncError.invalidReceiptBinding) {
            try HTTPSyncTransport(scope: identity, workspaceSlug: "acme", sessionID: UUID(), host: "test",
                                  receiptBinding: "\(identity.origin)|\(identity.principalId)")
        }
    }

    @Test(arguments: ["http://taskoid.example.test", "http://192.168.1.5", "http://127.0.0.2", "http://localhost.example.test"])
    func rejectsCleartextOutsideLoopback(origin: String) {
        #expect(throws: SyncError.httpsRequired) { try HTTPSyncTransport.origin(origin) }
    }

    @Test(arguments: ["http://localhost:46317", "http://127.0.0.1:46317", "http://[::1]:46317"])
    func allowsOnlyDebugLoopbackHTTP(origin: String) throws {
        #if DEBUG
        #expect(try HTTPSyncTransport.origin(origin).absoluteString == origin)
        #else
        #expect(throws: SyncError.httpsRequired) { try HTTPSyncTransport.origin(origin) }
        #endif
    }

    @Test(arguments: ["https://name:password@taskoid.example.test", "https://taskoid.example.test/api",
                     "https://taskoid.example.test/?a=b", "https://taskoid.example.test/#part", "file:///tmp/taskoid"])
    func rejectsValuesThatAreNotOrigins(origin: String) {
        #expect(throws: SyncError.invalidOrigin) { try HTTPSyncTransport.origin(origin) }
    }

    @Test func canonicalizesAnHTTPSOrigin() throws {
        #expect(try HTTPSyncTransport.origin("HTTPS://TASKOID.example.test:443/").absoluteString == "https://taskoid.example.test")
    }
}

private final class UnresolvedQuickAddProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            let url = try #require(request.url)
            try #require(url.path() == "/api/v1/tasks/quick" && request.httpMethod == "POST")
            try #require(request.value(forHTTPHeaderField: "Idempotency-Key") != nil)
            let response = try #require(HTTPURLResponse(url: url, statusCode: 400, httpVersion: nil,
                                                        headerFields: ["Content-Type": "application/problem+json"]))
            let body = Data("""
                {"ok":false,"code":"validation","type":"https://example.invalid/errors#validation","title":"validation",
                "status":400,"detail":"Quick add has unresolved tokens","instance":"/api/v1/tasks/quick",
                "requestId":"test","retryable":false,"details":{"reason":"quick_add_unresolved",
                "blockers":[{"code":"unknown_name","start":5,"end":13,"text":"#Unknown"}]}}
                """.utf8)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: body)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

private final class CreatedCommentProtocol: URLProtocol, @unchecked Sendable {
    static let commentID = "cmt_01kd0000000000000000000000"

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            let url = try #require(request.url)
            try #require(url.path() == "/api/v1/tasks/task/comments" && request.httpMethod == "POST")
            let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [
                "Content-Type": "application/json", "ETag": "\"1\"", "Idempotent-Replayed": "true",
            ]))
            let body = Data("""
                {"ok":true,"data":{"comment":{"id":"\(Self.commentID)","taskId":"tsk_01kd0000000000000000000000","kind":"note",
                "body":"Done","authorActorId":"act_01kd0000000000000000000000","createdAt":"2026-01-02T00:00:01Z",
                "editedAt":null,"deletedAt":null,"version":1}}}
                """.utf8)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: body)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

private final class CreatedTaskProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            let url = try #require(request.url)
            try #require(["/api/v1/tasks", "/api/v1/tasks/quick"].contains(url.path()) && request.httpMethod == "POST")
            let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [
                "Content-Type": "application/json", "ETag": "\"1\"", "Idempotent-Replayed": "true",
            ]))
            let fixture = try #require(Bundle.module.url(forResource: "quickCaptureCreate", withExtension: "json", subdirectory: "Fixtures"))
            var body = try Data(contentsOf: fixture)
            if url.lastPathComponent == "tasks" {
                let quick = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
                let data = try #require(quick["data"] as? [String: Any])
                body = try JSONSerialization.data(withJSONObject: ["ok": true, "data": ["task": try #require(data["task"])]])
            }
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: body)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

private final class CatalogWriteProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            let url = try #require(request.url)
            try #require(request.value(forHTTPHeaderField: "Idempotency-Key") != nil)
            let (data, etag) = try Self.response(to: "\(request.httpMethod ?? "") \(url.path())", ifMatch: request.value(forHTTPHeaderField: "If-Match"))
            let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [
                "Content-Type": "application/json", "ETag": etag, "Idempotent-Replayed": "true",
            ]))
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"ok":true,"data":\#(data)}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}

    private static func response(to request: String, ifMatch: String?) throws -> (data: String, etag: String) {
        switch (request, ifMatch) {
        case ("POST /api/v1/projects", nil): (project, "\"1\"")
        case ("POST /api/v1/epics", nil): (epic, "\"1\"")
        case ("POST /api/v1/epics/epic/start", "\"4\""), ("POST /api/v1/epics/epic/complete", "\"4\""): (epic, "\"5\"")
        case ("DELETE /api/v1/comments/comment", "\"4\""): (comment, "\"5\"")
        default: throw URLError(.unsupportedURL)
        }
    }

    private static let project = """
        {"id":"<prj#1>","key":"NAT","name":"Native apps","description":"","color":"gray","icon":null,"parentId":null,"isInbox":false,
        "estimateScheme":"count","sensitivity":"normal","archivedAt":null,"createdAt":"2026-01-02T00:00:00.000Z",
        "updatedAt":"2026-01-02T00:00:00.000Z","version":1}
        """
    private static let epic = """
        {"epic":{"id":"<epc#1>","workspaceId":"<wsp#1>","ref":"E-2","name":"Launch","description":"","state":"planned","color":"gray","rank":"a",
        "ownerActorId":null,"startOn":null,"targetOn":null,"startedAt":null,"completedAt":null,"cancelledAt":null,"createdByActorId":"<act#1>",
        "updatedByActorId":"<act#1>","createdAt":"2026-01-02T00:00:00.000Z","updatedAt":"2026-01-02T00:00:00.000Z","version":1,
        "progress":{"total":0,"notStarted":0,"started":0,"completed":0,"cancelled":0,"percent":null,"points":null}},"tasks":[]}
        """
    private static let comment = """
        {"comment":{"id":"<cmt#1>","taskId":"<tsk#1>","kind":"note","body":"Done","authorActorId":"<act#1>","createdAt":"2026-01-02T00:00:00.000Z",
        "editedAt":null,"deletedAt":"2026-01-02T00:00:00.000Z","version":5}}
        """
}
