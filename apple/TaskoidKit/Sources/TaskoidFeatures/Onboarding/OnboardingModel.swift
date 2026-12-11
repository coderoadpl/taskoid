import Foundation
import Observation
import TaskoidSync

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
    public private(set) var startupError: String?
    private var connection: WorkspaceConnection?
    private let defaults: UserDefaults
    public private(set) var quickAdd: QuickAddModel?
    private let makeWorkspace: (WorkspaceConnection) throws -> (PortfolioRepository, SyncEngine?)

    public convenience init(defaults: UserDefaults = .standard) {
        let session = UUID()
        self.init(defaults: defaults, onboarding: OnboardingModel(), makeWorkspace: { connection in
            let (portfolio, sync) = try PortfolioRepository.liveWorkspace(
                connection: connection, sessionID: session, appGroup: "group.pl.coderoad.taskoid"
            )
            return (portfolio, sync)
        })
    }

    convenience init(defaults: UserDefaults, onboarding: OnboardingModel, makeRepository: @escaping (WorkspaceConnection) throws -> PortfolioRepository) {
        self.init(defaults: defaults, onboarding: onboarding, makeWorkspace: { (try makeRepository($0), nil) })
    }

    private init(defaults: UserDefaults, onboarding: OnboardingModel,
                 makeWorkspace: @escaping (WorkspaceConnection) throws -> (PortfolioRepository, SyncEngine?)) {
        self.defaults = defaults
        self.onboarding = onboarding
        self.makeWorkspace = makeWorkspace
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

    private func install(_ pinned: WorkspaceConnection, persist: Bool) throws {
        let (repository, sync) = try makeWorkspace(pinned)
        if persist { defaults.set(try JSONEncoder().encode(pinned), forKey: Self.key) }
        portfolio = PortfolioModel(repository: repository, timezone: pinned.timezone, weekStart: pinned.weekStart)
        let draft = connection?.identity == pinned.identity ? quickAdd?.text : nil
        quickAdd?.stop()
        quickAdd = sync.map { QuickAddModel(engine: $0) }
        if let draft { quickAdd?.text = draft }
        quickAdd?.start()
        connection = pinned
        startupError = nil
    }
}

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
