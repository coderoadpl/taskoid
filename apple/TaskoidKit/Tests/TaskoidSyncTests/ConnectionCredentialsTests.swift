import Foundation
import Testing
@testable import TaskoidSync

struct ConnectionCredentialsTests {
    private static let server = FakeOAuthServer { _, _ in (200, "{}") }

    @Test func aStagedGrantReachesTheKeychainOnlyOnCommit() throws {
        let keychain = MemoryTokenStore(OAuthFixture.grant(1))
        let credentials = ConnectionCredentials.staged(keychain: keychain, http: Self.server.http)
        try credentials.save(OAuthFixture.grant(2))
        #expect(try credentials.load(issuer: OAuthFixture.issuer) == OAuthFixture.grant(2))
        #expect(keychain.stored == OAuthFixture.grant(1))

        #expect(try credentials.commit() == OAuthFixture.grant(1))
        #expect(keychain.stored == OAuthFixture.grant(2))
        try credentials.save(OAuthFixture.grant(3))
        #expect(keychain.stored == OAuthFixture.grant(3))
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
            ended.end()
            _ = try next.commit()
            return (200, OAuthFixture.tokenBody(2))
        }
        let session = try #require(try OAuthSession.restore(origin: OAuthFixture.issuer, store: ended, http: refreshing.http) { OAuthFixture.now })

        _ = try? await session.accessToken()

        #expect(refreshing.requests.count == 1)
        #expect(keychain.stored == OAuthFixture.grant(9))
    }

    @Test func discardingLiveCredentialsLeavesTheKeychainAlone() async throws {
        let server = FakeOAuthServer { _, _ in (200, "{}") }
        let keychain = MemoryTokenStore(OAuthFixture.grant(1))
        await ConnectionCredentials.live(keychain: keychain, http: server.http).discard()
        #expect(server.requests.isEmpty)
        #expect(keychain.stored == OAuthFixture.grant(1))
    }
}
