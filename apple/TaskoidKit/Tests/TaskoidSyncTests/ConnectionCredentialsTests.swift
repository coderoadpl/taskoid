import Foundation
import Testing
@testable import TaskoidSync

struct ConnectionCredentialsTests {
    private static let server = FakeOAuthServer { _, _ in (200, "{}") }

    private static func grant(_ number: Int, of credentials: ConnectionCredentials) -> OAuthGrant {
        var grant = OAuthFixture.grant(number)
        grant.id = credentials.grantID
        return grant
    }

    private static func connection(grantID: UUID?) -> WorkspaceConnection {
        var connection = WorkspaceConnection(origin: OAuthFixture.issuer, principalID: "p", workspaceID: "w", slug: "acme", name: "Acme",
                                             timezone: "UTC", weekStart: 1, authorization: .oauth)
        connection.grantID = grantID
        return connection
    }

    @Test func aStagedGrantReachesTheKeychainOnlyOnCommit() throws {
        let keychain = MemoryTokenStore(OAuthFixture.grant(1))
        let credentials = ConnectionCredentials.staged(keychain: keychain, http: Self.server.http)
        try credentials.save(OAuthFixture.grant(2))
        #expect(credentials.grantID != nil)
        #expect(try credentials.load(issuer: OAuthFixture.issuer) == Self.grant(2, of: credentials))
        #expect(keychain.stored == OAuthFixture.grant(1))

        #expect(try credentials.commit() == OAuthFixture.grant(1))
        #expect(keychain.stored == Self.grant(2, of: credentials))
        try credentials.save(Self.grant(3, of: credentials))
        #expect(keychain.stored == Self.grant(3, of: credentials))
    }

    @Test func aFailedCommitKeepsTheGrantStagedSoItCanBeRevoked() async throws {
        let server = FakeOAuthServer { _, _ in (200, "{}") }
        let credentials = ConnectionCredentials.staged(keychain: MemoryTokenStore(failSaves: true), http: server.http)
        try credentials.save(OAuthFixture.grant(2))
        #expect(throws: OAuthFailure.self) { try credentials.commit() }

        await credentials.discard()

        let request = try #require(server.requests(to: OAuthFixture.endpoints.revocation).first)
        #expect(OAuthFixture.form(request)["token"] == OAuthFixture.token("tkrt", 2))
        #expect(try credentials.load(issuer: OAuthFixture.issuer) == nil)
    }

    @Test func aRefreshInFlightCannotOverwriteTheGrantThatReplacedIt() async throws {
        let keychain = MemoryTokenStore(OAuthFixture.grant(1, expiresIn: 0))
        let ended = ConnectionCredentials.live(keychain: keychain, http: Self.server.http)
        let next = ConnectionCredentials.staged(keychain: keychain, http: Self.server.http)
        try next.save(OAuthFixture.grant(9))
        let refreshing = FakeOAuthServer { _, _ in
            _ = try next.commit(replacing: ended)
            return (200, OAuthFixture.tokenBody(2))
        }
        let session = try #require(try OAuthSession.restore(origin: OAuthFixture.issuer, store: ended, http: refreshing.http) { OAuthFixture.now })

        _ = try? await session.accessToken()

        #expect(refreshing.requests.count == 1)
        #expect(keychain.stored == Self.grant(9, of: next))
    }

    @Test func aFailedReplacementKeepsTheOutgoingCredentialsWorking() throws {
        let outgoing = ConnectionCredentials.live(keychain: MemoryTokenStore(OAuthFixture.grant(1)), http: Self.server.http)
        let next = ConnectionCredentials.staged(keychain: MemoryTokenStore(failSaves: true), http: Self.server.http)
        try next.save(OAuthFixture.grant(9))

        #expect(throws: OAuthFailure.self) { try next.commit(replacing: outgoing) }

        #expect(try outgoing.load(issuer: OAuthFixture.issuer) == OAuthFixture.grant(1))
    }

    @Test func everyReaderOfAConnectionSharesOneRefresh() async throws {
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let keychain = MemoryTokenStore(OAuthFixture.grant(1, expiresIn: -3_600 * 24 * 365 * 10))
        let credentials = ConnectionCredentials.live(keychain: keychain, http: server.http)
        let connection = Self.connection(grantID: nil)
        let first = try #require(credentials.authorizer(for: connection))
        let second = try #require(credentials.authorizer(for: connection))

        async let one = first.accessToken()
        async let two = second.accessToken()
        _ = try await (one, two)

        #expect(server.requests.count == 1)
    }

    @Test func aRefreshedGrantStillBelongsToItsConnection() async throws {
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let keychain = MemoryTokenStore()
        let credentials = ConnectionCredentials.staged(keychain: keychain, http: server.http)
        try credentials.save(OAuthFixture.grant(1, expiresIn: -3_600 * 24 * 365 * 10))
        _ = try credentials.commit()
        let connection = Self.connection(grantID: credentials.grantID)
        _ = try await #require(credentials.authorizer(for: connection)).accessToken()

        let relaunched = try #require(ConnectionCredentials.live(keychain: keychain, http: server.http).authorizer(for: connection))

        #expect(try await relaunched.accessToken() == OAuthFixture.token("tkat", 2))
        #expect(keychain.stored?.id == credentials.grantID)
    }

    @Test func aGrantFromAnotherSignInIsNeitherUsedNorRevoked() async throws {
        let server = FakeOAuthServer { _, _ in (200, "{}") }
        var foreign = OAuthFixture.grant(1)
        foreign.id = UUID()
        let keychain = MemoryTokenStore(foreign)
        let authorizer = try #require(ConnectionCredentials.live(keychain: keychain, http: server.http).authorizer(for: Self.connection(grantID: UUID())))

        await #expect(throws: OAuthFailure.signInRequired) { try await authorizer.accessToken() }
        await OAuthSession.signOut(origin: OAuthFixture.issuer, grantID: UUID(), store: keychain, http: server.http)

        #expect(server.requests.isEmpty)
        #expect(keychain.stored == foreign)
    }

    @Test func discardingLiveCredentialsLeavesTheKeychainAlone() async throws {
        let server = FakeOAuthServer { _, _ in (200, "{}") }
        let keychain = MemoryTokenStore(OAuthFixture.grant(1))
        await ConnectionCredentials.live(keychain: keychain, http: server.http).discard()
        #expect(server.requests.isEmpty)
        #expect(keychain.stored == OAuthFixture.grant(1))
    }
}
