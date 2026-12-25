import Foundation
import Synchronization
import TaskoidStore
import TaskoidSync
@testable import TaskoidSystem
import Testing
@testable import TaskoidFeatures

@MainActor
final class WorkspaceSession {
    let defaults: UserDefaults
    let center = InMemoryNotificationCenterClient(status: .authorized)
    let grants = GrantStore()
    let server: GrantServer
    private(set) var workspace: MacWorkspaceModel
    private let suite: String
    private let authorization: WorkspaceAuthorization?
    private let signOuts = Mutex<[SignOut]>([])
    private let next = Mutex<WorkspaceConnection?>(nil)
    private let offer = Mutex<Offer?>(nil)
    private var stores: [GRDBTaskoidStore] = []
    private let fixtures: [WorkspaceFixture]
    private let opening: @MainActor (StoreIdentity) throws -> Void

    private struct Offer {
        let connection: WorkspaceConnection
        let grant: OAuthGrant
    }

    private struct SignOut {
        let origin: URL
        let saved: StoreIdentity?
    }

    var activeStore: ActiveStoreKey { ActiveStoreKey(suiteName: suite) }
    var signedOut: [URL] { signOuts.withLock { $0.map(\.origin) } }
    var savedAtSignOut: [StoreIdentity?] { signOuts.withLock { $0.map(\.saved) } }

    init(_ fixtures: [WorkspaceFixture], authorization: WorkspaceAuthorization? = nil,
         opening: @escaping @MainActor (StoreIdentity) throws -> Void = { _ in }) throws {
        let suite = "taskoid-session-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        self.suite = suite
        self.defaults = defaults
        self.authorization = authorization
        self.fixtures = fixtures
        self.opening = opening
        let key = MacWorkspaceModel.key
        server = GrantServer { Self.savedIdentity(suite, key) }
        workspace = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(), monitorQuickAdd: false,
                                      assemble: { _, _ in throw CancellationError() })
        relaunch()
    }

    func relaunch() {
        let (grants, server, suite, key) = (grants, server, suite, MacWorkspaceModel.key)
        let onboarding = OnboardingModel(
            discover: { [unowned self] _ in
                guard let connection = next.withLock({ $0 }) else { throw SyncError.httpDenial(status: 401) }
                return connection
            },
            probeOAuth: { [unowned self] _ in
                offer.withLock { $0 }.map { .available($0.grant.endpoints) } ?? .dormant
            },
            signInOAuth: { [unowned self] _, _, credentials in
                let offer = try #require(offer.withLock { $0 })
                try credentials.save(offer.grant)
                return offer.connection
            },
            stageCredentials: { .staged(keychain: grants, http: server.http) }
        )
        workspace = makeWorkspace(onboarding, signOutCredentials: { [unowned self] connection in
            let saved = Self.savedIdentity(suite, key)
            signOuts.withLock { $0.append(SignOut(origin: connection.origin, saved: saved)) }
            await OAuthSession.signOut(origin: connection.origin, store: grants, http: server.http)
        })
    }

    func signIn(to fixture: WorkspaceFixture, receiving grant: OAuthGrant) async throws {
        let connection = try connection(for: fixture)
        next.withLock { $0 = nil }
        offer.withLock { $0 = Offer(connection: connection, grant: grant) }
        workspace.onboarding.origin = connection.origin.absoluteString
        await workspace.onboarding.verify()
        await workspace.onboarding.signIn { $0 }
        #expect(workspace.onboarding.phase == .verified(connection))
    }

    private func makeWorkspace(_ onboarding: OnboardingModel,
                               signOutCredentials: @escaping @Sendable (WorkspaceConnection) async -> Void) -> MacWorkspaceModel {
        let (grants, server) = (grants, server)
        return MacWorkspaceModel(
            defaults: defaults, onboarding: onboarding, monitorQuickAdd: false, signOutCredentials: signOutCredentials,
            liveCredentials: { .live(keychain: grants, http: server.http) },
            traces: WorkspaceTraces(center: center, activeStore: activeStore, widgetsInvalidated: nil),
            assemble: { [unowned self] connection, _ in try open(connection) }
        )
    }

    private func open(_ connection: WorkspaceConnection) throws -> MacWorkspaceModel.Prepared {
        try opening(connection.identity)
        let fixture = try #require(fixtures.first { $0.store.identity == connection.identity })
        let store = try GRDBTaskoidStore.open(at: fixture.folder.appending(component: "store.sqlite"), identity: connection.identity,
                                              options: .init(observesSuspensionNotifications: false))
        stores.append(store)
        let repository = try WorkspaceRepository(store: store, transport: fixture.transport, timezone: "Europe/Warsaw",
                                                 clock: .init { WorkspaceFixture.now }, activeStore: activeStore)
        return try (PortfolioRepository(store: store, transport: fixture.transport), repository,
                    ReminderScheduler(store: store, center: center, now: { WorkspaceFixture.now }))
    }

    func start(_ fixture: WorkspaceFixture) async throws {
        try await workspace.install(connection(for: fixture), persist: true, now: { WorkspaceFixture.now })
    }

    func sync() async throws { await (try #require(workspace.tasks)).synchronize(waitForCurrent: true) }

    func closeLiveStore() throws { try #require(stores.last).close() }

    func leaveReminderAndWidgets(of fixture: WorkspaceFixture) async throws {
        try await fixture.repository.synchronize(poll: false)
        let task = try #require(try await fixture.store.workspaceProjection().tasks.first { $0.id == "a" })
        let key = fixture.store.identity.key
        let reminder = try #require(ReminderPlanner.notification(
            for: task, redact: false, namespace: ReminderNamespace(storeKey: key),
            fireAt: WorkspaceFixture.now.addingTimeInterval(3600), zone: .gmt, snoozed: false
        ))
        try await center.add(reminder)
        activeStore.activate(key)
    }

    func pendingReminders() async -> [String] { await center.pendingNotificationRequests().map(\.identifier) }

    func restore(_ fixture: WorkspaceFixture) throws { restore(try JSONEncoder().encode(connection(for: fixture))) }

    func restore(_ saved: Data) {
        defaults.set(saved, forKey: MacWorkspaceModel.key)
        relaunch()
    }

    func verify(_ fixture: WorkspaceFixture) async throws {
        let connection = try connection(for: fixture)
        next.withLock { $0 = connection }
        workspace.onboarding.origin = connection.origin.absoluteString
        await workspace.onboarding.verify()
        #expect(workspace.onboarding.phase == .verified(connection))
    }

    func pin(_ fixture: WorkspaceFixture) async throws {
        try await verify(fixture)
        await workspace.pinWorkspace()
    }

    func savedConnection() throws -> WorkspaceConnection? {
        try defaults.data(forKey: MacWorkspaceModel.key).map { try JSONDecoder().decode(WorkspaceConnection.self, from: $0) }
    }

    func cleanup() {
        for store in stores { try? store.close() }
        defaults.removePersistentDomain(forName: suite)
    }

    func connection(for fixture: WorkspaceFixture) throws -> WorkspaceConnection {
        let identity = fixture.store.identity
        return WorkspaceConnection(origin: try #require(URL(string: identity.origin)), principalID: identity.principalId,
                                   workspaceID: identity.workspaceId, slug: identity.workspaceId, name: "Fixture", timezone: "UTC",
                                   weekStart: 1, authorization: authorization)
    }

    private nonisolated static func savedIdentity(_ suite: String, _ key: String) -> StoreIdentity? {
        UserDefaults(suiteName: suite)?.data(forKey: key)
            .flatMap { try? JSONDecoder().decode(WorkspaceConnection.self, from: $0) }?.identity
    }
}

final class GrantStore: OAuthTokenStore {
    private let grants = Mutex<[URL: OAuthGrant]>([:])

    subscript(_ issuer: URL) -> OAuthGrant? { grants.withLock { $0[issuer] } }

    func load(issuer: URL) throws -> OAuthGrant? { self[issuer] }
    func save(_ grant: OAuthGrant) throws { grants.withLock { $0[grant.endpoints.issuer] = grant } }
    func delete(issuer: URL) throws { grants.withLock { _ = $0.removeValue(forKey: issuer) } }
}

final class GrantServer: Sendable {
    private let log = Mutex<[(token: String, saved: StoreIdentity?)]>([])
    private let saved: @Sendable () -> StoreIdentity?

    init(saved: @escaping @Sendable () -> StoreIdentity?) { self.saved = saved }

    var revoked: [String] { log.withLock { $0.map(\.token) } }
    var savedAtRevocation: [StoreIdentity?] { log.withLock { $0.map(\.saved) } }

    var http: OAuthHTTP {
        OAuthHTTP { request in
            let url = try #require(request.url)
            #expect(url.path() == "/oauth/revoke")
            let form = URLComponents(string: "?" + String(decoding: request.httpBody ?? Data(), as: UTF8.self))
            let token = try #require(form?.queryItems?.first { $0.name == "token" }?.value)
            let saved = self.saved()
            self.log.withLock { $0.append((token, saved)) }
            return (Data("{}".utf8), try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)))
        }
    }
}
