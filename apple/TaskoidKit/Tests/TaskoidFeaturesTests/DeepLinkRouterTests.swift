import Foundation
import TaskoidStore
import TaskoidSync
import TaskoidSystem
import Testing
@testable import TaskoidFeatures

@MainActor
struct DeepLinkRouterTests {
    private static let bits = "01arz3ndektsv4rrffq69g5fav"
    private static let taskID = "tsk_\(bits)"
    private static let projectID = "prj_\(bits)"
    private static let epicID = "epc_\(bits)"

    @Test func routesEveryDestinationEvenBeforeTheFirstSnapshot() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let suite = "taskoid-deeplink-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = try makeWorkspace(fixture, defaults: defaults)
        let tasks = try #require(workspace.tasks)
        let portfolio = try #require(workspace.portfolio)
        var snapshot = try WorkspaceFixture.snapshot()
        snapshot.snapshot.projects[1].id = Self.projectID
        for index in snapshot.snapshot.statuses.indices where snapshot.snapshot.statuses[index].projectId == "app" {
            snapshot.snapshot.statuses[index].projectId = Self.projectID
        }
        for index in snapshot.snapshot.tasks.indices where snapshot.snapshot.tasks[index].projectId == "app" {
            snapshot.snapshot.tasks[index].projectId = Self.projectID
        }
        snapshot.snapshot.tasks[1].id = Self.taskID
        snapshot.snapshot.tasks[1].ref = "APP-123"
        await fixture.transport.setSnapshot(snapshot)

        for reference in ["APP-123", Self.taskID] {
            await workspace.openDeepLink(try #require(DeepLink.task(reference).url))
            #expect(tasks.destination == .project(Self.projectID))
            #expect(tasks.selectedTaskID == Self.taskID)
            #expect(tasks.sheet?.id == "task-\(Self.taskID)-detail")
        }
        for reference in ["APP", Self.projectID] {
            await workspace.openDeepLink(try #require(DeepLink.project(reference).url))
            #expect(tasks.destination == .project(Self.projectID))
            #expect(tasks.sheet == nil)
        }
        for (view, destination) in [(DeepLink.View.today, WorkspaceDestination.today), (.inbox, .inbox),
                                    (.upcoming, .upcoming), (.portfolio, .portfolio)] {
            await workspace.openDeepLink(try #require(DeepLink.view(view).url))
            #expect(tasks.destination == destination)
        }
        await workspace.openDeepLink(try #require(DeepLink.epic(Self.epicID).url))
        #expect(tasks.destination == .portfolio)
        #expect(portfolio.showsInspector && portfolio.selectedID == Self.epicID)
        #expect(portfolio.selected == nil)
        await portfolio.loadInspection()
        #expect(portfolio.inspection?.summary.name == "Linked epic")

        await workspace.openDeepLink(try #require(DeepLink.workLog("wlg_\(Self.bits)").url))
        guard case .workLog(let id) = tasks.sheet else { Issue.record("Expected the WorkLog sheet"); return }
        #expect(id == "wl_\(Self.bits)")
        #expect(try await tasks.repository.reads.workLog(id: id).title == "Linked WorkLog")
        #expect(await fixture.transport.openedLogIDs == [id])
        #expect(workspace.deepLinkRouter.notice == nil)
        #expect(try await fixture.store.outbox.entries().isEmpty)
    }

    @Test func captureOnlyPrefillsAndRejectedLinkLeavesItAndNavigationUntouched() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let suite = "taskoid-deeplink-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = try makeWorkspace(fixture, defaults: defaults)
        let tasks = try #require(workspace.tasks)
        await workspace.openDeepLink(try #require(DeepLink.view(.today).url))

        let fields = DeepLink.Capture(title: "Literal title #ABC p1", project: "APP", due: "2026-12-11")
        await workspace.openDeepLink(try #require(DeepLink.add(fields).url))
        let draft = try #require(workspace.linkedCapture)
        #expect(draft.fields == fields)
        #expect(tasks.destination == .today)
        #expect(await fixture.transport.attempts.isEmpty)
        #expect(await fixture.transport.quickRequests.isEmpty)
        #expect(try await fixture.store.outbox.entries().isEmpty)

        let invalid = try #require(URL(string: "taskoid://view/inbox?token=redacted"))
        await workspace.openDeepLink(invalid)
        let notice = try #require(workspace.deepLinkRouter.notice)
        #expect(notice.message == "This Taskoid link is invalid.")
        #expect(tasks.destination == .today)
        #expect(workspace.linkedCapture?.id == draft.id)
        #expect(try await fixture.store.outbox.entries().isEmpty)
        workspace.deepLinkRouter.dismiss(notice)
        #expect(workspace.deepLinkRouter.notice == nil)

        try await fixture.repository.synchronize(poll: false)
        let local = try await fixture.repository.local()
        let (title, project, due) = try LinkedCaptureInput(fields).prepare(in: local, timezone: tasks.timezone)
        #expect(title == fields.title && project == "app" && due == .date("2026-12-11"))
        let (_, _, timed) = try LinkedCaptureInput(.init(title: "Task", due: "2026-12-11T12:30:59+01:00"))
            .prepare(in: local, timezone: tasks.timezone)
        let expected = try Date.ISO8601FormatStyle().parse("2026-12-11T11:30:59Z")
        #expect(timed == .instant(expected, timezone: tasks.timezone.identifier))
        for invalid in ["2026-02-29", "2026-02-29T10:00:00Z", "2026-12-11T24:00:00Z", "2026-12-11T23:60:00Z"] {
            #expect(throws: LinkedCaptureInput.Invalid.due) {
                try LinkedCaptureInput(.init(title: "Task", due: invalid)).prepare(in: local, timezone: tasks.timezone)
            }
        }
        #expect(throws: LinkedCaptureInput.Invalid.project) {
            try LinkedCaptureInput(.init(title: "Task", project: "UNKNOWN")).prepare(in: local, timezone: tasks.timezone)
        }
    }

    @Test func explicitSubmitKeepsTitleProjectAndDueSeparate() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let suite = "taskoid-deeplink-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = try makeWorkspace(fixture, defaults: defaults)
        let tasks = try #require(workspace.tasks)
        try await tasks.repository.synchronize(poll: false)
        let link = DeepLink.add(.init(title: "Keep literal #INB p1", project: "APP", due: "2026-12-11"))
        await workspace.openDeepLink(try #require(link.url))
        let draft = try #require(workspace.linkedCapture)
        #expect(try await fixture.store.outbox.entries().isEmpty)

        try await tasks.submitLinkedCapture(LinkedCaptureInput(draft.fields)) { workspace.linkedCapture?.id == draft.id }
        await tasks.synchronize(waitForCurrent: true)
        let attempts = await fixture.transport.attempts
        guard case .createTask(let create) = try #require(attempts.first).command else {
            Issue.record("Expected one explicit structured task creation")
            return
        }
        #expect(attempts.count == 1)
        #expect(create.title == "Keep literal #INB p1")
        #expect(create.projectId == "app")
        #expect(create.due == .case1(.init(kind: .date, date: "2026-12-11")))
        #expect(await fixture.transport.quickRequests.isEmpty)
    }

    @Test func aDisconnectedWorkspaceCanOpenAnEmptyComposer() async throws {
        let suite = "taskoid-deeplink-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = MacWorkspaceModel(defaults: defaults)
        await workspace.openDeepLink(try #require(DeepLink.add(.init()).url))
        #expect(workspace.linkedCapture?.fields == .init())
        #expect(workspace.tasks == nil)
        await workspace.openDeepLink(try #require(DeepLink.view(.today).url))
        #expect(workspace.deepLinkRouter.notice?.message == "Connect to a workspace to open this Taskoid link.")
        #expect(workspace.linkedCapture != nil)
    }

    private func makeWorkspace(_ fixture: WorkspaceFixture, defaults: UserDefaults) throws -> MacWorkspaceModel {
        let identity = fixture.store.identity
        let connection = WorkspaceConnection(origin: try #require(URL(string: identity.origin)), principalID: identity.principalId,
                                             workspaceID: identity.workspaceId, slug: "acme", name: "Fixture", timezone: "UTC", weekStart: 1)
        defaults.set(try JSONEncoder().encode(connection), forKey: MacWorkspaceModel.key)
        return MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel()) { _ in
            try (PortfolioRepository(store: fixture.store, transport: fixture.transport), fixture.repository)
        }
    }
}

extension WorkspaceStub: PortfolioReadTransport {
    func readPortfolio(_ days: PortfolioDays) -> PortfolioData { .init(timezone: "UTC", groups: []) }
    func epicSummary(id: String) -> EpicSummary {
        .init(name: "Linked epic", ref: "E-1", description: "", state: "active", percent: nil, completed: 0, total: 0)
    }
    func epicTasks(epicID: String, cursor: String?) -> PortfolioPage<EpicTask> { .init(items: [], nextCursor: nil) }
    func epicWorkLogs(epicID: String, cursor: String?) -> PortfolioPage<EpicWorkLog> { .init(items: [], nextCursor: nil) }
}
