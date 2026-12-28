import Foundation
import Security
import Synchronization
import Testing
@testable import TaskoidSync

@Suite struct OAuthSessionTests {
    private static func rotatingServer(delay: Duration = .milliseconds(50)) -> FakeOAuthServer {
        FakeOAuthServer(delay: delay) { request, index in
            request.url == OAuthFixture.endpoints.revocation ? (200, "") : (200, OAuthFixture.tokenBody(100 + index))
        }
    }

    @Test func tenConcurrentRejectionsShareOneRefreshAndPersistTheRotation() async throws {
        let server = Self.rotatingServer()
        let store = MemoryTokenStore(OAuthFixture.grant(1))
        let session = OAuthSession(grant: OAuthFixture.grant(1), store: store, http: server.http, now: { OAuthFixture.now })
        let stale = OAuthFixture.token("tkat", 1)
        let tokens = try await withThrowingTaskGroup(of: String.self) { group in
            for _ in 0..<10 { group.addTask { try await session.refreshAccessToken(rejected: stale) } }
            return try await group.reduce(into: [String]()) { $0.append($1) }
        }
        #expect(server.requests(to: OAuthFixture.endpoints.token).count == 1)
        #expect(Set(tokens) == [OAuthFixture.token("tkat", 100)])
        #expect(store.stored == OAuthFixture.grant(100))
        #expect(try await session.accessToken() == OAuthFixture.token("tkat", 100))
        #expect(try await session.refreshAccessToken(rejected: stale) == OAuthFixture.token("tkat", 100))
        #expect(server.requests.count == 1)
    }

    @Test func refreshesProactivelyOnlyNearExpiry() async throws {
        let server = Self.rotatingServer(delay: .zero)
        let fresh = OAuthSession(grant: OAuthFixture.grant(1, expiresIn: 31), store: MemoryTokenStore(), http: server.http,
                                 now: { OAuthFixture.now })
        #expect(try await fresh.accessToken() == OAuthFixture.token("tkat", 1))
        #expect(server.requests.isEmpty)
        let expiring = OAuthSession(grant: OAuthFixture.grant(1, expiresIn: 30), store: MemoryTokenStore(), http: server.http,
                                    now: { OAuthFixture.now })
        #expect(try await expiring.accessToken() == OAuthFixture.token("tkat", 100))
        #expect(server.requests.count == 1)
    }

    @Test func invalidGrantWipesTheKeychainAndStopsRetrying() async throws {
        let server = FakeOAuthServer(delay: .milliseconds(20)) { _, _ in (400, #"{"error":"invalid_grant"}"#) }
        let store = MemoryTokenStore(OAuthFixture.grant(1))
        let session = OAuthSession(grant: OAuthFixture.grant(1), store: store, http: server.http, now: { OAuthFixture.now })
        let stale = OAuthFixture.token("tkat", 1)
        let outcomes = await withTaskGroup(of: Bool.self) { group in
            for _ in 0..<10 {
                group.addTask {
                    do {
                        _ = try await session.refreshAccessToken(rejected: stale)
                        return false
                    } catch {
                        return error as? OAuthFailure == .signInRequired
                    }
                }
            }
            return await group.reduce(into: [Bool]()) { $0.append($1) }
        }
        #expect(outcomes.count == 10 && outcomes.allSatisfy { $0 })
        #expect(store.stored == nil)
        #expect(await session.isSignedIn == false)
        await #expect(throws: OAuthFailure.signInRequired) { try await session.accessToken() }
        await #expect(throws: OAuthFailure.signInRequired) { try await session.refreshAccessToken(rejected: stale) }
        #expect(server.requests.count == 1)
    }

    @Test func aTransientRefreshFailureKeepsTheGrant() async throws {
        let server = FakeOAuthServer { _, index in index == 0 ? (503, "") : (200, OAuthFixture.tokenBody(5)) }
        let store = MemoryTokenStore(OAuthFixture.grant(1))
        let session = OAuthSession(grant: OAuthFixture.grant(1), store: store, http: server.http, now: { OAuthFixture.now })
        await #expect(throws: OAuthFailure.serverUnavailable) {
            try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1))
        }
        #expect(store.stored == OAuthFixture.grant(1))
        #expect(try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1)) == OAuthFixture.token("tkat", 5))
        #expect(store.stored == OAuthFixture.grant(5))
    }

    @Test func staleSignOutCannotDeleteANewerGrant() async throws {
        var first = OAuthFixture.grant(1)
        first.id = UUID()
        var second = OAuthFixture.grant(2)
        second.id = UUID()
        let store = MemoryTokenStore(second)
        let server = Self.rotatingServer(delay: .zero)
        let session = OAuthSession(grant: first, store: store, http: server.http)
        await session.signOut()
        #expect(store.stored == second)
        #expect(OAuthFixture.form(try #require(server.requests.first))["token"] == first.refreshToken)
    }

    @Test func unreadableSignOutDoesNotBlindlyDeleteTheStoredGrant() async {
        let store = TransientTokenStore(OAuthFixture.grant(1), readFailures: 1)
        await OAuthSession.signOut(origin: OAuthFixture.issuer, store: store, http: Self.rotatingServer().http)
        #expect(store.stored == OAuthFixture.grant(1))
        #expect(store.deletes == 0)
    }

    @Test func inMemorySignOutRevokesEvenIfKeychainCannotBeRead() async {
        let grant = OAuthFixture.grant(1)
        let store = TransientTokenStore(grant, readFailures: 1)
        let server = Self.rotatingServer(delay: .zero)
        await OAuthSession(grant: grant, store: store, http: server.http).signOut()
        #expect(server.requests.count == 1)
        #expect(OAuthFixture.form(server.requests[0])["token"] == grant.refreshToken)
        #expect(store.stored == grant)
    }

    @Test func signOutRevokesTheRefreshTokenAndWipesTheKeychain() async throws {
        let server = Self.rotatingServer(delay: .zero)
        let store = MemoryTokenStore(OAuthFixture.grant(3))
        let session = OAuthSession(grant: OAuthFixture.grant(3), store: store, http: server.http)
        await session.signOut()
        #expect(store.stored == nil)
        let revoke = try #require(server.requests.first)
        #expect(revoke.url == OAuthFixture.endpoints.revocation)
        #expect(OAuthFixture.form(revoke) == ["token": OAuthFixture.token("tkrt", 3), "client_id": "taskoid-apple"])
        await #expect(throws: OAuthFailure.signInRequired) { try await session.accessToken() }
    }

    @Test func signOutWipesTheKeychainEvenWhenRevocationFails() async {
        for server in [FakeOAuthServer { _, _ in (503, "") }, FakeOAuthServer { _, _ in throw URLError(.notConnectedToInternet) }] {
            let store = MemoryTokenStore(OAuthFixture.grant(3))
            await OAuthSession.signOut(origin: OAuthFixture.issuer, store: store, http: server.http)
            #expect(store.stored == nil)
            #expect(server.requests.count == 1)
        }
    }

    @Test func signInValidatesTheCallbackExchangesTheCodeAndStoresTheGrant() async throws {
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(9)) }
        let store = MemoryTokenStore()
        let code = OAuthFixture.token("tkac", 9)
        let session = try await OAuthSession.signIn(endpoints: OAuthFixture.endpoints, authenticate: { url in
            let state = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "state" }?.value)
            return try #require(URL(string: "taskoid://oauth/callback?code=\(code)&state=\(state)&iss=https://taskoid.example.test"))
        }, store: store, http: server.http, now: { OAuthFixture.now })
        #expect(store.stored == OAuthFixture.grant(9))
        #expect(try await session.accessToken() == OAuthFixture.token("tkat", 9))
        let exchange = OAuthFixture.form(try #require(server.requests.first))
        #expect(exchange["code"] == code && exchange["code_verifier"]?.count == 43)
    }

    @Test func signInRefusesAForgedCallbackWithoutCallingTheTokenEndpoint() async {
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(9)) }
        let store = MemoryTokenStore()
        await #expect(throws: OAuthFailure.stateMismatch) {
            try await OAuthSession.signIn(endpoints: OAuthFixture.endpoints, authenticate: { _ in
                try #require(URL(string: "taskoid://oauth/callback?code=\(OAuthFixture.token("tkac", 9))&state=forged&iss=https://taskoid.example.test"))
            }, store: store, http: server.http)
        }
        #expect(server.requests.isEmpty && store.stored == nil)
    }

    @Test func signInRevokesTheNewGrantWhenTheKeychainRejectsIt() async throws {
        let server = FakeOAuthServer { request, _ in
            request.url == OAuthFixture.endpoints.revocation ? (200, "") : (200, OAuthFixture.tokenBody(9))
        }
        await #expect(throws: OAuthFailure.keychain(-25_299)) {
            try await OAuthSession.signIn(endpoints: OAuthFixture.endpoints, authenticate: { url in
                let state = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "state" }?.value)
                return try #require(URL(string: "taskoid://oauth/callback?code=\(OAuthFixture.token("tkac", 9))&state=\(state)&iss=https://taskoid.example.test"))
            }, store: MemoryTokenStore(failSaves: true), http: server.http)
        }
        #expect(server.requests.map(\.url) == [OAuthFixture.endpoints.token, OAuthFixture.endpoints.revocation])
        #expect(OAuthFixture.form(server.requests[1])["token"] == OAuthFixture.token("tkrt", 9))
    }

    @Test func authorizerIsAbsentForNetworkConnectionsAndFailsClosedWithoutAGrant() async throws {
        let network = WorkspaceConnection(origin: OAuthFixture.issuer, principalID: "p", workspaceID: "w", slug: "acme", name: "Acme",
                                          timezone: "UTC", weekStart: 1)
        let oauth = WorkspaceConnection(origin: OAuthFixture.issuer, principalID: "p", workspaceID: "w", slug: "acme", name: "Acme",
                                        timezone: "UTC", weekStart: 1, authorization: .oauth)
        #expect(ConnectionCredentials.live(keychain: MemoryTokenStore(OAuthFixture.grant())).authorizer(for: network) == nil)
        let missing = try #require(ConnectionCredentials.live(keychain: MemoryTokenStore()).authorizer(for: oauth))
        await #expect(throws: OAuthFailure.signInRequired) { try await missing.accessToken() }
        let restored = try #require(ConnectionCredentials.live(keychain: MemoryTokenStore(OAuthFixture.grant(4, expiresIn: 3_600 * 24 * 365 * 10))).authorizer(for: oauth))
        #expect(try await restored.accessToken() == OAuthFixture.token("tkat", 4))
    }

    @Test func legacyConnectionsDecodeAsNetworkAuthorization() throws {
        let legacy = Data(#"{"origin":"https://taskoid.example.test","principalID":"p","workspaceID":"w","slug":"acme","name":"Acme","timezone":"UTC","weekStart":1}"#.utf8)
        #expect(try JSONDecoder().decode(WorkspaceConnection.self, from: legacy).authorization == nil)
    }
}

@Suite struct KeychainOAuthTokenStoreTests {
    private final class FakeKeychain: Sendable {
        let items = Mutex<[String: Data]>([:])
        let attributes = Mutex<[String: String]>([:])
        let failure = Mutex<OSStatus?>(nil)

        var backend: KeychainBackend {
            KeychainBackend(
                copy: { query in
                    if let status = self.failure.withLock({ $0 }) { return (status, nil) }
                    guard let data = self.items.withLock({ $0[query[kSecAttrAccount as String] as? String ?? ""] }) else {
                        return (errSecItemNotFound, nil)
                    }
                    return (errSecSuccess, data)
                },
                add: { query in
                    let recorded = query.compactMapValues { value in (value as? String) ?? (value as? Bool).map { String($0) } }
                    self.attributes.withLock { $0 = recorded }
                    self.items.withLock { $0[query[kSecAttrAccount as String] as? String ?? ""] = query[kSecValueData as String] as? Data }
                    return errSecSuccess
                },
                update: { query, changes in
                    let account = query[kSecAttrAccount as String] as? String ?? ""
                    return self.items.withLock { items in
                        guard items[account] != nil else { return errSecItemNotFound }
                        items[account] = changes[kSecValueData as String] as? Data
                        return errSecSuccess
                    }
                },
                delete: { query in
                    if let status = self.failure.withLock({ $0 }) { return status }
                    let removed = self.items.withLock { $0.removeValue(forKey: query[kSecAttrAccount as String] as? String ?? "") }
                    return removed == nil ? errSecItemNotFound : errSecSuccess
                }
            )
        }
    }

    @Test func storesBothTokensInOneDeviceOnlyGenericPasswordItem() throws {
        let keychain = FakeKeychain()
        let store = KeychainOAuthTokenStore(backend: keychain.backend)
        try store.save(OAuthFixture.grant(1))
        let added = keychain.attributes.withLock { $0 }
        #expect(added[kSecClass as String] == kSecClassGenericPassword as String)
        #expect(added[kSecAttrService as String] == "pl.coderoad.taskoid.oauth")
        #expect(added[kSecAttrAccount as String] == "https://taskoid.example.test")
        #expect(added[kSecAttrAccessible as String] == kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
        #expect(added[kSecAttrSynchronizable as String] == "false")
        #expect(try store.load(issuer: OAuthFixture.issuer) == OAuthFixture.grant(1))
        try store.save(OAuthFixture.grant(2))
        #expect(keychain.items.withLock { $0.count } == 1)
        #expect(try store.load(issuer: OAuthFixture.issuer) == OAuthFixture.grant(2))
        try store.delete(issuer: OAuthFixture.issuer)
        try store.delete(issuer: OAuthFixture.issuer)
        #expect(try store.load(issuer: OAuthFixture.issuer) == nil)
    }

    @Test func discardsAnUnreadableOrForeignItem() throws {
        let keychain = FakeKeychain()
        let store = KeychainOAuthTokenStore(backend: keychain.backend)
        keychain.items.withLock { $0["https://taskoid.example.test"] = Data("garbage".utf8) }
        #expect(try store.load(issuer: OAuthFixture.issuer) == nil)
        #expect(keychain.items.withLock { $0.isEmpty })
        let foreign = OAuthGrant(endpoints: .init(issuer: URL(string: "https://evil.example.test")!, authorization: OAuthFixture.endpoints.authorization,
                                                  token: OAuthFixture.endpoints.token, revocation: OAuthFixture.endpoints.revocation),
                                 accessToken: "a", refreshToken: "r", expiresAt: OAuthFixture.now, scope: "")
        keychain.items.withLock { $0["https://taskoid.example.test"] = try? JSONEncoder().encode(foreign) }
        #expect(try store.load(issuer: OAuthFixture.issuer) == nil)
        #expect(keychain.items.withLock { $0.isEmpty })
    }

    @Test func conditionalDeletePreservesAnotherSignIn() throws {
        let keychain = FakeKeychain()
        let store = KeychainOAuthTokenStore(backend: keychain.backend)
        var grant = OAuthFixture.grant(1)
        grant.id = UUID()
        try store.save(grant)
        try store.delete(issuer: grant.endpoints.issuer, grantID: UUID())
        #expect(try store.load(issuer: grant.endpoints.issuer) == grant)
        try store.delete(issuer: grant.endpoints.issuer, grantID: grant.id)
        #expect(try store.load(issuer: grant.endpoints.issuer) == nil)
    }

    @Test func surfacesKeychainFailures() {
        let keychain = FakeKeychain()
        keychain.failure.withLock { $0 = errSecInteractionNotAllowed }
        let store = KeychainOAuthTokenStore(backend: keychain.backend)
        #expect(throws: OAuthFailure.keychain(errSecInteractionNotAllowed)) { try store.load(issuer: OAuthFixture.issuer) }
        #expect(throws: OAuthFailure.keychain(errSecInteractionNotAllowed)) { try store.delete(issuer: OAuthFixture.issuer) }
    }
}
