import Foundation
import Synchronization
import TaskoidAPI
import TaskoidStore
import TaskoidSync
@testable import TaskoidSystem
import Testing
import UserNotifications
@testable import TaskoidFeatures

@MainActor
final class WorkspaceSession {
    let defaults: UserDefaults
    let center = InMemoryNotificationCenterClient(status: .authorized)
    let grants = GrantStore()
    let server: GrantServer
    let steps = SignOutSteps()
    private(set) var workspace: MacWorkspaceModel
    let suite: String
    private let authorization: WorkspaceAuthorization?
    private let signOuts = Mutex<[SignOut]>([])
    private let next = Mutex<WorkspaceConnection?>(nil)
    private let offer = Mutex<Offer?>(nil)
    private var stores: [GRDBTaskoidStore] = []
    private let fixtures: [WorkspaceFixture]
    private let opening: @MainActor (StoreIdentity) throws -> Void
    private let issued = Mutex(0)
    private let reloads = Counter()
    private let purgeHook = Mutex<(@Sendable () async -> Void)?>(nil)
    private let unsentChangesHook = Mutex<(@Sendable () async -> Void)?>(nil)
    var folders: [StoreIdentity: URL] = [:]
    var assembling: (@MainActor (WorkspaceConnection, ConnectionCredentials) async throws -> MacWorkspaceModel.Prepared?)?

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

    var widgetReloads: Int { reloads.value }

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
            await steps.reach()
            await OAuthSession.signOut(origin: connection.origin, grantID: connection.grantID, store: grants, http: server.http)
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
            traces: WorkspaceTraces(center: SteppedCenter(base: center, steps: steps), activeStore: activeStore, widgetsInvalidated: { [unowned self] in
                reloads.increment()
                await steps.reach()
            }),
            readUnsyncedChanges: { [unowned self] repository in
                await unsentChangesHook.withLock { $0.take() }?()
                return try await repository.engine.unsyncedChanges()
            },
            assemble: { [unowned self] connection, credentials in
                if let prepared = try await assembling?(connection, credentials) { return prepared }
                return try open(connection, credentials)
            }
        )
    }

    private func open(_ connection: WorkspaceConnection, _ credentials: ConnectionCredentials) throws -> MacWorkspaceModel.Prepared {
        try opening(connection.identity)
        let fixture = try #require(fixtures.first { $0.store.identity == connection.identity })
        let folder = folders[connection.identity] ?? fixture.folder
        let store = try GRDBTaskoidStore.open(at: folder.appending(component: "store.sqlite"), identity: connection.identity,
                                              options: .init(observesSuspensionNotifications: false))
        stores.append(store)
        let transport = AuthorizedTransport(stub: fixture.transport, receiptBinding: store.installID,
                                            authorizer: credentials.authorizer(for: connection))
        let repository = try WorkspaceRepository(store: store, transport: transport, timezone: "Europe/Warsaw",
                                                 clock: .init { WorkspaceFixture.now }, activeStore: activeStore,
                                                 effects: SyncEffects(widgetsInvalidated: { [unowned self] in
                                                     await purgeHook.withLock { $0.take() }?()
                                                     await steps.reach()
                                                 }))
        return try (PortfolioRepository(store: store, transport: transport), repository,
                    ReminderScheduler(store: store, center: SteppedCenter(base: center, steps: steps), now: { WorkspaceFixture.now }))
    }

    func start(_ fixture: WorkspaceFixture) async throws {
        try provideGrant(for: fixture)
        try await workspace.install(connection(for: fixture), persist: true, now: { WorkspaceFixture.now })
    }

    func onNextPurge(_ hook: @escaping @Sendable () async -> Void) { purgeHook.withLock { $0 = hook } }

    func onNextUnsentChangesCheck(_ hook: @escaping @Sendable () async -> Void) { unsentChangesHook.withLock { $0 = hook } }

    func sync() async throws { await (try #require(workspace.tasks)).synchronize(waitForCurrent: true) }

    func visibleTasks() async -> [String] {
        await workspace.tasks?.reload()
        return workspace.tasks?.contents?.tasks.map(\.id) ?? []
    }

    func closeLiveStore() throws { try #require(stores.last).close() }

    func leaveReminderAndWidgets(of fixture: WorkspaceFixture) async throws {
        try await fixture.repository.synchronize(poll: false)
        let tasks = try await fixture.store.workspaceProjection().tasks
        let key = fixture.store.identity.key
        func reminder(for id: String, after delay: TimeInterval, snoozed: Bool = false) throws -> ScheduledReminder {
            let task = try #require(tasks.first { $0.id == id })
            return try #require(ReminderPlanner.notification(
                for: task, redact: false, namespace: ReminderNamespace(storeKey: key),
                fireAt: WorkspaceFixture.now.addingTimeInterval(delay), zone: .gmt, snoozed: snoozed
            ))
        }
        try await center.add(reminder(for: "a", after: 3_600))
        try await center.add(reminder(for: "a", after: 7_200, snoozed: true))
        try await center.deliver(reminder(for: "b", after: -3_600))
        #expect(await reminders().count == 3)
        activeStore.activate(key)
    }

    func reminders() async -> [String] {
        await center.pendingNotificationRequests().map(\.identifier) + center.delivered
    }

    func restore(_ fixture: WorkspaceFixture) throws {
        try provideGrant(for: fixture)
        restore(try JSONEncoder().encode(connection(for: fixture)))
    }

    private func provideGrant(for fixture: WorkspaceFixture) throws {
        guard authorization == .oauth else { return }
        let grant = try nextGrant(for: fixture)
        if grants[grant.endpoints.issuer] == nil { try grants.save(grant) }
    }

    private func nextGrant(for fixture: WorkspaceFixture) throws -> OAuthGrant {
        let number = issued.withLock { $0 += 1; return $0 }
        return try OAuthGrant(endpoints: OAuthOnboardingTests.endpoints(origin: fixture.store.identity.origin),
                              accessToken: "issued-\(number)-access", refreshToken: "issued-\(number)-refresh",
                              expiresAt: .distantFuture, scope: "tasks:read")
    }

    func restore(_ saved: Data) {
        defaults.set(saved, forKey: MacWorkspaceModel.key)
        relaunch()
    }

    func verify(_ fixture: WorkspaceFixture) async throws {
        guard authorization == nil else { return try await signIn(to: fixture, receiving: nextGrant(for: fixture)) }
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
    @discardableResult
    func save(_ grant: OAuthGrant) throws -> OAuthGrant? { grants.withLock { $0.updateValue(grant, forKey: grant.endpoints.issuer) } }
    func updateExisting(_ grant: OAuthGrant) throws {
        try grants.withLock { grants in
            guard let saved = grants[grant.endpoints.issuer], saved.id == grant.id else { throw OAuthFailure.signInRequired }
            grants[grant.endpoints.issuer] = grant
        }
    }
    func delete(issuer: URL, grantID: UUID?) throws {
        grants.withLock { grants in
            guard let saved = grants[issuer], saved.id == grantID else { return }
            grants.removeValue(forKey: issuer)
        }
    }

    func delete(issuer: URL) throws { grants.withLock { _ = $0.removeValue(forKey: issuer) } }
}

final class GrantServer: Sendable {
    enum TokenReply: Sendable {
        case rotated(OAuthGrant), invalidGrant

        func response(for url: URL) throws -> (Data, HTTPURLResponse) {
            let (status, body): (Int, [String: Any]) = switch self {
            case .rotated(let grant):
                (200, ["access_token": grant.accessToken, "refresh_token": grant.refreshToken, "token_type": "Bearer", "expires_in": 3_600])
            case .invalidGrant: (400, ["error": "invalid_grant"])
            }
            return try (JSONSerialization.data(withJSONObject: body),
                        #require(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)))
        }
    }

    private let log = Mutex<[(token: String, saved: StoreIdentity?)]>([])
    private let refreshes = Mutex<[String]>([])
    private let reply = Mutex<TokenReply?>(nil)
    private let answered = Latch()
    private let saved: @Sendable () -> StoreIdentity?

    init(saved: @escaping @Sendable () -> StoreIdentity?) { self.saved = saved }

    var revoked: [String] { log.withLock { $0.map(\.token) } }
    var savedAtRevocation: [StoreIdentity?] { log.withLock { $0.map(\.saved) } }
    var refreshed: [String] { refreshes.withLock { $0 } }

    func answerRefreshes(with reply: TokenReply) {
        self.reply.withLock { $0 = reply }
        answered.open()
    }

    var http: OAuthHTTP {
        OAuthHTTP { request in
            let url = try #require(request.url)
            let form = URLComponents(string: "?" + String(decoding: request.httpBody ?? Data(), as: UTF8.self))
            func field(_ name: String) throws -> String { try #require(form?.queryItems?.first { $0.name == name }?.value) }
            if url.path() == "/oauth/token" {
                let token = try field("refresh_token")
                self.refreshes.withLock { $0.append(token) }
                await self.answered.wait()
                return try #require(self.reply.withLock { $0 }).response(for: url)
            }
            #expect(url.path() == "/oauth/revoke")
            let token = try field("token")
            let saved = self.saved()
            self.log.withLock { $0.append((token, saved)) }
            return (Data("{}".utf8), try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)))
        }
    }
}

final class SignOutSteps: Sendable {
    let latch = Latch()
    private let state = Mutex<(reached: Int, stop: Int)?>(nil)

    var reached: Int { state.withLock { $0?.reached ?? 0 } }

    func count(stoppingAt stop: Int = .max) { state.withLock { $0 = (0, stop) } }

    func reach() async {
        let stops = state.withLock { state in
            state?.reached += 1
            return state.map { $0.reached == $0.stop } ?? false
        }
        if stops { await latch.wait() }
    }
}

private struct SteppedCenter: NotificationCenterClient {
    let base: InMemoryNotificationCenterClient
    let steps: SignOutSteps

    func authorizationStatus() async -> UNAuthorizationStatus { await base.authorizationStatus() }
    func requestAuthorization() async throws -> Bool { await base.requestAuthorization() }
    func pendingNotificationRequests() async -> [PendingNotification] { await base.pendingNotificationRequests() }
    func add(_ reminder: ScheduledReminder) async throws { try await base.add(reminder) }
    func removePendingNotificationRequests(withIdentifiers identifiers: [String]) async {
        await base.removePendingNotificationRequests(withIdentifiers: identifiers)
        await steps.reach()
    }
    func removeDeliveredReminders(withPrefixes prefixes: [String]) async {
        await base.removeDeliveredReminders(withPrefixes: prefixes)
        await steps.reach()
    }
}

final class Counter: Sendable {
    private let count = Mutex(0)

    var value: Int { count.withLock { $0 } }

    func increment() { count.withLock { $0 += 1 } }
}

final class Latch: Sendable {
    private let state = Mutex<(open: Bool, waiting: [CheckedContinuation<Void, Never>])>((false, []))

    var isAwaited: Bool { state.withLock { !$0.waiting.isEmpty } }
    var isOpen: Bool { state.withLock { $0.open } }

    func wait() async {
        await withCheckedContinuation { continuation in
            let open = state.withLock { state in
                if !state.open { state.waiting.append(continuation) }
                return state.open
            }
            if open { continuation.resume() }
        }
    }

    func open() {
        let waiting = state.withLock { state in
            defer { state = (true, []) }
            return state.waiting
        }
        for continuation in waiting { continuation.resume() }
    }
}

@MainActor
func eventually(_ condition: () -> Bool) async throws {
    for _ in 0..<5_000 where !condition() { try await Task.sleep(for: .milliseconds(1)) }
    try #require(condition())
}

private struct AuthorizedTransport: WorkspaceReadTransport, PortfolioReadTransport {
    let stub: WorkspaceStub
    let receiptBinding: String
    let authorizer: (any TaskoidBearerAuthorizer)?

    var scope: StoreIdentity { stub.scope }

    private func authorized() async throws -> WorkspaceStub {
        do {
            _ = try await authorizer?.accessToken()
        } catch {
            throw SyncError.signInRequired
        }
        return stub
    }

    func verifyScope() async throws -> VerifiedScope { try await authorized().verifyScope() }
    func hasChanges(since: String) async throws -> Bool { try await authorized().hasChanges(since: since) }
    func snapshot() async throws -> SyncSnapshot { try await authorized().snapshot() }
    func overview() async throws -> SyncOverview { try await authorized().overview() }
    func portfolio(_ query: PortfolioQuery) async throws -> SyncPortfolio { try await authorized().portfolio(query) }
    func previewQuick(_ request: QuickRequest) async throws -> QuickPreview { try await authorized().previewQuick(request) }
    func send(_ command: SyncCommand, idempotencyKey: String) async throws -> SyncReceipt {
        try await authorized().send(command, idempotencyKey: idempotencyKey)
    }
    func workLog(id: String) async throws -> EpicWorkLog { try await authorized().workLog(id: id) }
    func taskWorkLogs(taskID: String, cursor: String?) async throws -> PortfolioPage<EpicWorkLog> {
        try await authorized().taskWorkLogs(taskID: taskID, cursor: cursor)
    }
    func readPortfolio(_ days: PortfolioDays) async throws -> PortfolioData { try await authorized().readPortfolio(days) }
    func epicSummary(id: String) async throws -> EpicSummary { try await authorized().epicSummary(id: id) }
    func epicTasks(epicID: String, cursor: String?) async throws -> PortfolioPage<EpicTask> {
        try await authorized().epicTasks(epicID: epicID, cursor: cursor)
    }
    func epicWorkLogs(epicID: String, cursor: String?) async throws -> PortfolioPage<EpicWorkLog> {
        try await authorized().epicWorkLogs(epicID: epicID, cursor: cursor)
    }
}
