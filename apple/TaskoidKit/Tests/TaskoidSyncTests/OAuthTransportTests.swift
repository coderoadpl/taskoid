import Foundation
import Synchronization
import Testing
import TaskoidStore
@testable import TaskoidSync

@Suite(.serialized) struct OAuthTransportTests {
    private static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [BearerAPIProtocol.self]
        return URLSession(configuration: configuration)
    }

    @Test func tenConcurrentStaleRequestsTriggerExactlyOneRefresh() async throws {
        BearerAPIProtocol.reset(accepting: OAuthFixture.token("tkat", 100))
        let api = Self.session()
        defer { api.invalidateAndCancel() }
        let server = FakeOAuthServer(delay: .milliseconds(50)) { _, index in (200, OAuthFixture.tokenBody(100 + index)) }
        let store = MemoryTokenStore(OAuthFixture.grant(1))
        let oauth = OAuthSession(grant: OAuthFixture.grant(1, expiresIn: 3_600 * 24 * 365 * 10), store: store, http: server.http)
        let connections = try await withThrowingTaskGroup(of: WorkspaceConnection.self) { group in
            for _ in 0..<10 {
                group.addTask { try await WorkspaceConnection.discover(OAuthFixture.issuer, session: api, oauth: oauth) }
            }
            return try await group.reduce(into: [WorkspaceConnection]()) { $0.append($1) }
        }
        #expect(server.requests.count == 1)
        #expect(connections.count == 10 && connections.allSatisfy { $0.authorization == .oauth && $0.slug == "acme" })
        #expect(store.stored?.refreshToken == OAuthFixture.token("tkrt", 100))
        let seen = BearerAPIProtocol.authorizations.withLock { $0 }
        let stale = "Bearer \(OAuthFixture.token("tkat", 1))", fresh = "Bearer \(OAuthFixture.token("tkat", 100))"
        #expect(Set(seen) == [stale, fresh])
        #expect(seen.filter { $0 == fresh }.count == 10)
    }

    @Test func aRevokedGrantBecomesSignInRequiredWithoutAnAccessDenial() async throws {
        BearerAPIProtocol.reset(accepting: OAuthFixture.token("tkat", 100))
        let api = Self.session()
        defer { api.invalidateAndCancel() }
        let server = FakeOAuthServer { _, _ in (400, #"{"error":"invalid_grant"}"#) }
        let store = MemoryTokenStore(OAuthFixture.grant(1))
        let oauth = OAuthSession(grant: OAuthFixture.grant(1, expiresIn: 3_600 * 24 * 365 * 10), store: store, http: server.http)
        let identity = StoreIdentity(origin: "https://taskoid.example.test", principalId: "owner", workspaceId: "workspace")
        let transport = try HTTPSyncTransport(scope: identity, workspaceSlug: "acme", sessionID: UUID(), host: "oauth-test",
                                              session: api, authorizer: oauth)
        await #expect(throws: SyncError.signInRequired) { try await transport.verifyScope() }
        #expect(store.stored == nil)
        #expect(!AccessGuard.deniesAccess(.signInRequired))
        await #expect(throws: SyncError.signInRequired) { try await transport.verifyScope() }
        #expect(server.requests.count == 1)
        #expect(BearerAPIProtocol.authorizations.withLock { $0.count } == 1)
    }

    @Test func aMissingGrantNeverSendsAnUnauthenticatedRequest() async throws {
        BearerAPIProtocol.reset(accepting: OAuthFixture.token("tkat", 100))
        let api = Self.session()
        defer { api.invalidateAndCancel() }
        let identity = StoreIdentity(origin: "https://taskoid.example.test", principalId: "owner", workspaceId: "workspace")
        let connection = WorkspaceConnection(origin: OAuthFixture.issuer, principalID: "owner", workspaceID: "workspace", slug: "acme",
                                             name: "Acme", timezone: "UTC", weekStart: 1, authorization: .oauth)
        let transport = try HTTPSyncTransport(scope: identity, workspaceSlug: "acme", sessionID: UUID(), host: "oauth-test", session: api,
                                              authorizer: ConnectionCredentials.live(keychain: MemoryTokenStore()).authorizer(for: connection))
        await #expect(throws: SyncError.signInRequired) { try await transport.snapshot() }
        #expect(BearerAPIProtocol.authorizations.withLock { $0.isEmpty })
    }

    @Test func anUnreadableKeychainPreservesOfflineDataAndRecoversOnTheSameTransport() async throws {
        let grant = OAuthFixture.grant(1, expiresIn: 3_600 * 24 * 365 * 10)
        BearerAPIProtocol.reset(accepting: grant.accessToken)
        let api = Self.session()
        defer { api.invalidateAndCancel() }
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let queued = try await fixture.engine.enqueue(SyncFixture.create())
        let cached = try await fixture.store.tasks()
        let widgets = try await fixture.store.widgetSnapshot(.today)
        let store = TransientTokenStore(grant, readFailures: 10)
        let connection = WorkspaceConnection(origin: OAuthFixture.issuer, principalID: "owner", workspaceID: "workspace", slug: "acme",
                                             name: "Acme", timezone: "UTC", weekStart: 1, authorization: .oauth)
        let transport = try HTTPSyncTransport(scope: SyncFixture.identity, workspaceSlug: "acme", sessionID: UUID(), host: "oauth-test",
                                              session: api, authorizer: ConnectionCredentials.live(keychain: store).authorizer(for: connection))
        let engine = try SyncEngine(store: fixture.store, transport: transport)
        for _ in 0..<10 {
            await #expect(throws: SyncError.credentialsUnavailable) { try await engine.sync() }
        }
        #expect(BearerAPIProtocol.authorizations.withLock { $0.isEmpty })
        #expect(try await fixture.store.tasks().map(\.title) == cached.map(\.title))
        #expect(try await fixture.store.widgetSnapshot(.today).rows == widgets.rows)
        #expect(try await fixture.store.meta()[.accessRevoked] == nil)
        let entry = try #require(try await fixture.store.outbox.entries().first)
        #expect(entry.clientMutationId == queued.clientMutationId && entry.state == .queued && entry.serverFailures == 0)
        #expect(store.stored == grant && store.saves.isEmpty && store.deletes == 0)
        #expect(try await transport.verifyScope().identity == SyncFixture.identity)
        #expect(BearerAPIProtocol.authorizations.withLock { $0.count } == 1)
    }

    @Test func aDiscoveryForAnotherOriginRefusesTheGrant() async throws {
        BearerAPIProtocol.reset(accepting: OAuthFixture.token("tkat", 1))
        let api = Self.session()
        defer { api.invalidateAndCancel() }
        let oauth = OAuthSession(grant: OAuthFixture.grant(1), store: MemoryTokenStore(), http: FakeOAuthServer { _, _ in (500, "") }.http)
        let other = try #require(URL(string: "https://other.example.test"))
        await #expect(throws: SyncError.scopeMismatch) { try await WorkspaceConnection.discover(other, session: api, oauth: oauth) }
        #expect(BearerAPIProtocol.authorizations.withLock { $0.isEmpty })
    }
}

private final class BearerAPIProtocol: URLProtocol, @unchecked Sendable {
    static let authorizations = Mutex<[String]>([])
    static let accepted = Mutex<String>("")

    static func reset(accepting token: String) {
        authorizations.withLock { $0 = [] }
        accepted.withLock { $0 = "Bearer \(token)" }
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host() == "taskoid.example.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let authorization = request.value(forHTTPHeaderField: "Authorization") ?? ""
        Self.authorizations.withLock { $0.append(authorization) }
        let ok = authorization == Self.accepted.withLock { $0 } && request.url?.path() == "/api/v1/me"
        let body = ok ? """
            {"ok":true,"data":{"actor":{"displayName":"Owner","id":"actor","kind":"human"},"email":"owner@example.invalid",
            "emailVerified":true,"inboxProjectId":"inbox","name":"Owner","scopes":["tasks:read"],"user":{"id":"owner"},
            "workspace":{"id":"workspace","locale":"en","name":"Acme","slug":"acme","timezone":"UTC","weekStart":1}}}
            """ : """
            {"ok":false,"code":"unauthorized","type":"https://example.invalid/errors#unauthorized","title":"unauthorized",
            "status":401,"detail":"Token expired","instance":"/api/v1/me","requestId":"test","retryable":false}
            """
        guard let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: ok ? 200 : 401, httpVersion: nil,
                                             headerFields: ["Content-Type": ok ? "application/json" : "application/problem+json"]) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
