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
        let waiting = DispatchSemaphore(value: 0)
        let observeNextWait = Mutex(false)
        let observe: @Sendable (KeychainOAuthTokenStore.AccessEvent) -> Void = { event in
            guard event == .waiting else { return }
            let observed = observeNextWait.withLock { armed in
                defer { armed = false }
                return armed
            }
            if observed { waiting.signal() }
        }
        let firstStore = KeychainOAuthTokenStore(backend: backend.backend, observeAccess: observe)
        let shared = SharedTokenStore(firstStore)
        let secondStore: any OAuthTokenStore = separateStores ? KeychainOAuthTokenStore(backend: backend.backend, observeAccess: observe) : shared
        let first = ConnectionCredentials.live(keychain: separateStores ? firstStore : shared)
        let second = ConnectionCredentials.live(keychain: secondStore)
        let next = ConnectionCredentials.staged(keychain: secondStore)
        try next.save(OAuthFixture.grant(9))
        backend.pauseNextRead()
        let saved = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            defer { saved.signal(); backend.readPaused.signal() }
            do { try first.save(OAuthFixture.grant(2)) }
            catch { Issue.record(error) }
        }
        backend.readPaused.wait()
        observeNextWait.withLock { $0 = true }
        let changed = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            defer { changed.signal(); waiting.signal() }
            do {
                switch change {
                case .signOut: try second.delete(issuer: OAuthFixture.issuer, grantID: nil)
                case .newSignIn: _ = try next.commit()
                }
            } catch { Issue.record(error) }
        }
        waiting.wait()
        backend.resumeRead.signal()
        saved.wait()
        changed.wait()
        switch change {
        case .signOut: #expect(try firstStore.load(issuer: OAuthFixture.issuer) == nil)
        case .newSignIn: #expect(try firstStore.load(issuer: OAuthFixture.issuer)?.id == next.grantID)
        }
    }

    @Test(arguments: [false, true])
    func aLiveSaveRefusesADifferentGrantID(attemptHasID: Bool) throws {
        var foreign = OAuthFixture.grant(9)
        foreign.id = UUID()
        let backend = PausingKeychain(foreign)
        let store = KeychainOAuthTokenStore(backend: backend.backend)
        var attempted = OAuthFixture.grant(2)
        attempted.id = attemptHasID ? UUID() : nil

        #expect(throws: OAuthFailure.signInRequired) { try ConnectionCredentials.live(keychain: store).save(attempted) }

        #expect(try store.load(issuer: OAuthFixture.issuer) == foreign)
        #expect(backend.adds == 0)
    }

    @Test func aLiveSaveChecksAndWritesWithinOneStoreAccess() throws {
        let steps = Mutex<[String]>([])
        let backend = PausingKeychain(OAuthFixture.grant(1), observe: { step in steps.withLock { $0.append(step) } })
        let store = KeychainOAuthTokenStore(backend: backend.backend, observeAccess: { event in
            steps.withLock { $0.append(String(describing: event)) }
        })

        try ConnectionCredentials.live(keychain: store).save(OAuthFixture.grant(2))

        #expect(steps.withLock { $0 } == ["waiting", "acquired", "copy", "update", "released"])
        #expect(try store.load(issuer: OAuthFixture.issuer) == OAuthFixture.grant(2))
    }

    @Test(arguments: [false, true])
    func aNewSignInWritesWithinOneStoreAccess(existing: Bool) throws {
        let steps = Mutex<[String]>([])
        let backend = PausingKeychain(existing ? OAuthFixture.grant(1) : nil, observe: { step in steps.withLock { $0.append(step) } })
        let store = KeychainOAuthTokenStore(backend: backend.backend, observeAccess: { event in
            steps.withLock { $0.append(String(describing: event)) }
        })
        var replacement = OAuthFixture.grant(9)
        replacement.id = UUID()

        try store.save(replacement)

        let writes = existing ? ["update"] : ["update", "add"]
        #expect(steps.withLock { $0 } == ["waiting", "acquired", "copy"] + writes + ["released"])
        #expect(try store.load(issuer: OAuthFixture.issuer) == replacement)
    }

    @Test(arguments: [false, true])
    func aStagedCommitReadsAndReplacesWithinOneStoreAccess(existing: Bool) throws {
        let steps = Mutex<[String]>([])
        let previous = existing ? OAuthFixture.grant(1) : nil
        let backend = PausingKeychain(previous, observe: { step in steps.withLock { $0.append(step) } })
        let store = KeychainOAuthTokenStore(backend: backend.backend, observeAccess: { event in
            steps.withLock { $0.append(String(describing: event)) }
        })
        let next = ConnectionCredentials.staged(keychain: store)
        try next.save(OAuthFixture.grant(9))

        #expect(try next.commit() == previous)

        let writes = existing ? ["update"] : ["update", "add"]
        #expect(steps.withLock { $0 } == ["waiting", "acquired", "copy"] + writes + ["released"])
        #expect(try store.load(issuer: OAuthFixture.issuer)?.id == next.grantID)
    }

    @Test func independentCommitsReturnExactlyTheGrantsTheyReplace() async throws {
        let backend = PausingKeychain(OAuthFixture.grant(1))
        let independent = ConnectionCredentials.staged(keychain: KeychainOAuthTokenStore(backend: backend.backend))
        try independent.save(OAuthFixture.grant(3))
        let interleave = Mutex(true)
        let independentlyReplaced = Mutex<OAuthGrant?>(nil)
        let store = KeychainOAuthTokenStore(backend: backend.backend, observeAccess: { event in
            guard event == .released else { return }
            let armed = interleave.withLock { armed in
                defer { armed = false }
                return armed
            }
            guard armed else { return }
            do {
                let replaced = try independent.commit()
                independentlyReplaced.withLock { $0 = replaced }
            } catch { Issue.record(error) }
        })
        let server = FakeOAuthServer { _, _ in (200, "{}") }
        let next = ConnectionCredentials.staged(keychain: store, http: server.http)
        try next.save(OAuthFixture.grant(2))

        let replaced = try #require(try next.commit())
        await next.revoke(replaced)
        await next.revoke(try #require(independentlyReplaced.withLock { $0 }))

        #expect(try store.load(issuer: OAuthFixture.issuer)?.id == independent.grantID)
        #expect(Set(server.requests.map { OAuthFixture.form($0)["token"] }) ==
                Set([OAuthFixture.token("tkrt", 1), OAuthFixture.token("tkrt", 2)]))
    }

    enum CommitFailure: CaseIterable { case read, update, add }

    @Test(arguments: CommitFailure.allCases)
    func aFailedCommitKeepsBothGrantsAndCanRetry(_ failure: CommitFailure) async throws {
        let previous = failure == .add ? nil : OAuthFixture.grant(1)
        let backend = PausingKeychain(previous)
        let base = backend.backend
        let failing = Mutex(true)
        let store = KeychainOAuthTokenStore(backend: KeychainBackend(
            copy: { query in
                failure == .read && failing.withLock({ $0 }) ? (errSecInteractionNotAllowed, nil) : base.copy(query)
            },
            add: { query in
                failure == .add && failing.withLock({ $0 }) ? errSecInteractionNotAllowed : base.add(query)
            },
            update: { query, attributes in
                failure == .update && failing.withLock({ $0 }) ? errSecInteractionNotAllowed : base.update(query, attributes)
            },
            delete: base.delete
        ))
        let server = FakeOAuthServer { _, _ in (200, "{}") }
        let outgoing = ConnectionCredentials.live(keychain: store)
        let next = ConnectionCredentials.staged(keychain: store, http: server.http)
        try next.save(OAuthFixture.grant(9))

        #expect(throws: OAuthFailure.keychain(errSecInteractionNotAllowed)) { _ = try next.commit(replacing: outgoing) }
        #expect(server.requests.isEmpty)
        #expect(try KeychainOAuthTokenStore(backend: base).load(issuer: OAuthFixture.issuer) == previous)
        #expect(try next.load(issuer: OAuthFixture.issuer)?.id == next.grantID)

        failing.withLock { $0 = false }
        #expect(try outgoing.load(issuer: OAuthFixture.issuer) == previous)
        let replaced = try next.commit(replacing: outgoing)
        #expect(replaced == previous)
        if let replaced { await next.revoke(replaced) }
        #expect(server.requests.map { OAuthFixture.form($0)["token"] } == previous.map { [$0.refreshToken] } ?? [])
        #expect(try store.load(issuer: OAuthFixture.issuer)?.id == next.grantID)
    }

    @Test(arguments: [false, true])
    func aConditionalDeleteComparesAndRemovesWithinOneStoreAccess(existing: Bool) throws {
        let steps = Mutex<[String]>([])
        let backend = PausingKeychain(existing ? OAuthFixture.grant(1) : nil, observe: { step in steps.withLock { $0.append(step) } })
        let store = KeychainOAuthTokenStore(backend: backend.backend, observeAccess: { event in
            steps.withLock { $0.append(String(describing: event)) }
        })

        try store.delete(issuer: OAuthFixture.issuer, grantID: nil)

        let operation = existing ? ["copy", "delete"] : ["copy"]
        #expect(steps.withLock { $0 } == ["waiting", "acquired"] + operation + ["released"])
        #expect(try store.load(issuer: OAuthFixture.issuer) == nil)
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
    @discardableResult
    func save(_ grant: OAuthGrant) throws -> OAuthGrant? { try store.save(grant) }
    func updateExisting(_ grant: OAuthGrant) throws { try store.updateExisting(grant) }
    func delete(issuer: URL, grantID: UUID?) throws { try store.delete(issuer: issuer, grantID: grantID) }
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
    private let observe: @Sendable (String) -> Void
    let readPaused = DispatchSemaphore(value: 0)
    let resumeRead = DispatchSemaphore(value: 0)

    init(_ grant: OAuthGrant? = nil, observe: @escaping @Sendable (String) -> Void = { _ in }) {
        state = Mutex(State(data: grant.flatMap { try? JSONEncoder().encode($0) }))
        self.observe = observe
    }

    private func record(_ operation: String) {
        #expect(KeychainOAuthTokenStore.access.withLockIfAvailable { _ in true } == nil)
        observe(operation)
    }

    var adds: Int { state.withLock { $0.adds } }
    func pauseNextRead() { state.withLock { $0.pauseRead = true } }
    func removeOnNextUpdate() { state.withLock { $0.removeOnUpdate = true } }
    func setData(_ data: Data) { state.withLock { $0.data = data } }
    func failDeletes(_ fail: Bool) { state.withLock { $0.deleteFails = fail } }

    var backend: KeychainBackend {
        KeychainBackend(
            copy: { _ in
                self.record("copy")
                let (data, pause) = self.state.withLock { state in
                    defer { state.pauseRead = false }
                    return (state.data, state.pauseRead)
                }
                if pause {
                    self.readPaused.signal()
                    self.resumeRead.wait()
                }
                return data.map { (errSecSuccess, $0) } ?? (errSecItemNotFound, nil)
            },
            add: { attributes in
                self.record("add")
                return self.state.withLock { state in
                    state.adds += 1
                    guard state.data == nil else { return errSecDuplicateItem }
                    state.data = attributes[kSecValueData as String] as? Data
                    return errSecSuccess
                }
            },
            update: { _, attributes in
                self.record("update")
                return self.state.withLock { state in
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
                self.record("delete")
                return self.state.withLock { state in
                    if state.deleteFails { return errSecAuthFailed }
                    let existed = state.data != nil
                    state.data = nil
                    return existed ? errSecSuccess : errSecItemNotFound
                }
            }
        )
    }
}
