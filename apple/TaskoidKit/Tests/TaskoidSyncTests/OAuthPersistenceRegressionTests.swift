import Dispatch
import Foundation
import Security
import Synchronization
import TaskoidAPI
import Testing
@testable import TaskoidSync

@Suite(.serialized, .timeLimit(.minutes(1)))
struct OAuthPersistenceRegressionTests {
    enum ConcurrentChange: CaseIterable { case signOut, newSignIn }

    @Test(arguments: ConcurrentChange.allCases, [false, true])
    func aPausedLiveSaveCannotUndoAnotherCredentialsMutation(_ change: ConcurrentChange, separateStores: Bool) throws {
        let backend = PausingKeychain(OAuthFixture.grant(1))
        let firstStore = KeychainOAuthTokenStore(backend: backend.backend)
        let shared = SharedTokenStore(firstStore)
        let secondStore: any OAuthTokenStore = separateStores ? KeychainOAuthTokenStore(backend: backend.backend) : shared
        let first = ConnectionCredentials.live(keychain: separateStores ? firstStore : shared)
        let second = ConnectionCredentials.live(keychain: secondStore)
        let next = ConnectionCredentials.staged(keychain: secondStore)
        try next.save(OAuthFixture.grant(9))
        backend.pauseNextRead()
        let saved = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            defer { saved.signal() }
            do { try first.save(OAuthFixture.grant(2)) }
            catch { Issue.record(error) }
        }
        defer { backend.resumeRead.signal() }
        try #require(backend.readPaused.wait(timeout: .now() + 5) == .success)
        let changing = DispatchSemaphore(value: 0)
        let changed = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            changing.signal()
            defer { changed.signal() }
            do {
                switch change {
                case .signOut: try second.delete(issuer: OAuthFixture.issuer)
                case .newSignIn: _ = try next.commit()
                }
            } catch { Issue.record(error) }
        }
        try #require(changing.wait(timeout: .now() + 5) == .success)
        let completedWhilePaused = changed.wait(timeout: .now() + 1) == .success
        backend.resumeRead.signal()
        try #require(saved.wait(timeout: .now() + 5) == .success)
        if !completedWhilePaused { try #require(changed.wait(timeout: .now() + 5) == .success) }
        switch change {
        case .signOut: #expect(try firstStore.load(issuer: OAuthFixture.issuer) == nil)
        case .newSignIn: #expect(try firstStore.load(issuer: OAuthFixture.issuer)?.id == next.grantID)
        }
    }

    @Test func aLiveSaveRefusesAMissingItemButANewSignInStillAdds() throws {
        let backend = PausingKeychain()
        let store = KeychainOAuthTokenStore(backend: backend.backend)
        let live = ConnectionCredentials.live(keychain: store)
        #expect(throws: OAuthFailure.signInRequired) { try live.save(OAuthFixture.grant(2)) }
        #expect(backend.adds == 0)
        #expect(try store.load(issuer: OAuthFixture.issuer) == nil)
        let next = ConnectionCredentials.staged(keychain: store)
        try next.save(OAuthFixture.grant(9))
        _ = try next.commit()
        #expect(backend.adds == 1)
        #expect(try store.load(issuer: OAuthFixture.issuer)?.id == next.grantID)
    }

    @Test func aLiveSaveNeverAddsWhenTheItemDisappearsAtTheBackendUpdate() throws {
        let backend = PausingKeychain(OAuthFixture.grant(1))
        let store = KeychainOAuthTokenStore(backend: backend.backend)
        backend.removeOnNextUpdate()
        #expect(throws: OAuthFailure.signInRequired) {
            try ConnectionCredentials.live(keychain: store).save(OAuthFixture.grant(2))
        }
        #expect(backend.adds == 0)
        #expect(try store.load(issuer: OAuthFixture.issuer) == nil)
    }

    @Test(arguments: [false, true])
    func anUnreadableItemWithAFailingDeleteRequiresSignInAndCanBeReplaced(foreignIssuer: Bool) async throws {
        let backend = PausingKeychain()
        let foreign = OAuthGrant(endpoints: OAuthEndpoints(issuer: URL(string: "https://foreign.example.test")!,
                                                           authorization: OAuthFixture.endpoints.authorization,
                                                           token: OAuthFixture.endpoints.token, revocation: OAuthFixture.endpoints.revocation),
                                 accessToken: "a", refreshToken: "r", expiresAt: OAuthFixture.now, scope: "")
        backend.setData(foreignIssuer ? try JSONEncoder().encode(foreign) : Data("corrupted".utf8))
        backend.failDeletes(true)
        let store = KeychainOAuthTokenStore(backend: backend.backend)
        let credentials = ConnectionCredentials.live(keychain: store)
        let connection = WorkspaceConnection(origin: OAuthFixture.issuer, principalID: "owner", workspaceID: "workspace",
                                             slug: "acme", name: "Acme", timezone: "UTC", weekStart: 1, authorization: .oauth)
        let authorizer = try #require(credentials.authorizer(for: connection))
        await #expect(throws: OAuthFailure.signInRequired) { try await authorizer.accessToken() }
        backend.failDeletes(false)
        let next = ConnectionCredentials.staged(keychain: store)
        try next.save(OAuthFixture.grant(9))
        _ = try next.commit()
        #expect(try store.load(issuer: OAuthFixture.issuer)?.id == next.grantID)
    }

    @Test(arguments: [false, true])
    func aRefusedSaveIsNotRetriedOnLaterTokenUses(foreignGrant: Bool) async throws {
        let store = TransientTokenStore(OAuthFixture.grant(1))
        let credentials = ConnectionCredentials.live(keychain: store)
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let session = OAuthSession(grant: OAuthFixture.grant(1), store: credentials, http: server.http, now: { OAuthFixture.now })
        if foreignGrant {
            var foreign = OAuthFixture.grant(9)
            foreign.id = UUID()
            try store.save(foreign)
        } else {
            try store.delete(issuer: OAuthFixture.issuer)
        }
        #expect(try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1)) == OAuthFixture.token("tkat", 2))
        let reads = store.reads
        for _ in 0..<3 { #expect(try await session.accessToken() == OAuthFixture.token("tkat", 2)) }
        #expect(try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1)) == OAuthFixture.token("tkat", 2))
        #expect(store.reads == reads)
        #expect(server.requests.count == 1)
    }

    @Test func aStagedSessionCanRefreshBeforeItsFirstCommit() async throws {
        let backend = PausingKeychain()
        let store = KeychainOAuthTokenStore(backend: backend.backend)
        let credentials = ConnectionCredentials.staged(keychain: store)
        try credentials.save(OAuthFixture.grant(1))
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let session = OAuthSession(grant: OAuthFixture.grant(1), store: credentials, http: server.http, now: { OAuthFixture.now })
        #expect(try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1)) == OAuthFixture.token("tkat", 2))
        #expect(backend.adds == 0)
        _ = try credentials.commit()
        let saved = try #require(try store.load(issuer: OAuthFixture.issuer))
        #expect(saved.accessToken == OAuthFixture.token("tkat", 2))
        #expect(saved.id == credentials.grantID)
        #expect(backend.adds == 1)
    }

    @Test func aTransientSaveFailureStillRetriesTheReadAndWrite() async throws {
        let store = TransientTokenStore(OAuthFixture.grant(1), saveFailures: 1)
        let credentials = ConnectionCredentials.live(keychain: store)
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(2)) }
        let session = OAuthSession(grant: OAuthFixture.grant(1), store: credentials, http: server.http, now: { OAuthFixture.now })
        _ = try await session.refreshAccessToken(rejected: OAuthFixture.token("tkat", 1))
        let reads = store.reads
        #expect(store.stored == OAuthFixture.grant(1))
        #expect(try await session.accessToken() == OAuthFixture.token("tkat", 2))
        #expect(store.reads == reads + 1)
        #expect(store.stored == OAuthFixture.grant(2))
        #expect(store.saves.count == 2)
    }
}

private final class SharedTokenStore: OAuthTokenStore {
    private let store: KeychainOAuthTokenStore

    init(_ store: KeychainOAuthTokenStore) { self.store = store }
    func load(issuer: URL) throws -> OAuthGrant? { try store.load(issuer: issuer) }
    func save(_ grant: OAuthGrant) throws { try store.save(grant) }
    func updateExisting(_ grant: OAuthGrant) throws { try store.updateExisting(grant) }
    func delete(issuer: URL) throws { try store.delete(issuer: issuer) }
}

private final class PausingKeychain: Sendable {
    private struct State {
        var data: Data?
        var pauseRead = false
        var removeOnUpdate = false
        var deleteFails = false
        var adds = 0
    }

    private let state: Mutex<State>
    let readPaused = DispatchSemaphore(value: 0)
    let resumeRead = DispatchSemaphore(value: 0)

    init(_ grant: OAuthGrant? = nil) {
        state = Mutex(State(data: grant.flatMap { try? JSONEncoder().encode($0) }))
    }

    var adds: Int { state.withLock { $0.adds } }
    func pauseNextRead() { state.withLock { $0.pauseRead = true } }
    func removeOnNextUpdate() { state.withLock { $0.removeOnUpdate = true } }
    func setData(_ data: Data) { state.withLock { $0.data = data } }
    func failDeletes(_ fail: Bool) { state.withLock { $0.deleteFails = fail } }

    var backend: KeychainBackend {
        KeychainBackend(
            copy: { _ in
                let (data, pause) = self.state.withLock { state in
                    defer { state.pauseRead = false }
                    return (state.data, state.pauseRead)
                }
                if pause {
                    self.readPaused.signal()
                    if self.resumeRead.wait(timeout: .now() + 15) != .success { Issue.record("Paused Keychain read timed out") }
                }
                return data.map { (errSecSuccess, $0) } ?? (errSecItemNotFound, nil)
            },
            add: { attributes in
                self.state.withLock { state in
                    state.adds += 1
                    guard state.data == nil else { return errSecDuplicateItem }
                    state.data = attributes[kSecValueData as String] as? Data
                    return errSecSuccess
                }
            },
            update: { _, attributes in
                self.state.withLock { state in
                    if state.removeOnUpdate {
                        state.data = nil
                        state.removeOnUpdate = false
                    }
                    guard state.data != nil else { return errSecItemNotFound }
                    state.data = attributes[kSecValueData as String] as? Data
                    return errSecSuccess
                }
            },
            delete: { _ in
                self.state.withLock { state in
                    if state.deleteFails { return errSecAuthFailed }
                    let existed = state.data != nil
                    state.data = nil
                    return existed ? errSecSuccess : errSecItemNotFound
                }
            }
        )
    }
}
