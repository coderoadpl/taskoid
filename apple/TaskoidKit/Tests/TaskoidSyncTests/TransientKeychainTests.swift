import Foundation
import TaskoidAPI
import TaskoidStore
import Testing
@testable import TaskoidSync

struct TransientKeychainTests {
    private static func connection(grantID: UUID? = nil) -> WorkspaceConnection {
        var connection = WorkspaceConnection(origin: OAuthFixture.issuer, principalID: "owner", workspaceID: "workspace", slug: "acme",
                                             name: "Acme", timezone: "UTC", weekStart: 1, authorization: .oauth)
        connection.grantID = grantID
        return connection
    }

    private static func session(store: TransientTokenStore, server: FakeOAuthServer) -> OAuthSession {
        OAuthSession(grant: OAuthFixture.grant(1), store: store, http: server.http, now: { OAuthFixture.now })
    }

    @Test func aFailedRotationSaveIsRetriedOnTheNextUseWithoutRotatingAgain() async throws {
        let store = TransientTokenStore(OAuthFixture.grant(1), saveFailures: 1)
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let session = Self.session(store: store, server: server)

        #expect(try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1)) == OAuthFixture.token("tkat", 2))
        #expect(store.stored == OAuthFixture.grant(1))
        #expect(try await session.accessToken() == OAuthFixture.token("tkat", 2))
        #expect(store.stored == OAuthFixture.grant(2))
        #expect(store.saves.count == 2)
        #expect(server.requests.count == 1)
        _ = try await session.accessToken()
        #expect(store.saves.count == 2)
    }

    @Test func repeatedSaveFailuresNeverFailTokenRequestsAndEventuallyRecover() async throws {
        let store = TransientTokenStore(OAuthFixture.grant(1), saveFailures: 5)
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let session = Self.session(store: store, server: server)
        _ = try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1))

        for _ in 0..<4 {
            #expect(try await session.accessToken() == OAuthFixture.token("tkat", 2))
            #expect(store.stored == OAuthFixture.grant(1))
        }
        #expect(try await session.accessToken() == OAuthFixture.token("tkat", 2))
        #expect(store.stored == OAuthFixture.grant(2))
        #expect(store.saves.count == 6)
        #expect(server.requests.count == 1)
    }

    @Test func aPendingSaveIsRetriedBeforeTheNextRotation() async throws {
        let store = TransientTokenStore(OAuthFixture.grant(1), saveFailures: 1)
        let server = FakeOAuthServer { _, index in
            if index == 1 { #expect(store.stored == OAuthFixture.grant(2)) }
            return (200, OAuthFixture.tokenBody(index + 2))
        }
        let session = Self.session(store: store, server: server)
        _ = try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1))
        #expect(try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 2)) == OAuthFixture.token("tkat", 3))
        #expect(store.saves.map(\.accessToken) == [2, 2, 3].map { OAuthFixture.token("tkat", $0) })
        #expect(store.stored == OAuthFixture.grant(3))
    }

    @Test func aLateRejectionAlsoRetriesThePendingSave() async throws {
        let store = TransientTokenStore(OAuthFixture.grant(1), saveFailures: 1)
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let session = Self.session(store: store, server: server)
        _ = try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1))
        #expect(try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1)) == OAuthFixture.token("tkat", 2))
        #expect(store.stored == OAuthFixture.grant(2))
        #expect(server.requests.count == 1)
    }

    @Test func signOutDropsThePendingSaveAndRevokesTheRotatedToken() async throws {
        let store = TransientTokenStore(OAuthFixture.grant(1), saveFailures: 1)
        let server = FakeOAuthServer { request, _ in
            request.url == OAuthFixture.endpoints.token ? (200, OAuthFixture.tokenBody(2)) : (200, "{}")
        }
        let session = Self.session(store: store, server: server)
        _ = try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1))
        await session.signOut()

        await #expect(throws: OAuthFailure.signInRequired) { try await session.accessToken() }
        await #expect(throws: OAuthFailure.signInRequired) { try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 2)) }
        #expect(store.stored == nil)
        #expect(store.saves.count == 1)
        let revocation = try #require(server.requests(to: OAuthFixture.endpoints.revocation).first)
        #expect(OAuthFixture.form(revocation)["token"] == OAuthFixture.token("tkrt", 2))
    }

    @Test func endAndWorkspaceReplacementPreventAnyPendingSaveFromOverwritingTheNewGrant() async throws {
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let store = TransientTokenStore(OAuthFixture.grant(1), saveFailures: 1)
        let outgoing = ConnectionCredentials.live(keychain: store, http: server.http)
        let session = try #require(try OAuthSession.restore(origin: OAuthFixture.issuer, store: outgoing, http: server.http) { OAuthFixture.now })
        _ = try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1))
        let next = ConnectionCredentials.staged(keychain: store, http: server.http)
        try next.save(OAuthFixture.grant(9))
        _ = try next.commit(replacing: outgoing)
        let replacement = store.stored

        _ = try? await session.accessToken()
        _ = try? await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1))
        outgoing.end()
        _ = try? await session.accessToken()
        #expect(store.stored == replacement)
        #expect(store.stored?.id == next.grantID)
        #expect(store.saves.count == 2)
    }

    @Test func discardingLiveCredentialsAlsoStopsPendingSavesWithoutDeletingTheGrant() async throws {
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let store = TransientTokenStore(OAuthFixture.grant(1), saveFailures: 1)
        let credentials = ConnectionCredentials.live(keychain: store, http: server.http)
        let session = try #require(try OAuthSession.restore(origin: OAuthFixture.issuer, store: credentials, http: server.http) { OAuthFixture.now })
        _ = try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1))
        await credentials.discard()
        _ = try? await session.accessToken()
        _ = try? await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 2))
        #expect(store.stored == OAuthFixture.grant(1))
        #expect(store.saves.count == 1)
        #expect(store.deletes == 0)
        #expect(try credentials.load(issuer: OAuthFixture.issuer) == nil)
    }

    @Test func aThrowingReadRecoversThroughTheSameAuthorizer() async throws {
        let grant = OAuthFixture.grant(1, expiresIn: 3_600 * 24 * 365 * 10)
        let store = TransientTokenStore(grant, readFailures: 1)
        let server = FakeOAuthServer { _, _ in (500, "") }
        let credentials = ConnectionCredentials.live(keychain: store, http: server.http)
        let authorizer = try #require(credentials.authorizer(for: Self.connection()))
        do {
            _ = try await HTTPSyncTransport.normalized { try await authorizer.accessToken() }
            Issue.record("An unreadable Keychain must report a retryable failure")
        } catch let error as SyncError {
            #expect(error != .signInRequired)
            #expect(error != .invalidResponse)
            #expect(!AccessGuard.deniesAccess(error))
        }
        #expect(try await authorizer.accessToken() == grant.accessToken)
        #expect(store.reads == 2)
        #expect(store.stored == grant)
        #expect(store.saves.isEmpty && store.deletes == 0)
        #expect(server.requests.isEmpty)
    }

    @Test func aForeignGrantAfterAThrowingReadIsNeitherUsedNorOverwritten() async throws {
        var grant = OAuthFixture.grant(1)
        grant.id = UUID()
        let store = TransientTokenStore(grant, readFailures: 1)
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let credentials = ConnectionCredentials.live(keychain: store, http: server.http)
        let authorizer = try #require(credentials.authorizer(for: Self.connection(grantID: UUID())))
        _ = try? await authorizer.accessToken()
        await #expect(throws: OAuthFailure.signInRequired) { try await authorizer.accessToken() }
        #expect(store.reads == 2)
        #expect(store.stored == grant)
        #expect(store.saves.isEmpty && store.deletes == 0)
        #expect(server.requests.isEmpty)
    }

    @Test func endingCredentialsWhileTheirReadIsUnavailablePreventsRestoration() async throws {
        let store = TransientTokenStore(OAuthFixture.grant(1), readFailures: 1)
        let credentials = ConnectionCredentials.live(keychain: store)
        let authorizer = try #require(credentials.authorizer(for: Self.connection()))
        _ = try? await authorizer.accessToken()
        credentials.end()
        await #expect(throws: OAuthFailure.signInRequired) { try await authorizer.accessToken() }
        #expect(store.reads == 1)
        #expect(store.saves.isEmpty && store.deletes == 0)
    }

    @Test func aMissingGrantStillRequiresSignIn() async throws {
        let store = TransientTokenStore()
        let authorizer = try #require(ConnectionCredentials.live(keychain: store).authorizer(for: Self.connection()))
        await #expect(throws: SyncError.signInRequired) {
            try await HTTPSyncTransport.normalized { try await authorizer.accessToken() }
        }
        #expect(store.saves.isEmpty && store.deletes == 0)
    }

    @Test func explicitSignOutPreservesAnUnreadableKeychainItem() async throws {
        let store = TransientTokenStore(OAuthFixture.grant(1), readFailures: 1)
        let server = FakeOAuthServer { _, _ in (200, "{}") }
        await OAuthSession.signOut(origin: OAuthFixture.issuer, store: store, http: server.http)
        // Without an ID comparison, deletion could remove a newer sign-in.
        // The leave prompt explains manual revocation under Connected apps.
        #expect(store.stored == OAuthFixture.grant(1))
        #expect(store.deletes == 0)
        #expect(server.requests.isEmpty)
    }

    @Test func readFailuresDuringReplayPreserveCacheAndNeverExhaustTheQueue() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let queued = try await fixture.engine.enqueue(SyncFixture.create())
        let cached = try await fixture.store.tasks()
        let widgets = try await fixture.store.widgetSnapshot(.today)
        let grant = OAuthFixture.grant(1, expiresIn: 3_600 * 24 * 365 * 10)
        let store = TransientTokenStore(grant, readFailures: 10)
        let credentials = ConnectionCredentials.live(keychain: store)
        let authorizer = try #require(credentials.authorizer(for: Self.connection()))
        await fixture.transport.onSend {
            _ = try await HTTPSyncTransport.normalized { try await authorizer.accessToken() }
        }

        for _ in 0..<10 {
            do { try await fixture.engine.sync(); Issue.record("A local read failure must stop this sync attempt") }
            catch let error as SyncError {
                #expect(error != .signInRequired && error != .invalidResponse)
            }
            let entry = try #require(try await fixture.store.outbox.entries().first)
            #expect(entry.clientMutationId == queued.clientMutationId)
            #expect(entry.state == .queued && entry.blockReason == nil)
            #expect(entry.serverFailures == 0 && entry.retryAt == nil)
            #expect(entry.leaseOwner == nil)
            fixture.clock.advance(1_801)
        }
        #expect(try await fixture.store.tasks().map(\.title) == cached.map(\.title))
        #expect(try await fixture.store.widgetSnapshot(.today).rows == widgets.rows)
        #expect(try await fixture.store.meta()[.accessRevoked] == nil)
        #expect(store.stored == grant)
        #expect(store.saves.isEmpty && store.deletes == 0)
        let report = try await fixture.engine.sync()
        #expect(report.receipts[queued.clientMutationId] != nil)
        #expect(try await fixture.store.outbox.entries().isEmpty)
    }

    @Test func concurrentReadersAfterAnUnavailableReadShareOneRefresh() async throws {
        let pause = SuspensionPoint()
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let http = OAuthHTTP { request in
            await pause.pause()
            return try await server.http.send(request)
        }
        let store = TransientTokenStore(OAuthFixture.grant(1, expiresIn: 3_600 * 24 * 365 * 10), readFailures: 1, saveFailures: 1)
        let credentials = ConnectionCredentials.live(keychain: store, http: http)
        let authorizer = try #require(credentials.authorizer(for: Self.connection()))
        _ = try? await authorizer.accessToken()
        #expect(try await authorizer.accessToken() == OAuthFixture.token("tkat", 1))
        let refreshing = Task { try await authorizer.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1)) }
        await pause.waitUntilPaused()
        let readers = Task {
            try await withThrowingTaskGroup(of: String.self) { group in
                for _ in 0..<10 { group.addTask { try await authorizer.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1)) } }
                return try await group.reduce(into: [String]()) { $0.append($1) }
            }
        }
        await pause.resume()
        #expect(try await refreshing.value == OAuthFixture.token("tkat", 2))
        #expect(try await readers.value == Array(repeating: OAuthFixture.token("tkat", 2), count: 10))
        #expect(server.requests.count == 1)
        _ = try await authorizer.accessToken()
        #expect(store.stored?.accessToken == OAuthFixture.token("tkat", 2))
    }

    @Test func aPendingRetryCannotOverwriteAForeignGrantEvenBeforeTheOldCredentialsEnd() async throws {
        let store = TransientTokenStore(OAuthFixture.grant(1), saveFailures: 1)
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let credentials = ConnectionCredentials.live(keychain: store, http: server.http)
        let session = try #require(try OAuthSession.restore(origin: OAuthFixture.issuer, store: credentials, http: server.http) { OAuthFixture.now })
        _ = try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1))
        var foreign = OAuthFixture.grant(9)
        foreign.id = UUID()
        try store.save(foreign)
        _ = try await session.accessToken()
        #expect(store.stored == foreign)
    }

    @Test func aCachedSessionCannotAuthorizeAnotherGrantID() async throws {
        let store = TransientTokenStore(OAuthFixture.grant(1, expiresIn: 3_600 * 24 * 365 * 10))
        let credentials = ConnectionCredentials.live(keychain: store)
        let first = try #require(credentials.authorizer(for: Self.connection()))
        _ = try await first.accessToken()
        let other = try #require(credentials.authorizer(for: Self.connection(grantID: UUID())))
        await #expect(throws: OAuthFailure.signInRequired) { try await other.accessToken() }
        #expect(store.saves.isEmpty && store.deletes == 0)
    }

    enum SessionEnding: CaseIterable { case end, discard, replace }

    @Test(arguments: SessionEnding.allCases)
    func endingCredentialsDuringAnotherRotationWithAPendingSaveCannotResurrectThem(_ ending: SessionEnding) async throws {
        let pause = SuspensionPoint()
        let store = TransientTokenStore(OAuthFixture.grant(1), saveFailures: 2)
        let server = FakeOAuthServer { _, index in (200, OAuthFixture.tokenBody(index + 2)) }
        let http = OAuthHTTP { request in
            if !server.requests.isEmpty { await pause.pause() }
            return try await server.http.send(request)
        }
        let credentials = ConnectionCredentials.live(keychain: store, http: http)
        let session = try #require(try OAuthSession.restore(origin: OAuthFixture.issuer, store: credentials, http: http) { OAuthFixture.now })
        _ = try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1))
        let refreshing = Task { try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 2)) }
        await pause.waitUntilPaused()
        switch ending {
        case .end: credentials.end()
        case .discard: await credentials.discard()
        case .replace:
            let next = ConnectionCredentials.staged(keychain: store, http: server.http)
            try next.save(OAuthFixture.grant(9))
            _ = try next.commit(replacing: credentials)
        }
        let saved = store.stored
        let writes = store.saves.count
        await pause.resume()
        _ = try? await refreshing.value
        _ = try? await session.accessToken()
        #expect(store.stored == saved && store.saves.count == writes)
        #expect(try credentials.load(issuer: OAuthFixture.issuer) == nil)
        #expect(store.deletes == 0)
    }

    @Test func aDeletedGrantCannotBeRecreatedByAPendingRetry() async throws {
        let store = TransientTokenStore(OAuthFixture.grant(1), saveFailures: 1)
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let credentials = ConnectionCredentials.live(keychain: store, http: server.http)
        let session = try #require(try OAuthSession.restore(origin: OAuthFixture.issuer, store: credentials, http: server.http) { OAuthFixture.now })
        _ = try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1))
        try store.delete(issuer: OAuthFixture.issuer)
        _ = try await session.accessToken()
        #expect(store.stored == nil && store.saves.count == 1)
    }

    @Test func furtherRotationsStillWorkWhileSavesFailAndOnlyTheLatestGrantIsRetried() async throws {
        let store = TransientTokenStore(OAuthFixture.grant(1), saveFailures: 3)
        let server = FakeOAuthServer { _, index in (200, OAuthFixture.tokenBody(index + 2)) }
        let session = Self.session(store: store, server: server)
        _ = try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1))
        #expect(try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 2)) == OAuthFixture.token("tkat", 3))
        #expect(store.stored == OAuthFixture.grant(1))
        #expect(try await session.accessToken() == OAuthFixture.token("tkat", 3))
        #expect(store.stored == OAuthFixture.grant(3))
        #expect(store.saves.map(\.accessToken) == [2, 2, 3, 3].map { OAuthFixture.token("tkat", $0) })
        #expect(server.requests.count == 2)
    }

    @Test func signOutDuringRotationCannotResurrectTheGrant() async throws {
        let pause = SuspensionPoint()
        let store = TransientTokenStore(OAuthFixture.grant(1), saveFailures: 1)
        let server = FakeOAuthServer { request, _ in
            request.url == OAuthFixture.endpoints.token ? (200, OAuthFixture.tokenBody(2)) : (200, "{}")
        }
        let http = OAuthHTTP { request in
            if request.url == OAuthFixture.endpoints.token { await pause.pause() }
            return try await server.http.send(request)
        }
        let session = OAuthSession(grant: OAuthFixture.grant(1), store: store, http: http, now: { OAuthFixture.now })
        let refreshing = Task { try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1)) }
        await pause.waitUntilPaused()
        await session.signOut()
        await pause.resume()
        _ = try? await refreshing.value
        await #expect(throws: OAuthFailure.signInRequired) { try await session.accessToken() }
        #expect(store.stored == nil && store.saves.isEmpty)
    }
}
