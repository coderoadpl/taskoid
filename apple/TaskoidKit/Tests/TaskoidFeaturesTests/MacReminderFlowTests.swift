import Foundation
import TaskoidStore
import TaskoidSync
import TaskoidSystem
import Testing
import UserNotifications
@testable import TaskoidFeatures

@MainActor
struct MacReminderFlowTests {
    @Test func dueEditFinishesWhileAuthorizationIsPendingAndSchedulesOfflineAfterGrant() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let center = SuspendingNotificationCenter()
        let scheduler = ReminderScheduler(store: fixture.store, center: center, now: { WorkspaceFixture.now })
        let suite = "taskoid-reminder-flow-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = try await Self.workspace(fixture, defaults: defaults, scheduler: scheduler)
        let model = try #require(workspace.tasks)
        #expect(await center.authorizationRequests == 0)
        await model.synchronize(poll: true)
        #expect(await center.authorizationRequests == 0)
        let nonDue = try #require(model.task("c"))
        #expect(await model.saveTaskEdit(nonDue, change: .init(title: "Edited title"), sync: false))
        #expect(await center.authorizationRequests == 0)
        let originalDue = try #require(model.task("b"))
        #expect(await model.saveTaskEdit(originalDue, change: .init(due: .change(nil)), sync: false))
        #expect(await center.authorizationRequests == 0)

        await fixture.transport.setVerification(.network)
        let task = try #require(model.task("a"))
        let due = WorkspaceFixture.now.addingTimeInterval(120)
        let save = Task {
            await model.saveTaskEdit(task, change: .init(due: .change(.instant(due, timezone: "UTC"))), sync: false)
        }
        for await _ in center.promptStarted.stream { }
        #expect(!model.writing)
        if model.writing { center.allowAuthorization() }
        #expect(await save.value)
        center.allowAuthorization()
        var requests = center.scheduled.stream.makeAsyncIterator()
        let reminder = try #require(await requests.next())
        #expect(await center.authorizationRequests == 1)
        #expect(reminder.taskID == task.id && reminder.fireAt == due && reminder.content.title == task.title)
        #expect(try await fixture.store.tasks().first { $0.id == task.id }?.dueAt == nil)

        let queued = try #require(model.pendings.first { $0.taskID == task.id })
        try await model.repository.discard(queued)
        #expect(await center.pendingNotificationRequests().allSatisfy { $0.identifier != reminder.identifier })
    }

    @Test func backgroundSyncPreservesExistingEffectsWhenCancelledDuringConfirmedRevocation() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let namespace = ReminderNamespace(storeKey: fixture.store.identity.key)
        let snooze = PendingNotification(identifier: namespace.snoozePrefix + "a")
        let center = InMemoryNotificationCenterClient(status: .authorized, pending: [snooze])
        let scheduler = ReminderScheduler(store: fixture.store, center: center, now: { WorkspaceFixture.now })
        let events = EffectRecorder()
        let effects = SyncEffects(widgetsChanged: { await events.widgetsChanged() }).followed(by: scheduler.syncEffects())
        let repo = try WorkspaceRepository(store: fixture.store, transport: fixture.transport, timezone: "UTC", effects: effects)
        try await repo.engine.sync()
        #expect(!(try await fixture.store.tasks()).isEmpty)
        #expect(await center.pendingNotificationRequests().contains(snooze))
        let before = await events.reloads
        let started = AsyncStream<Void>.makeStream()
        let resume = AsyncStream<Void>.makeStream()
        await fixture.transport.onNextOverview {
            started.continuation.finish()
            for await _ in resume.stream { }
            throw SyncError.problem(.workspaceNotFound)
        }
        let refresh = Task { try await repo.engine.refreshForDeepLink() }
        for await _ in started.stream { }
        refresh.cancel()
        resume.continuation.finish()
        await #expect(throws: SyncError.accessLost) { try await refresh.value }
        #expect(try await fixture.store.meta()[.accessRevoked] == "true")
        #expect(try await fixture.store.tasks().isEmpty)
        #expect(await events.reloads == before + 1)
        #expect(await center.pendingNotificationRequests().isEmpty)
        #expect(await center.deliveredPurges == 1)
    }

    @Test(arguments: [SyncError.problem(.unauthorized), .problem(.forbidden)])
    func cancelledOverviewReadStillPurgesAfterAccessDenial(denial: SyncError) async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.engine.sync()
        #expect(!(try await fixture.store.tasks()).isEmpty)

        let started = AsyncStream<Void>.makeStream()
        let resume = AsyncStream<Void>.makeStream()
        let transport = fixture.transport
        await transport.onNextOverview {
            started.continuation.finish()
            for await _ in resume.stream { }
            await transport.setVerification(denial)
            throw denial
        }
        let read = Task { try await fixture.repository.reads.overview() }
        for await _ in started.stream { }
        read.cancel()
        resume.continuation.finish()

        await #expect(throws: SyncError.accessLost) { try await read.value }
        #expect(try await fixture.store.meta()[.accessRevoked] == "true")
        #expect(try await fixture.store.tasks().isEmpty)
    }

    @Test(arguments: [false, true]) func queuedAndAttemptedCommentsDoNotLockConditionalTaskWrites(attempted: Bool) async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.engine.sync()
        let current = try #require(try await fixture.repository.local().tasks.first)
        try await fixture.repository.comment(current, body: "A pending comment")
        if attempted {
            let id = try #require(try await fixture.store.outbox.entries().first?.id)
            let claim = try await fixture.store.outbox.claim(id: id, lease: .init(owner: "test", duration: 60), now: WorkspaceFixture.now)
            #expect(claim != nil)
        }
        try await fixture.repository.edit(current, change: .init(title: "Allowed edit"))
        await #expect(throws: SyncError.busy) { try await fixture.repository.toggle(current) }
        #expect(try await fixture.store.outbox.entries().map(\.kind) == [.addComment, .updateTask])
    }

    @Test func busyTaskHasSpecificFeedback() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let model = MacTasksModel(repository: fixture.repository, timezone: "UTC")
        #expect(!(await model.mutate(sync: false) { throw SyncError.busy }))
        #expect(model.actionError == "This task has a change waiting to sync.")
    }

    #if os(macOS)
    @Test func macWorkspaceRoutesReminderThroughItsDeepLinkRouter() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let center = InMemoryNotificationCenterClient()
        let scheduler = ReminderScheduler(store: fixture.store, center: center)
        let suite = "taskoid-reminder-route-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        var snapshot = try WorkspaceFixture.snapshot()
        snapshot.snapshot.tasks[0].ref = "INB-7"
        await fixture.transport.setSnapshot(snapshot)
        let workspace = try await Self.workspace(fixture, defaults: defaults, scheduler: scheduler)
        let model = try #require(workspace.tasks)
        await model.synchronize(poll: true)
        let key = fixture.store.identity.key.rawValue
        let content = UNMutableNotificationContent()
        content.categoryIdentifier = ReminderNotificationCategory.identifier
        content.userInfo = ["taskId": "INB-7", "storeKeyHash": key, "isSensitive": true]
        let request = UNNotificationRequest(identifier: "taskoid.reminder.\(key).INB-7", content: content, trigger: nil)
        var activations = 0
        let response = ReminderNotificationResponse(actionIdentifier: UNNotificationDefaultActionIdentifier, request: request)
        await workspace.receiveReminderResponse(response) { activations += 1 }
        #expect(model.sheet?.id == "task-a-detail")
        #expect(activations == 1)
        #expect(workspace.deepLinkRouter.notice == nil)
    }
    #endif

    @Test func threadResolverSelectsTheLatestActionAcrossScopedPages() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let old = Self.log("old", offset: -90, action: .copy("old", label: "ID"))
        let newest = Self.log("new", offset: -20, action: .url("https://example.test/threads/new"))
        let noAction = Self.log("none", offset: -5, action: nil)
        await fixture.transport.setTaskLogPages(["": .init(items: [old], nextCursor: "next"),
                                                  "next": .init(items: [newest, noAction], nextCursor: nil)])
        let action = try await fixture.repository.reads.latestTaskWorkLogAction(taskID: "a")
        #expect(action == newest.action)
        #expect(await fixture.transport.logTaskIDs == ["a", "a"])
    }

    private static func log(_ id: String, offset: TimeInterval, action: EpicWorkLog.Action?) -> EpicWorkLog {
        .init(id: id, title: id, host: "host", agentKind: "t3", state: "open",
              timestamp: WorkspaceFixture.now.addingTimeInterval(offset), action: action)
    }

    private static func workspace(_ fixture: WorkspaceFixture, defaults: UserDefaults, scheduler: ReminderScheduler) async throws -> MacWorkspaceModel {
        let identity = fixture.store.identity
        let connection = WorkspaceConnection(origin: try #require(URL(string: identity.origin)), principalID: identity.principalId,
                                             workspaceID: identity.workspaceId, slug: "acme", name: "Fixture", timezone: "UTC", weekStart: 1)
        defaults.set(try JSONEncoder().encode(connection), forKey: MacWorkspaceModel.key)
        let effects = scheduler.syncEffects()
        let workspace = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(), monitorQuickAdd: false, assemble: { _, _ in
            try (PortfolioRepository(store: fixture.store, transport: fixture.transport, effects: effects),
                 WorkspaceRepository(store: fixture.store, transport: fixture.transport, timezone: "UTC",
                                     clock: .init { WorkspaceFixture.now }, effects: effects), scheduler)
        })
        await workspace.waitUntilStarted()
        return workspace
    }



    private actor EffectRecorder {
        private(set) var reloads = 0
        func widgetsChanged() { reloads += 1 }
    }
}

struct SuspendingNotificationCenter: NotificationCenterClient {
    let promptStarted = AsyncStream<Void>.makeStream()
    let scheduled = AsyncStream<ScheduledReminder>.makeStream()
    private let authorization = AsyncStream<Void>.makeStream()
    private let center = InMemoryNotificationCenterClient()

    var authorizationRequests: Int { get async { await center.authorizationRequests } }

    var additions: [ScheduledReminder] { get async { await center.additions } }

    func authorizationStatus() async -> UNAuthorizationStatus { await center.authorizationStatus() }

    func requestAuthorization() async -> Bool {
        promptStarted.continuation.finish()
        for await _ in authorization.stream { }
        return await center.requestAuthorization()
    }

    func allowAuthorization() { authorization.continuation.finish() }

    func pendingNotificationRequests() async -> [PendingNotification] { await center.pendingNotificationRequests() }

    func add(_ reminder: ScheduledReminder) async throws {
        try await center.add(reminder)
        scheduled.continuation.yield(reminder)
    }

    func removePendingNotificationRequests(withIdentifiers identifiers: [String]) async {
        await center.removePendingNotificationRequests(withIdentifiers: identifiers)
    }

    func removeDeliveredReminders(withPrefixes prefixes: [String]) async {
        await center.removeDeliveredReminders(withPrefixes: prefixes)
    }
}
