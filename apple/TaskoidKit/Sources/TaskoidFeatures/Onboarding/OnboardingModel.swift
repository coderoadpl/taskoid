import Foundation
import Observation
import TaskoidStore
import TaskoidSync
import TaskoidSystem

@MainActor
@Observable
public final class OnboardingModel {
    enum Phase: Equatable {
        case entry, checking, verified(WorkspaceConnection), failed(String)
    }

    var origin = "" {
        didSet {
            if oldValue != origin { resetVerification() }
        }
    }

    private(set) var phase: Phase = .entry
    private let discover: @Sendable (URL) async throws -> WorkspaceConnection
    private var verificationID = UUID()

    init(discover: @escaping @Sendable (URL) async throws -> WorkspaceConnection = { try await WorkspaceConnection.discover($0) }) {
        self.discover = discover
    }

    func resetVerification() {
        verificationID = UUID()
        phase = .entry
    }

    func verify() async {
        let id = UUID()
        verificationID = id
        phase = .checking
        do {
            let url = try WorkspaceConnection.validateOrigin(origin)
            let connection = try await discover(url)
            guard id == verificationID else { return }
            try Task.checkCancellation()
            guard connection.origin == url else { throw SyncError.scopeMismatch }
            phase = .verified(connection)
        } catch {
            guard id == verificationID else { return }
            phase = Task.isCancelled ? .entry : .failed(ConnectionFeedback.message(for: error))
        }
    }

    func pin(using save: (WorkspaceConnection) throws -> Void) {
        guard case let .verified(connection) = phase else { return }
        do {
            try save(connection)
        } catch {
            phase = .failed(ConnectionFeedback.message(for: error))
        }
    }
}

@MainActor
@Observable
public final class MacWorkspaceModel {
    static let key = "taskoid.workspace.connection.v1"

    public let onboarding: OnboardingModel
    public let deepLinkRouter = DeepLinkRouter()
    public private(set) var linkedCapture: LinkedCapture?
    public private(set) var portfolio: PortfolioModel?
    public private(set) var tasks: MacTasksModel?
    public private(set) var startupError: String?
    public private(set) var signOutInProgress = false
    public private(set) var signOutError: String?
    public var connectionSettingsPresented = false
    private var connection: WorkspaceConnection?
    private let defaults: UserDefaults
    public private(set) var quickAdd: QuickAddModel?
    private let makeWorkspace: (WorkspaceConnection) throws -> (PortfolioRepository, WorkspaceRepository?, ReminderScheduler?)
    private let monitorQuickAdd: Bool

    public convenience init(defaults: UserDefaults = .standard, appGroup: String? = nil, localReminders: Bool = false,
                            widgetsChanged: @escaping @Sendable () async -> Void = {}) {
        let session = UUID()
        let center = localReminders ? UserNotificationCenterClient() : nil
        self.init(defaults: defaults, onboarding: OnboardingModel(), monitorQuickAdd: true, assemble: { connection in
            var scheduler: ReminderScheduler?
            let (portfolio, tasks) = try WorkspaceRepository.live(
                connection: connection, sessionID: session, appGroup: appGroup,
                makeEffects: { store in
                    scheduler = center.map { ReminderScheduler(store: store, center: $0) }
                    return scheduler?.syncEffects() ?? .init()
                }, widgetsChanged: widgetsChanged
            )
            return (portfolio, tasks, scheduler)
        })
    }

    convenience init(defaults: UserDefaults, onboarding: OnboardingModel, makeRepository: @escaping (WorkspaceConnection) throws -> PortfolioRepository) {
        self.init(defaults: defaults, onboarding: onboarding, makeWorkspace: { (try makeRepository($0), nil) })
    }

    convenience init(
        defaults: UserDefaults, onboarding: OnboardingModel,
        makeWorkspace: @escaping (WorkspaceConnection) throws -> (PortfolioRepository, WorkspaceRepository?)
    ) {
        self.init(defaults: defaults, onboarding: onboarding, monitorQuickAdd: false, assemble: { connection in
            let (portfolio, tasks) = try makeWorkspace(connection)
            return (portfolio, tasks, nil)
        })
    }

    init(defaults: UserDefaults, onboarding: OnboardingModel, monitorQuickAdd: Bool,
         assemble: @escaping (WorkspaceConnection) throws -> (PortfolioRepository, WorkspaceRepository?, ReminderScheduler?)) {
        self.defaults = defaults
        self.onboarding = onboarding
        self.makeWorkspace = assemble
        self.monitorQuickAdd = monitorQuickAdd
        if let stored = defaults.data(forKey: Self.key) {
            do {
                let connection = try JSONDecoder().decode(WorkspaceConnection.self, from: stored)
                onboarding.origin = connection.origin.absoluteString
                try install(connection, persist: false)
            } catch {
                startupError = ConnectionFeedback.message(for: error)
            }
        }
    }

    public var workspaceName: String? { connection?.name }
    public var workspaceSlug: String? { connection?.slug }
    public var originAddress: String? { connection?.origin.absoluteString }
    package var reminderStoreKey: StoreKey? { connection?.identity.key }

    public func dismissLinkedCapture() { linkedCapture = nil }

    public func refreshIfConnected() async throws -> Bool {
        guard !signOutInProgress, signOutError == nil, let tasks else { return false }
        return try await tasks.repository.engine.refreshInBackground()
    }

    @discardableResult
    public func receiveDeepLink(_ url: URL, formPresented: Bool = false) -> Task<Void, Never>? {
        let expectedTasks = tasks
        return receiveDeepLink(url, formPresented: formPresented) { [weak self] link in
            guard let self, let tasks, let portfolio else { throw DeepLinkRouter.NavigationError.connectWorkspace }
            guard tasks === expectedTasks else { throw CancellationError() }
            try await tasks.openDeepLink(link, portfolio: portfolio)
            try Task.checkCancellation()
            guard self.tasks === tasks else { throw CancellationError() }
        }
    }

    func receiveDeepLink(_ url: URL, formPresented: Bool,
                         navigate: @escaping @MainActor (DeepLink) async throws -> Void) -> Task<Void, Never>? {
        guard !signOutInProgress, signOutError == nil else { return nil }
        return deepLinkRouter.receive(url) { [weak self] link in
            guard let self else { throw CancellationError() }
            if case .add(let capture) = link {
                guard !formPresented, !connectionSettingsPresented, linkedCapture == nil, tasks?.showsSheet != true else {
                    throw DeepLinkRouter.NavigationError.formOpen
                }
                linkedCapture = LinkedCapture(fields: capture, workspace: connection?.identity)
                return
            }
            try await navigate(link)
            try Task.checkCancellation()
            dismissLinkedCapture()
        }
    }

    func disconnect() async -> Bool {
        guard !signOutInProgress else { return false }
        signOutInProgress = true
        signOutError = nil
        defer { signOutInProgress = false }

        deepLinkRouter.cancelNavigation()
        if let notice = deepLinkRouter.notice { deepLinkRouter.dismiss(notice) }
        dismissLinkedCapture()
        onboarding.resetVerification()
        portfolio?.stopForSignOut()
        quickAdd?.stop()
        quickAdd = nil
        await tasks?.stopForSignOut()
        do {
            try await tasks?.repository.purgeForSignOut()
        } catch {
            await tasks?.reminders?.purgeCachedContent()
            signOutError = "Taskoid could not clear its offline data. Try signing out again."
            return false
        }
        await tasks?.reminders?.purgeCachedContent()
        defaults.removeObject(forKey: Self.key)
        connection = nil
        portfolio = nil
        tasks = nil
        startupError = nil
        onboarding.origin = ""
        return true
    }

    func submitLinkedCapture(_ capture: LinkedCapture, input: LinkedCaptureInput) async throws {
        func isCurrent() -> Bool {
            guard let boundWorkspace = capture.workspace else { return false }
            return boundWorkspace == connection?.identity && linkedCapture?.id == capture.id
        }
        guard let tasks, isCurrent() else { throw CancellationError() }
        try await tasks.submitLinkedCapture(input) { self.tasks === tasks && isCurrent() }
        if isCurrent() { dismissLinkedCapture() }
    }

    public func prepareOnboarding() {
        onboarding.origin = originAddress ?? onboarding.origin
        onboarding.resetVerification()
    }

    func pinWorkspace() {
        onboarding.pin { try install($0, persist: true) }
    }

    func install(_ pinned: WorkspaceConnection, persist: Bool, now: @escaping @Sendable () -> Date = { .now }) throws {
        guard !signOutInProgress, signOutError == nil else { throw SyncError.busy }
        let (repository, taskRepository, scheduler) = try makeWorkspace(pinned)
        if persist { defaults.set(try JSONEncoder().encode(pinned), forKey: Self.key) }
        if connection != pinned {
            deepLinkRouter.cancelNavigation()
            dismissLinkedCapture()
        }
        let timeline = PortfolioModel(repository: repository, timezone: pinned.timezone, weekStart: pinned.weekStart, now: now)
        portfolio = timeline
        tasks?.repository.deselectWidgets()
        taskRepository?.selectWidgets()
        tasks = taskRepository.map { repository in
            MacTasksModel(repository: repository, timezone: pinned.timezone, now: now, reminders: scheduler, onRevoked: { @MainActor [weak timeline] in
                timeline?.clearRevokedData()
                timeline?.refresh()
            })
        }
        let draft = connection?.identity == pinned.identity ? quickAdd?.text : nil
        quickAdd?.stop()
        quickAdd = taskRepository.map { QuickAddModel(engine: $0.engine, now: now) }
        if let draft { quickAdd?.text = draft }
        if monitorQuickAdd { quickAdd?.start() }
        connection = pinned
        startupError = nil
    }
}

#if DEBUG
extension MacWorkspaceModel {
    public static func uiTestFixture(environment: [String: String], defaults: UserDefaults) throws -> MacWorkspaceModel {
        try makeUITestFixture(environment: environment, defaults: defaults).workspace
    }

    public static func iosWorkspaceTestFixture(environment: [String: String], offline: Bool) async throws -> MacWorkspaceModel {
        guard let defaults = UserDefaults(suiteName: "taskoid-ios-workspace-\(UUID())") else { throw SyncError.invalidCommand }
        let (workspace, transport) = try makeUITestFixture(environment: environment, defaults: defaults)
        guard let tasks = workspace.tasks else { throw SyncError.invalidCommand }
        try await tasks.repository.synchronize(poll: false)
        if offline { await transport.goOffline() }
        await tasks.reload()
        return workspace
    }

    private static func makeUITestFixture(environment: [String: String], defaults: UserDefaults) throws
        -> (workspace: MacWorkspaceModel, transport: WorkspaceUITestTransport) {
        let id = UUID().uuidString
        guard let origin = URL(string: "https://taskoid.example.test"),
              let snapshot = environment["TASKOID_TEST_SNAPSHOT"],
              let conflict = environment["TASKOID_TEST_CONFLICT"],
              let overview = environment["TASKOID_TEST_OVERVIEW"] else { throw SyncError.invalidCommand }
        let pinned = WorkspaceConnection(origin: origin, principalID: "test-owner", workspaceID: "test-workspace",
                                         slug: "ui-tests", name: "Test workspace", timezone: "UTC", weekStart: 1)
        let folder = FileManager.default.temporaryDirectory.appending(component: "taskoid-ui-test-\(id)")
        let path = folder.appending(component: "store.sqlite")
        let store = try GRDBTaskoidStore.open(at: path, identity: pinned.identity)
        let transport = try WorkspaceUITestTransport(scope: pinned.identity, snapshot: Data(snapshot.utf8),
                                                     afterConflict: Data(conflict.utf8), overview: Data(overview.utf8))
        let now: @Sendable () -> Date = { Date(timeIntervalSince1970: 1_767_312_000) }
        let model = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(discover: { _ in pinned })) { _ in
            try (PortfolioRepository(store: store, transport: transport),
                 WorkspaceRepository(store: store, transport: transport, timezone: pinned.timezone, clock: .init(now: now)))
        }
        try model.install(pinned, persist: false, now: now)
        return (model, transport)
    }
}
#endif

enum ConnectionFeedback {
    static func message(for error: any Error) -> String {
        guard let error = error as? SyncError else { return "Taskoid could not open or update its local data." }
        switch error {
        case .invalidOrigin: return "Enter a server origin, without credentials, a path, or a query."
        case .httpsRequired: return "Use an HTTPS origin. Debug builds allow HTTP only on loopback."
        case .network, .problem(.unavailable): return "The server is unreachable. Check your Tailscale connection and the server address."
        case .problem(.tailnetIdentityUnavailable): return "The server could not verify your Tailscale identity. Try again when the service is available."
        case .accessLost, .scopeMismatch, .httpDenial, .problem(.unauthorized), .problem(.authRequired), .problem(.forbidden),
             .problem(.insufficientScope), .problem(.workspaceNotFound):
            return "The server did not grant access to this workspace. Check the Tailscale owner and pinned connection."
        case .busy: return "This task has a change waiting to sync."
        case .superseded: return "Workspace access changed during the request. Refresh to try again."
        default: return "Taskoid could not read this data from the server. Try again."
        }
    }
}
