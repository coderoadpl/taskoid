import Foundation
import TaskoidStore
import TaskoidSync
import TaskoidSystem
import Testing
@testable import TaskoidFeatures

@MainActor
struct IOSWorkspaceFlowTests {
    private static let taskID = "tsk_01arz3ndektsv4rrffq69g5fav"
    private static let workLogID = "wl_01arz3ndektsv4rrffq69g5fav"

    @Test func agendaProjectsBoardDetailAndUnsyncedUseOneWorkspaceModel() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        var snapshot = try WorkspaceFixture.snapshot()
        snapshot.snapshot.tasks[1].id = Self.taskID
        snapshot.snapshot.tasks[1].ref = "APP-123"
        await fixture.transport.setSnapshot(snapshot)
        let navigation = try await makeNavigation(fixture)
        let tasks = try #require(navigation.workspace.tasks)
        await navigation.syncNow()
        #expect(navigation.tab == .portfolio)

        for (view, tab, destination) in [
            (DeepLink.View.inbox, IOSWorkspaceTab.inbox, WorkspaceDestination.inbox),
            (.today, .inbox, .today), (.upcoming, .inbox, .upcoming),
            (.overview, .overview, .overview), (.portfolio, .portfolio, .portfolio),
        ] {
            await navigation.receive(try #require(DeepLink.view(view).url))?.value
            #expect(navigation.tab == tab && tasks.destination == destination)
            if tab == .inbox { #expect(navigation.agenda == destination && !tasks.taskGroups.isEmpty) }
        }

        await navigation.receive(try #require(DeepLink.project("APP").url))?.value
        #expect(navigation.tab == .projects && navigation.selectedProject == "app")
        #expect(tasks.taskGroups.flatMap(\.tasks).contains { $0.id == Self.taskID })
        tasks.board = true
        let columns = BoardColumn.make(tasks.statuses(for: "app"), groups: tasks.taskGroups)
        #expect(columns.first(where: { $0.id == "todo" })?.tasks.contains { $0.id == Self.taskID } == true)
        navigation.showProjects()
        #expect(navigation.selectedProject == nil)

        for reference in ["APP-123", Self.taskID] {
            await navigation.receive(try #require(DeepLink.task(reference).url))?.value
            #expect(navigation.tab == .projects && navigation.selectedProject == "app")
            #expect(tasks.sheet?.id == "task-\(Self.taskID)-detail")
        }
        await navigation.receive(try #require(DeepLink.workLog(Self.workLogID).url))?.value
        #expect(tasks.sheet?.id == "worklog-\(Self.workLogID)")
        #expect(try await tasks.repository.reads.workLog(id: Self.workLogID).id == Self.workLogID)
        #expect(tasks.dispatch(.unsynced) && tasks.sheet?.id == "unsynced")
        tasks.dismissSheet()
        #expect(!tasks.showsSheet)
    }

    @Test func switchingTabsRestoresTodayAndTheSelectedProject() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let navigation = try await makeNavigation(fixture)
        let tasks = try #require(navigation.workspace.tasks)
        await navigation.syncNow()

        navigation.showAgenda(.today)
        navigation.select(.projects)
        #expect(tasks.destination == .projects)
        navigation.showProject("app")
        navigation.select(.inbox)
        #expect(navigation.agenda == .today && tasks.destination == .today)
        navigation.select(.projects)
        #expect(navigation.selectedProject == "app" && tasks.destination == .project("app"))

        navigation.showProjects()
        navigation.select(.inbox)
        navigation.select(.projects)
        #expect(navigation.selectedProject == nil && tasks.destination == .projects)
    }

    @Test func theEpicListOpensFromProjectsAndIsRestoredWithTheTab() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let navigation = try await makeNavigation(fixture)
        let tasks = try #require(navigation.workspace.tasks)
        await navigation.syncNow()

        navigation.showProject("app")
        navigation.showEpics()
        #expect(navigation.tab == .projects && navigation.showsEpics && navigation.selectedProject == nil)
        navigation.select(.inbox)
        navigation.select(.projects)
        #expect(tasks.destination == .epics)
        navigation.showProjects()
        #expect(!navigation.showsEpics && tasks.destination == .projects)
    }

    @Test func unsentAndRejectedCatalogChangesReopenInTheirForm() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(organized: true))
        let navigation = try await makeNavigation(fixture)
        let tasks = try #require(navigation.workspace.tasks)
        await navigation.syncNow()
        var draft = ProjectDraft(parentID: nil)
        (draft.name, draft.key) = ("Camper", "CAMP")
        let epic = try #require(tasks.confirmedEpic("growth"))
        #expect(await tasks.mutate(sync: false) { try await tasks.repository.save(draft, over: nil) })
        #expect(await tasks.mutate(sync: false) { try await tasks.repository.move(epic, by: .init(.start)) })

        let creation = try #require(tasks.pendings.first { $0.kind == .createProject })
        tasks.reviewUnsent(creation.id)
        #expect(tasks.sheet?.id == "project-new-root-\(creation.id)")
        let transition = try #require(tasks.pendings.first { $0.kind == .transitionEpic })
        tasks.reviewUnsent(transition.id)
        #expect(tasks.sheet?.id == "epic-growth-\(transition.id)")

        tasks.sheet = .project(id: "missing")
        #expect(await tasks.reload())
        #expect(tasks.sheet == nil)
        tasks.sheet = .epic(id: "growth")
        #expect(await tasks.reload())
        #expect(tasks.sheet?.id == "epic-growth-form")
    }

    @Test func keepsSelectedProjectBeforeContentsAreLoaded() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let navigation = try await makeNavigation(fixture)
        let tasks = try #require(navigation.workspace.tasks)
        #expect(tasks.contents == nil)
        navigation.showProject("app")
        #expect(!navigation.isSelectedProjectMissing)
        navigation.reconcile()
        #expect(navigation.selectedProject == "app" && tasks.destination == .project("app"))
    }

    @Test(arguments: [IOSWorkspaceTab.projects, .inbox])
    func reloadClearsTheSelectedProjectWhenItDisappears(on tab: IOSWorkspaceTab) async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let navigation = try await makeNavigation(fixture)
        let tasks = try #require(navigation.workspace.tasks)
        await navigation.syncNow()
        navigation.showProject("app")
        navigation.select(tab)
        #expect(navigation.selectedProject == "app")

        var snapshot = try WorkspaceFixture.snapshot(version: 5)
        snapshot.snapshot.projects.removeAll { $0.id == "app" }
        snapshot.snapshot.tasks.removeAll { $0.projectId == "app" }
        snapshot.snapshot.statuses.removeAll { $0.projectId == "app" }
        await fixture.transport.setSnapshot(snapshot)
        try await tasks.repository.synchronize(poll: false)
        await tasks.reload()
        #expect(navigation.isSelectedProjectMissing)
        navigation.reconcile()
        #expect(navigation.selectedProject == nil && navigation.tab == tab)
        if tab == .inbox { #expect(tasks.destination == .inbox) }
        navigation.select(.projects)
        #expect(navigation.selectedProject == nil && tasks.destination == .projects && navigation.tab == .projects)
    }

    @Test(arguments: [false, true]) func quickCapturePreviewsOnlineAndSavesRawOffline(offline: Bool) async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let navigation = try await makeNavigation(fixture)
        await navigation.syncNow()
        #expect(navigation.canCapture)
        if offline { await fixture.transport.setVerification(.network) }
        let composer = try #require(navigation.workspace.quickAdd)
        let text = "Capture tomorrow in the workspace"
        composer.text = text
        await composer.waitForPreview()
        #expect(composer.isOffline == offline)
        #expect(await fixture.transport.quickRequests.map(\.text) == (offline ? [] : [text]))
        #expect(try await fixture.store.outbox.entries().isEmpty)
        #expect(await composer.submit())
        await navigation.captureSaved()
        #expect(navigation.workspace.tasks?.unsyncedCount == 1)
        let queued = try #require(try await fixture.store.outbox.entries().first)
        #expect(queued.kind == .quickCapture && queued.rawText == text)
        #expect(await fixture.transport.attempts.isEmpty)
        await fixture.transport.setVerification(nil)
        await navigation.syncNow()
        #expect(await fixture.transport.attempts.map(\.key) == [queued.clientMutationId])
        #expect(navigation.workspace.tasks?.unsyncedCount == 0)
    }

    @Test func offlineRowActionsReplayCompleteAndReopenWithTheirOwnETags() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let navigation = try await makeNavigation(fixture)
        let tasks = try #require(navigation.workspace.tasks)
        await navigation.syncNow()
        await fixture.transport.setVerification(.network)
        navigation.showAgenda(.inbox)
        #expect(tasks.toggle("a"))
        navigation.showProject("app")
        #expect(tasks.toggle("d"))
        #expect(await tasks.mutate(sync: false) {})
        await navigation.syncNow()

        let queue = tasks.pendings
        #expect(tasks.unsyncedCount == 2)
        #expect(queue.map(\.kind) == [.completeTask, .reopenTask])
        #expect(tasks.task("a")?.isClosed == true && tasks.task("d")?.isClosed == false)
        #expect(!tasks.toggle("a"))
        #expect(await fixture.transport.attempts.isEmpty)

        await fixture.transport.setVerification(nil)
        await navigation.syncNow()
        let attempts = await fixture.transport.attempts
        try #require(attempts.count == 2)
        #expect(attempts.map(\.key) == queue.map(\.id))
        guard case .completeTask("a", "\"4\"", _) = attempts[0].command,
              case .reopenTask("d", "\"1\"", _) = attempts[1].command else {
            Issue.record("Wrong commands or concurrency tokens")
            return
        }
        #expect(tasks.unsyncedCount == 0)
    }

    @Test func onlySettingDueRequestsAuthorizationAndSensitiveReminderSurvivesOnlyWhileAuthorized() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let center = SuspendingNotificationCenter()
        let scheduler = ReminderScheduler(store: fixture.store, center: center, now: { WorkspaceFixture.now })
        let repository = try WorkspaceRepository(store: fixture.store, transport: fixture.transport, timezone: "Europe/Warsaw",
                                                 clock: .init { WorkspaceFixture.now }, effects: scheduler.syncEffects())
        let navigation = try await makeNavigation(fixture, repository: repository, scheduler: scheduler)
        let tasks = try #require(navigation.workspace.tasks)
        await navigation.syncNow()
        #expect(await center.authorizationRequests == 0)
        #expect(await center.pendingNotificationRequests().isEmpty)

        await fixture.transport.setVerification(.network)
        let sensitive = try #require(tasks.serverTask("f"))
        #expect(await tasks.saveTaskEdit(sensitive, change: .init(priority: 1), sync: false))
        #expect(await center.authorizationRequests == 0)
        tasks.schedule("b")
        #expect(tasks.sheet?.id == "schedule-b")
        tasks.dismissSheet()
        #expect(await center.authorizationRequests == 0)

        let inbox = try #require(tasks.serverTask("a"))
        #expect(await tasks.saveTaskEdit(inbox, change: .init(due: .change(nil)), sync: false))
        #expect(await center.authorizationRequests == 0)

        let scheduled = try #require(tasks.serverTask("b"))
        let due = WorkspaceFixture.now.addingTimeInterval(120)
        var draft = TaskDueDraft(scheduled.due, workspaceZone: tasks.timezone)
        draft.date = due
        #expect(await tasks.saveTaskEdit(scheduled, change: .init(due: .change(draft.due)), sync: false))
        center.allowAuthorization()
        var reminders = center.scheduled.stream.makeAsyncIterator()
        let reminder = try #require(await reminders.next())
        #expect(await center.authorizationRequests == 1)
        #expect(reminder.fireAt == due && reminder.content.title == scheduled.title)

        let other = try #require(tasks.serverTask("c"))
        #expect(await tasks.saveTaskEdit(other, change: .init(due: .change(.date("2026-01-04"))), sync: false))
        #expect(await center.authorizationRequests == 1)
        #expect(await center.additions.count == 1)

        await fixture.transport.setVerification(nil)
        await navigation.syncNow()
        #expect(tasks.unsyncedCount == 0)
        let current = try #require(tasks.serverTask("f"))
        #expect(await tasks.saveTaskEdit(current, change: .init(due: .change(.instant(due, timezone: "UTC"))), sync: false))
        let redacted = try #require(await reminders.next())
        #expect(redacted.taskID == "f" && redacted.payload.isRedacted)
        #expect(redacted.content.title == "Taskoid reminder")
        #expect(!redacted.content.url.contains(current.title))

        navigation.showProject("private")
        tasks.inspect(current.id)
        #expect(tasks.showsSheet && tasks.taskGroups.flatMap(\.tasks).map(\.title) == [current.title])
        await fixture.transport.setVerification(.problem(.forbidden))
        await navigation.syncNow()
        #expect(tasks.contents?.accessRevoked == true)
        #expect(tasks.taskGroups.isEmpty && tasks.task(current.id) == nil && !tasks.showsSheet)
        #expect(await center.pendingNotificationRequests().isEmpty)
    }

    @Test func signOutJoinsBackgroundSnapshotBeforePurgingAndDoesNotStartOverview() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let navigation = try await makeNavigation(fixture)
        let workspace = navigation.workspace
        try await fixture.repository.synchronize(poll: false)
        let originalOverviews = await fixture.transport.overviews
        try await seedAcknowledgedCapture(fixture)
        let pause = BackgroundSnapshotPause()
        await fixture.transport.onNextSnapshot { await pause.wait() }
        let refresh = Task { try await workspace.refreshIfConnected() }
        for await _ in pause.started.stream {}

        let signOut = Task { await navigation.signOut() }
        for await _ in pause.cancelled.stream {}
        #expect(workspace.signOutInProgress)
        #expect(try await fixture.store.meta()[.cursorSeq] != nil)
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.acknowledged])
        await pause.resume()
        await signOut.value
        await #expect(throws: CancellationError.self) { try await refresh.value }

        #expect(workspace.tasks == nil)
        #expect(await fixture.transport.overviews == originalOverviews)
        #expect(await fixture.transport.attempts.isEmpty)
        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
        #expect(try await fixture.store.outbox.entries().isEmpty)
    }

    @Test func revokedWorkspaceColdRefreshWithAcknowledgedCaptureDoesNotStartNetworking() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await seedAcknowledgedCapture(fixture)
        try await fixture.store.write { try $0.setMeta(.accessRevoked, "true") }
        let navigation = try await makeNavigation(fixture, monitorQuickAdd: true)
        let workspace = navigation.workspace
        #expect(workspace.quickAdd?.isMonitoringNetwork == false)
        #expect(try await !workspace.isConnectedForBackgroundRefresh())
        #expect(try await !workspace.refreshIfConnected())
        #expect(await fixture.transport.verifications == 0)
        #expect(await fixture.transport.snapshots == 0)
        #expect(await fixture.transport.overviews == 0)
        #expect(await fixture.transport.attempts.isEmpty)
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.acknowledged])
    }

    private func seedAcknowledgedCapture(_ fixture: WorkspaceFixture) async throws {
        let capture = QuickCapture(text: "Saved capture", referenceInstant: WorkspaceFixture.now, timezone: "UTC", locale: .en)
        let row = try await fixture.repository.engine.enqueue(.quickCapture(capture))
        let id = try #require(row.id)
        let claim = try #require(try await fixture.store.outbox.claim(id: id, lease: .init(owner: "test", duration: 90), now: WorkspaceFixture.now))
        try #require(try await fixture.store.outbox.acknowledge(id: id, claim: claim, result: Data("{}".utf8)))
    }

    private func makeNavigation(_ fixture: WorkspaceFixture, repository: WorkspaceRepository? = nil,
                                scheduler: ReminderScheduler? = nil, monitorQuickAdd: Bool = false) async throws -> IOSWorkspaceNavigation {
        let connection = WorkspaceConnection(origin: try #require(URL(string: fixture.store.identity.origin)),
                                             principalID: fixture.store.identity.principalId, workspaceID: fixture.store.identity.workspaceId,
                                             slug: "acme", name: "Fixture", timezone: "Europe/Warsaw", weekStart: 1)
        let name = "taskoid-ios-flow-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: name))
        let workspace = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(), monitorQuickAdd: monitorQuickAdd, assemble: { _, _ in
            try (PortfolioRepository(store: fixture.store, transport: fixture.transport), repository ?? fixture.repository, scheduler)
        })
        try await workspace.install(connection, persist: false, now: { WorkspaceFixture.now })
        return IOSWorkspaceNavigation(workspace: workspace)
    }
}

private actor BackgroundSnapshotPause {
    nonisolated let started = AsyncStream.makeStream(of: Void.self)
    nonisolated let cancelled = AsyncStream.makeStream(of: Void.self)
    private var waiting: CheckedContinuation<Void, Never>?

    func wait() async {
        await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                waiting = continuation
                started.continuation.finish()
            }
        } onCancel: { cancelled.continuation.finish() }
    }

    func resume() { waiting?.resume(); waiting = nil }
}
