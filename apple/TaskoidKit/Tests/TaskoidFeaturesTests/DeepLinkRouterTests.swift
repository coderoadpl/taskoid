import Foundation
import TaskoidStore
import TaskoidSync
import TaskoidSystem
import Testing
@testable import TaskoidFeatures

@MainActor
@Suite(.timeLimit(.minutes(1)))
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
        let workspace = try await makeWorkspace(fixture, defaults: defaults)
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

        let workLog = "wl_\(Self.bits)"
        for url in [DeepLink.workLog(workLog).url, URL(string: "taskoid://worklog/wlg_\(Self.bits)")] {
            await workspace.openDeepLink(try #require(url))
            guard case .workLog(let id) = tasks.sheet else { Issue.record("Expected the WorkLog sheet"); return }
            #expect(id == workLog)
            #expect(try await tasks.repository.reads.workLog(id: id).title == "Linked WorkLog")
        }
        #expect(await fixture.transport.openedLogIDs == [workLog, workLog])
        #expect(workspace.deepLinkRouter.notice == nil)
        #expect(try await fixture.store.outbox.entries().isEmpty)
    }

    @Test func scopedTaskIsRevalidatedAtPresentationEvenWithMatchingIDsAcrossWorkspaces() async throws {
        let first = try WorkspaceFixture()
        defer { first.cleanup() }
        let second = try WorkspaceFixture(workspaceID: "second")
        defer { second.cleanup() }
        let suite = "taskoid-scoped-deeplink-\(UUID())"
        defer { UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite) }
        let pointer = ActiveStoreKey(suiteName: suite)
        var snapshot = try WorkspaceFixture.snapshot()
        snapshot.snapshot.tasks[0].id = Self.taskID
        await first.transport.setSnapshot(snapshot)
        try await first.repository.engine.sync()
        var otherSnapshot = snapshot
        otherSnapshot.snapshot.workspace?.id = second.store.identity.workspaceId
        otherSnapshot.snapshot.tasks[0].title = "Other workspace task"
        await second.transport.setSnapshot(otherSnapshot)
        try await second.repository.engine.sync()

        func workspace(for fixture: WorkspaceFixture) throws -> MacWorkspaceModel {
            let defaults = try #require(UserDefaults(suiteName: "\(suite)-\(fixture.store.identity.workspaceId)"))
            defaults.set(try JSONEncoder().encode(connection(for: fixture)), forKey: MacWorkspaceModel.key)
            defer { defaults.removeObject(forKey: MacWorkspaceModel.key) }
            return MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel()) { _ in
                try (PortfolioRepository(store: fixture.store, transport: fixture.transport),
                     WorkspaceRepository(store: fixture.store, transport: fixture.transport, timezone: "UTC", activeStore: pointer))
            }
        }
        let firstApp = try workspace(for: first)
        let secondApp = try workspace(for: second)
        let link = try #require(DeepLink.scopedTask(Self.taskID, storeKey: first.store.identity.key.rawValue).url)
        pointer.activate(first.store.identity.key)
        await firstApp.openDeepLink(link)
        #expect(firstApp.tasks?.sheet?.id == "task-\(Self.taskID)-detail")
        firstApp.tasks?.dismissSheet()

        pointer.activate(second.store.identity.key)
        await secondApp.openDeepLink(link)
        await firstApp.openDeepLink(link)
        #expect(secondApp.tasks?.sheet == nil && secondApp.deepLinkRouter.notice != nil)
        #expect(firstApp.tasks?.sheet == nil && firstApp.deepLinkRouter.notice != nil)

        pointer.activate(first.store.identity.key)
        snapshot.snapshot.projects[0].sensitivity = .sensitive
        await first.transport.setSnapshot(snapshot)
        try await first.repository.engine.sync()
        await firstApp.openDeepLink(link)
        #expect(firstApp.tasks?.sheet == nil && firstApp.deepLinkRouter.notice != nil)
    }

    @Test func captureOnlyPrefillsAndRejectedLinkLeavesItAndNavigationUntouched() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let suite = "taskoid-deeplink-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = try await makeWorkspace(fixture, defaults: defaults)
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
        let workspace = try await makeWorkspace(fixture, defaults: defaults)
        let tasks = try #require(workspace.tasks)
        try await tasks.repository.synchronize(poll: false)
        let link = DeepLink.add(.init(title: "Keep literal #INB p1", project: "APP", due: "2026-12-11"))
        await workspace.openDeepLink(try #require(link.url))
        let draft = try #require(workspace.linkedCapture)
        #expect(try await fixture.store.outbox.entries().isEmpty)

        try await workspace.submitLinkedCapture(draft, input: LinkedCaptureInput(draft.fields))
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

    @Test func cacheMissReadsWithoutReplayingAndThrottlesSubsequentMisses() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let suite = "taskoid-deeplink-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = try await makeWorkspace(fixture, defaults: defaults)
        try await fixture.repository.createLinkedTask(title: "Existing outbox item", projectID: nil, due: nil)
        let original = try await fixture.store.outbox.entries()
        #expect(original.count == 1)
        var snapshot = try WorkspaceFixture.snapshot()
        snapshot.snapshot.tasks[0].ref = "INB-7"
        await fixture.transport.setSnapshot(snapshot)

        await workspace.openDeepLink(try #require(DeepLink.task("INB-7").url))
        #expect(workspace.tasks?.destination == .inbox)
        #expect(workspace.tasks?.sheet?.id == "task-a-detail")
        #expect(await fixture.transport.overviews == 1)
        await workspace.openDeepLink(try #require(DeepLink.project("MIA").url))
        #expect(workspace.deepLinkRouter.notice?.message == "This item is not available in the active workspace.")
        #expect(await fixture.transport.overviews == 1)
        #expect(await fixture.transport.attempts.isEmpty)
        #expect(try await fixture.store.outbox.entries() == original)
    }

    @Test func aLinkOpenedDuringASyncWaitsForItInsteadOfReportingUnavailable() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let suite = "taskoid-deeplink-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = try await makeWorkspace(fixture, defaults: defaults)
        let tasks = try #require(workspace.tasks)
        var snapshot = try WorkspaceFixture.snapshot()
        snapshot.snapshot.tasks[0].ref = "INB-7"
        await fixture.transport.setSnapshot(snapshot)
        let reached = AsyncStream<Void>.makeStream()
        let resume = AsyncStream<Void>.makeStream()
        defer { resume.continuation.finish() }
        await fixture.transport.onNextSnapshot {
            reached.continuation.finish()
            for await _ in resume.stream { break }
        }
        let sync = Task { await tasks.synchronize() }
        for await _ in reached.stream { }

        let link = try #require(DeepLink.task("INB-7").url)
        let waited = Latch()
        let enteredOrDone = Latch()
        tasks.onWaitForRunningSync = {
            waited.open()
            enteredOrDone.open()
        }
        let pending = try #require(workspace.receiveDeepLink(link))
        let observer = Task {
            await pending.value
            enteredOrDone.open()
        }
        await enteredOrDone.wait()
        #expect(waited.isOpen)
        #expect(workspace.deepLinkRouter.notice == nil)
        resume.continuation.finish()
        await pending.value
        await observer.value
        await sync.value

        #expect(workspace.deepLinkRouter.notice == nil)
        #expect(tasks.destination == .inbox)
        #expect(tasks.sheet?.id == "task-a-detail")
    }

    @Test func aDeepLinkReloadSupersededByAnotherReloadStillOpensTheSyncedTask() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let suite = "taskoid-deeplink-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = try await makeWorkspace(fixture, defaults: defaults)
        let tasks = try #require(workspace.tasks)
        var snapshot = try WorkspaceFixture.snapshot()
        snapshot.snapshot.tasks[0].ref = "INB-7"
        await fixture.transport.setSnapshot(snapshot)

        let linkReloadEntered = Latch()
        let linkReloadRelease = Latch()
        let secondReloadEntered = Latch()
        let secondReloadRelease = Latch()
        let waitedForLatest = Latch()
        let doneOrWaited = Latch()
        defer {
            linkReloadRelease.open()
            secondReloadRelease.open()
        }
        var reads = 0
        tasks.readLocal = {
            reads += 1
            let call = reads
            let local = try await fixture.repository.local()
            if call == 2 {
                linkReloadEntered.open()
                await linkReloadRelease.wait()
            } else if call == 3 {
                secondReloadEntered.open()
                await secondReloadRelease.wait()
            }
            return local
        }
        tasks.onWaitForSupersedingReload = {
            waitedForLatest.open()
            doneOrWaited.open()
        }

        let link = try #require(DeepLink.task("INB-7").url)
        let pending = try #require(workspace.receiveDeepLink(link))
        let observer = Task {
            await pending.value
            doneOrWaited.open()
        }
        await linkReloadEntered.wait()
        let overlappingReload = Task { await tasks.reload() }
        await secondReloadEntered.wait()
        linkReloadRelease.open()
        await doneOrWaited.wait()
        #expect(waitedForLatest.isOpen)
        #expect(workspace.deepLinkRouter.notice == nil)
        secondReloadRelease.open()
        await pending.value
        await observer.value
        #expect(await overlappingReload.value)

        #expect(workspace.deepLinkRouter.notice == nil)
        #expect(tasks.destination == .inbox)
        #expect(tasks.sheet?.id == "task-a-detail")
    }

    @Test func supersedingLinkCancelsAnInFlightReadOnlyRefreshBeforeItCommits() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let suite = "taskoid-deeplink-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = try await makeWorkspace(fixture, defaults: defaults)
        let linkedTask = try #require(DeepLink.task("INB-7").url)
        let newView = try #require(DeepLink.view(.today).url)
        let reached = AsyncStream<Void>.makeStream()
        let resume = AsyncStream<Void>.makeStream()
        defer { resume.continuation.finish() }
        await fixture.transport.onNextOverview {
            reached.continuation.finish()
            for await _ in resume.stream { break }
        }
        let pending = try #require(workspace.receiveDeepLink(linkedTask))
        for await _ in reached.stream { }
        await workspace.openDeepLink(newView)
        resume.continuation.finish()
        await pending.value

        #expect(pending.isCancelled)
        #expect(workspace.tasks?.destination == .today)
        #expect(workspace.tasks?.sheet == nil)
        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
    }

    @Test func switchingWorkspacesClearsTheDraftAndRejectsAnOldSubmit() async throws {
        let first = try WorkspaceFixture()
        defer { first.cleanup() }
        let second = try WorkspaceFixture(workspaceID: "second")
        defer { second.cleanup() }
        let suite = "taskoid-deeplink-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let firstConnection = try connection(for: first)
        let secondConnection = try connection(for: second)
        defaults.set(try JSONEncoder().encode(firstConnection), forKey: MacWorkspaceModel.key)
        let onboarding = OnboardingModel(discover: { _ in secondConnection })
        let workspace = MacWorkspaceModel(defaults: defaults, onboarding: onboarding) { connection in
            let fixture = connection.identity == firstConnection.identity ? first : second
            return try (PortfolioRepository(store: fixture.store, transport: fixture.transport), fixture.repository)
        }
        await workspace.openDeepLink(try #require(DeepLink.add(.init(title: "First workspace draft")).url))
        let draft = try #require(workspace.linkedCapture)
        #expect(draft.workspace == firstConnection.identity)
        let originalTasks = try #require(workspace.tasks)
        await onboarding.verify()
        await workspace.pinWorkspace()
        #expect(workspace.tasks !== originalTasks)
        #expect(workspace.linkedCapture == nil)

        await workspace.openDeepLink(try #require(DeepLink.add(.init(title: "Second workspace draft")).url))
        let current = try #require(workspace.linkedCapture)
        #expect(current.workspace == secondConnection.identity)
        await #expect(throws: CancellationError.self) {
            try await workspace.submitLinkedCapture(draft, input: LinkedCaptureInput(draft.fields))
        }
        #expect(workspace.linkedCapture?.id == current.id)
        #expect(try await first.store.outbox.entries().isEmpty)
        #expect(try await second.store.outbox.entries().isEmpty)
        #expect(await second.transport.attempts.isEmpty)
    }

    @Test func unknownEpicDoesNotChangeDestinationOrInspector() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let suite = "taskoid-deeplink-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = try await makeWorkspace(fixture, defaults: defaults)
        let tasks = try #require(workspace.tasks)
        let portfolio = try #require(workspace.portfolio)
        tasks.destination = .today
        let unknown = "epc_00000000000000000000000000"
        await #expect(throws: DeepLinkRouter.NavigationError.unavailable) {
            try await tasks.openDeepLink(.epic(unknown), portfolio: portfolio)
        }
        #expect(tasks.destination == .today)
        #expect(!portfolio.showsInspector && portfolio.selectedID == nil)
    }

    @Test func additionalCaptureLeavesOpenSheetAndLinkedDraftUntouched() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let suite = "taskoid-deeplink-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = try await makeWorkspace(fixture, defaults: defaults)
        let tasks = try #require(workspace.tasks)
        let originalLink = try #require(DeepLink.add(.init(title: "Original draft")).url)
        let replacement = try #require(DeepLink.add(.init(title: "Replacement")).url)
        let message = "Finish or close the open form before opening another link."
        tasks.sheet = .quickAdd(nil)
        await workspace.openDeepLink(replacement)
        #expect(tasks.sheet?.id == "quick-add-new")
        #expect(workspace.linkedCapture == nil)
        #expect(workspace.deepLinkRouter.notice?.message == message)

        tasks.sheet = nil
        await workspace.openDeepLink(originalLink)
        let original = try #require(workspace.linkedCapture)
        await workspace.openDeepLink(replacement)
        #expect(workspace.linkedCapture?.id == original.id)
        #expect(workspace.linkedCapture?.fields.title == "Original draft")
        #expect(workspace.deepLinkRouter.notice?.message == message)
    }

    private func connection(for fixture: WorkspaceFixture) throws -> WorkspaceConnection {
        let identity = fixture.store.identity
        return WorkspaceConnection(origin: try #require(URL(string: identity.origin)), principalID: identity.principalId,
                                   workspaceID: identity.workspaceId, slug: "acme", name: "Fixture", timezone: "UTC", weekStart: 1)
    }

    private func makeWorkspace(_ fixture: WorkspaceFixture, defaults: UserDefaults) async throws -> MacWorkspaceModel {
        defaults.set(try JSONEncoder().encode(connection(for: fixture)), forKey: MacWorkspaceModel.key)
        let workspace = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel()) { _ in
            try (PortfolioRepository(store: fixture.store, transport: fixture.transport), fixture.repository)
        }
        await workspace.waitUntilStarted()
        return workspace
    }
}

private extension MacWorkspaceModel {
    func openDeepLink(_ url: URL) async { await receiveDeepLink(url)?.value }
}

extension WorkspaceStub: PortfolioReadTransport {
    func readPortfolio(_ days: PortfolioDays) -> PortfolioData { .init(timezone: "UTC", groups: []) }
    func epicSummary(id: String) throws -> EpicSummary {
        guard id == "epc_01arz3ndektsv4rrffq69g5fav" else { throw SyncError.problem(.notFound) }
        return .init(name: "Linked epic", ref: "E-1", description: "", state: "active", percent: nil, completed: 0, total: 0)
    }
    func epicTasks(epicID: String, cursor: String?) -> PortfolioPage<EpicTask> { .init(items: [], nextCursor: nil) }
    func epicWorkLogs(epicID: String, cursor: String?) -> PortfolioPage<EpicWorkLog> { .init(items: [], nextCursor: nil) }
}
