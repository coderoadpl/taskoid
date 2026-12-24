import Foundation
import Testing
@testable import TaskoidFeatures
@testable import TaskoidSync

@MainActor
struct OverviewNavigationTests {
    @Test func epicRowOpensItsInspectorInTheMacPortfolio() async throws {
        let (fixture, workspace) = try await connectedWorkspace()
        defer { fixture.cleanup() }
        let tasks = try #require(workspace.tasks)
        let portfolio = try #require(workspace.portfolio)
        tasks.destination = .overview
        let epic = try #require(tasks.overview?.epics.first)

        workspace.showEpic(epic.id)
        #expect(tasks.destination == .portfolio)
        #expect(portfolio.selectedID == "epic" && portfolio.showsInspector)
        #expect(!tasks.showsSheet)
    }

    @Test func epicRowOpensItsInspectorInTheIOSPortfolioTab() async throws {
        let (fixture, workspace) = try await connectedWorkspace()
        defer { fixture.cleanup() }
        let navigation = IOSWorkspaceNavigation(workspace: workspace)
        let portfolio = try #require(workspace.portfolio)
        navigation.select(.overview)

        navigation.showEpic("epic")
        #expect(navigation.tab == .portfolio && workspace.tasks?.destination == .portfolio)
        #expect(portfolio.selectedID == "epic" && portfolio.showsInspector)

        navigation.select(.overview)
        #expect(!portfolio.showsInspector)
        navigation.showEpic("epic")
        #expect(navigation.tab == .portfolio && portfolio.showsInspector)
    }

    @Test func workLogRowsOpenTheirDetailOverTheOverview() async throws {
        let (fixture, workspace) = try await connectedWorkspace()
        defer { fixture.cleanup() }
        let tasks = try #require(workspace.tasks)
        tasks.destination = .overview
        let overview = try #require(tasks.overview)
        let rows = overview.activeWorkLogs + overview.unroutedWorkLogs
        #expect(rows.map(\.id) == ["active-log", "unrouted-log"])

        for row in rows {
            tasks.inspectWorkLog(row.id)
            #expect(tasks.sheet?.id == "worklog-\(row.id)")
            #expect(tasks.destination == .overview)
            tasks.dismissSheet()
        }
    }

    @Test func revokedWorkspaceIgnoresOverviewRows() async throws {
        let (fixture, workspace) = try await connectedWorkspace()
        defer { fixture.cleanup() }
        let navigation = IOSWorkspaceNavigation(workspace: workspace)
        let tasks = try #require(workspace.tasks)
        navigation.select(.overview)
        await fixture.transport.setVerification(.accessLost)
        await tasks.synchronize()
        #expect(tasks.contents?.accessRevoked == true)

        navigation.showEpic("epic")
        workspace.showEpic("epic")
        tasks.inspectWorkLog("active-log")
        #expect(navigation.tab == .overview && tasks.destination == .overview)
        #expect(workspace.portfolio?.showsInspector == false && !tasks.showsSheet)
    }

    @Test func savedCaptureIsListedWithoutWaitingForTheNextSync() async throws {
        let (fixture, workspace) = try await connectedWorkspace()
        defer { fixture.cleanup() }
        let tasks = try #require(workspace.tasks)
        tasks.destination = .inbox
        try await fixture.repository.capture("From the menu bar", projectID: nil)
        await workspace.captureSaved()
        #expect(tasks.taskGroups.flatMap(\.unsent).map(\.title) == ["From the menu bar"])
        #expect(await fixture.transport.attempts.isEmpty)
    }

    private func connectedWorkspace() async throws -> (WorkspaceFixture, MacWorkspaceModel) {
        let fixture = try WorkspaceFixture()
        await fixture.transport.setOverview(try WireJSON.decode(SyncOverview.self, from: Data(Self.overview.utf8)))
        let connection = WorkspaceConnection(origin: try #require(URL(string: fixture.store.identity.origin)),
                                             principalID: fixture.store.identity.principalId, workspaceID: fixture.store.identity.workspaceId,
                                             slug: "acme", name: "Fixture", timezone: "Europe/Warsaw", weekStart: 1)
        let defaults = try #require(UserDefaults(suiteName: "taskoid-overview-\(UUID())"))
        let workspace = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(), makeWorkspace: { _ in
            try (PortfolioRepository(store: fixture.store, transport: fixture.transport), fixture.repository)
        })
        try await workspace.install(connection, persist: false, now: { WorkspaceFixture.now })
        await workspace.tasks?.synchronize()
        await workspace.tasks?.loadOverview()
        return (fixture, workspace)
    }

    private static let overview = """
        {"projects":[],"blocked":[],"needsDecision":[],
         "epics":[{"id":"epic","ref":"E-1","name":"Launch","state":"active",
                   "progress":{"total":2,"notStarted":1,"started":0,"completed":1,"cancelled":0,"percent":50,"points":null}}],
         "activeWorkLogs":[{"id":"active-log","agentKind":"codex","projectId":"app","taskIds":["b"],"host":"studio",
                            "lastActivityAt":"2026-01-01T10:00:00Z","open":{"kind":"copy","text":"codex","label":"Copy"}}],
         "unroutedWorkLogs":[{"id":"unrouted-log","agentKind":"codex","state":"active","displayState":"active","host":"studio",
                              "title":"Loose session","lastActivityAt":"2026-01-01T10:00:00Z",
                              "open":{"kind":"copy","text":"codex","label":"Copy"}}]}
        """
}
