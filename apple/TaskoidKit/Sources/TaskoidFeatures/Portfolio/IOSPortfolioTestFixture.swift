#if DEBUG && os(iOS)
import Foundation
import TaskoidStore
import TaskoidSync

extension MacWorkspaceModel {
    public static let portfolioFixtureEpicID = "epc_01arz3ndektsv4rrffq69g5fav"

    public static func iosPortfolioTestFixture(offline: Bool) async throws -> MacWorkspaceModel {
        let suite = "taskoid-ios-portfolio-\(UUID())"
        guard let defaults = UserDefaults(suiteName: suite), let origin = URL(string: "https://taskoid.example.test") else {
            throw SyncError.invalidCommand
        }
        let connection = WorkspaceConnection(origin: origin, principalID: "test-owner", workspaceID: "test-workspace",
                                             slug: "ui-tests", name: "Portfolio test", timezone: "UTC", weekStart: 1)
        let directory = FileManager.default.temporaryDirectory.appending(path: suite)
        let store = try GRDBTaskoidStore.open(at: directory.appending(path: "portfolio.sqlite"), identity: connection.identity)
        let transport = IOSPortfolioTestTransport(scope: connection.identity, epicID: portfolioFixtureEpicID)
        let repository = try PortfolioRepository(store: store, transport: transport)
        let now: @Sendable () -> Date = { Date(timeIntervalSince1970: 1_767_916_800) }
        if offline {
            let warmup = PortfolioModel(repository: repository, timezone: connection.timezone, weekStart: connection.weekStart, now: now)
            await warmup.load()
            guard warmup.state == .synced else { throw SyncError.invalidCommand }
            await transport.goOffline()
        }
        let workspace = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(discover: { _ in connection })) { _ in repository }
        try await workspace.install(connection, persist: false, now: now)
        return workspace
    }
}

private actor IOSPortfolioTestTransport: PortfolioReadTransport {
    let scope: StoreIdentity
    let epicID: String
    private var offline = false
    private let title = "Prepare the late January release and verify all deployment checks for the next production rollout"

    init(scope: StoreIdentity, epicID: String) {
        self.scope = scope
        self.epicID = epicID
    }

    func goOffline() { offline = true }

    func verifyScope() throws -> VerifiedScope {
        if offline { throw SyncError.network }
        return .init(identity: scope, workspaceSlug: "ui-tests", timezone: "UTC", inboxProjectId: "inbox")
    }

    func readPortfolio(_ days: PortfolioDays) -> PortfolioData {
        .init(timezone: "UTC", groups: [.init(id: "project", key: "REL",
            name: "Native application release and deployment quality programme for the next production rollout", bars: [
                .init(epicID: epicID, ref: "E-1", name: title, start: "2026-01-03", end: "2026-01-25",
                      endSource: "projected", percent: 40, blocked: true, ticks: []),
            ])])
    }

    func epicSummary(id: String) throws -> EpicSummary {
        guard id == epicID else { throw SyncError.problem(.notFound) }
        return .init(name: title, ref: "E-1", description: "", state: "active", percent: 40, completed: 2, total: 5)
    }

    func epicTasks(epicID: String, cursor: String?) -> PortfolioPage<EpicTask> {
        .init(items: [], nextCursor: nil)
    }

    func epicWorkLogs(epicID: String, cursor: String?) -> PortfolioPage<EpicWorkLog> {
        .init(items: [.init(id: "work-log", title: "Verification", host: "fixture", agentKind: "t3-code", state: "completed",
                           timestamp: Date(timeIntervalSince1970: 1_767_916_800),
                           action: .url("https://app.t3.codes/threads/test-env/test-thread"))], nextCursor: nil)
    }
}
#endif
