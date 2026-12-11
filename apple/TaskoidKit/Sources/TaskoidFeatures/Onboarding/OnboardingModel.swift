import Foundation
import Observation
import TaskoidSync
#if DEBUG && os(macOS)
import TaskoidStore
#endif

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
    public private(set) var portfolio: PortfolioModel?
    public private(set) var tasks: MacTasksModel?
    public private(set) var startupError: String?
    private var connection: WorkspaceConnection?
    private let defaults: UserDefaults
    private let makeRepository: (WorkspaceConnection) throws -> PortfolioRepository
    private let makeTaskRepository: (WorkspaceConnection) throws -> WorkspaceRepository?

    public convenience init(defaults: UserDefaults = .standard) {
        let session = UUID()
        let group = "group.pl.coderoad.taskoid"
        self.init(defaults: defaults, onboarding: OnboardingModel(), makeTaskRepository: { connection in
            try WorkspaceRepository.live(connection: connection, sessionID: session, appGroup: group)
        }) { connection in
            try PortfolioRepository.live(connection: connection, sessionID: session, appGroup: group)
        }
    }

    init(
        defaults: UserDefaults, onboarding: OnboardingModel,
        makeTaskRepository: @escaping (WorkspaceConnection) throws -> WorkspaceRepository? = { _ in nil },
        makeRepository: @escaping (WorkspaceConnection) throws -> PortfolioRepository
    ) {
        self.defaults = defaults
        self.onboarding = onboarding
        self.makeRepository = makeRepository
        self.makeTaskRepository = makeTaskRepository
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

    public func prepareOnboarding() {
        onboarding.origin = originAddress ?? onboarding.origin
        onboarding.resetVerification()
    }

    func pinWorkspace() {
        onboarding.pin { try install($0, persist: true) }
    }

    private func install(_ pinned: WorkspaceConnection, persist: Bool, now: @escaping @Sendable () -> Date = { .now }) throws {
        let repository = try makeRepository(pinned)
        let taskRepository = try makeTaskRepository(pinned)
        if persist { defaults.set(try JSONEncoder().encode(pinned), forKey: Self.key) }
        let timeline = PortfolioModel(repository: repository, timezone: pinned.timezone, weekStart: pinned.weekStart)
        portfolio = timeline
        tasks = taskRepository.map { repository in
            MacTasksModel(repository: repository, timezone: pinned.timezone, now: now, onRevoked: { @MainActor [weak timeline] in
                timeline?.clearRevokedData()
                timeline?.refresh()
            })
        }
        connection = pinned
        startupError = nil
    }
}

#if DEBUG && os(macOS)
extension MacWorkspaceModel {
    public static func uiTestFixture(environment: [String: String]) throws -> MacWorkspaceModel {
        let id = UUID().uuidString
        guard let origin = URL(string: "https://taskoid.example.test"),
              let defaults = UserDefaults(suiteName: "taskoid.ui-test.\(id)"),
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
        let model = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(discover: { _ in pinned }),
                                      makeTaskRepository: { _ in
            try WorkspaceRepository(store: store, transport: transport, timezone: pinned.timezone, clock: .init(now: now))
        }) { _ in
            try PortfolioRepository(store: store, transport: transport)
        }
        try model.install(pinned, persist: false, now: now)
        return model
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
        case .superseded: return "Workspace access changed during the request. Refresh to try again."
        default: return "Taskoid could not read this data from the server. Try again."
        }
    }
}
