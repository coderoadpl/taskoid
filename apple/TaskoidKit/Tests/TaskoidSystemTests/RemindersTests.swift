import Foundation
import TaskoidStore
import TaskoidSync
@testable import TaskoidSystem
import Testing
import UserNotifications

struct RemindersTests {
    private static let now = Date(timeIntervalSince1970: 1_798_243_200)

    @Test func keepsExactlyTheEarliestSixtyWithTaskIDAsTieBreaker() {
        let tasks = (0..<80).reversed().map { index in
            Self.task("task-\(100 + index)", dueAt: Self.timestamp(Self.now.addingTimeInterval(Double(index / 3 + 1) * 60)))
        }
        let plan = Self.plan(tasks: tasks)
        #expect(plan.map(\.taskID) == (100..<160).map { "task-\($0)" })
    }

    @Test func skipsDateOnlyPastClosedAndInvalidDues() {
        let future = Self.timestamp(Self.now.addingTimeInterval(60))
        let tasks = [
            Self.task("date-only", dueDate: "2027-01-02"),
            Self.task("past", dueAt: Self.timestamp(Self.now.addingTimeInterval(-1))),
            Self.task("now", dueAt: Self.timestamp(Self.now)),
            Self.task("completed", dueAt: future, category: "completed"),
            Self.task("cancelled", dueAt: future, category: "cancelled"),
            Self.task("deleted", dueAt: future, category: "deleted"),
            Self.task("bad-time", dueAt: "not-a-date"),
            Self.task("missing-zone", dueAt: future, zone: nil),
            Self.task("open", dueAt: future, category: "started"),
        ]
        #expect(Self.plan(tasks: tasks).map(\.taskID) == ["open"])
    }

    @Test(arguments: [
        DSTCase(localTime: "02:30", utcTime: "01:30:00Z", month: 3, hour: 3, offset: 7200),
        DSTCase(localTime: "02:30", utcTime: "00:30:00Z", month: 10, hour: 2, offset: 7200),
        DSTCase(localTime: "02:30:00+01:00", utcTime: "01:30:00Z", month: 10, hour: 2, offset: 3600),
        DSTCase(localTime: "01:30:00Z", utcTime: "01:30:00Z", month: 10, hour: 2, offset: 3600),
    ])
    func warsawDST(test: DSTCase) throws {
        let now = Date.now
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.timeZone = .gmt
        let year = gregorian.component(.year, from: now) + 1
        let lastDay = try #require(gregorian.date(from: DateComponents(year: year, month: test.month, day: 31)))
        let sunday = 32 - gregorian.component(.weekday, from: lastDay)
        let date = String(format: "%04d-%02d-%02d", year, test.month, sunday)
        let task = Self.task("dst", dueAt: "\(date)T\(test.localTime)", zone: "Europe/Warsaw")
        let reminder = try #require(Self.plan(tasks: [task], now: now).first)
        #expect(reminder.fireAt == (try Date.ISO8601FormatStyle().parse("\(date)T\(test.utcTime)")))
        let zone = try #require(TimeZone(secondsFromGMT: test.offset))
        gregorian.timeZone = zone
        let expected = DateComponents(calendar: gregorian, timeZone: zone, year: year,
                                      month: test.month, day: sunday, hour: test.hour, minute: 30, second: 0)
        let request = UserNotificationCenterClient.request(for: reminder)
        let trigger = try #require(request.trigger as? UNCalendarNotificationTrigger)
        #expect(trigger.dateComponents == expected)
        #expect(trigger.nextTriggerDate() == reminder.fireAt)
        #expect(!trigger.repeats)
        #expect(request.content.userInfo["url"] as? String == "taskoid://task/dst")
        #expect(UserNotificationCenterClient.pendingNotification(request).metadata == reminder.metadata)
    }

    @Test func replacesChangedRequestsAndRemovesCompletedAndDeletedTasks() async throws {
        let fixture = try Fixture()
        defer { fixture.clean() }
        let scheduler = fixture.scheduler
        let due = Self.timestamp(Self.now.addingTimeInterval(120))
        try await fixture.store.write { transaction in
            for id in ["edited", "completed", "deleted", "unchanged"] {
                try transaction.upsert(Self.task(id, dueAt: due))
            }
        }
        try await scheduler.reconcile()
        try await scheduler.reconcile()
        #expect(await fixture.center.additions.count == 4)
        #expect(await fixture.center.removals.isEmpty)

        let edited = Self.now.addingTimeInterval(600)
        try await fixture.store.write { transaction in
            try transaction.upsert(Self.task("edited", dueAt: Self.timestamp(edited)))
            try transaction.upsert(Self.task("completed", dueAt: due, category: "completed"))
            try transaction.deleteTask(id: "deleted")
        }
        try await scheduler.reconcile()
        let additions = await fixture.center.additions
        #expect(additions.count == 5)
        #expect(additions.last?.identifier == Self.reminderID("edited"))
        #expect(additions.last?.fireAt == edited)
        #expect(await fixture.center.removals == [[Self.reminderID("completed"), Self.reminderID("deleted")]])
        #expect(await fixture.center.pendingNotificationRequests().map(\.identifier) == [Self.reminderID("edited"), Self.reminderID("unchanged")])
    }

    @Test func promptsOnlyOnExplicitDueEdit() async throws {
        let fixture = try Fixture(center: .init(status: .notDetermined))
        defer { fixture.clean() }
        try await fixture.store.write {
            try $0.upsert(Self.task("pending", dueAt: Self.timestamp(Self.now.addingTimeInterval(120))))
        }
        try await fixture.scheduler.reconcile()
        #expect(await fixture.center.authorizationRequests == 0)
        #expect(await fixture.center.pendingNotificationRequests().isEmpty)

        async let first = fixture.scheduler.ensureAuthorizedForDueEdit()
        async let second = fixture.scheduler.ensureAuthorizedForDueEdit()
        let authorizations = try await (first, second)
        #expect(authorizations.0 && authorizations.1)
        #expect(await fixture.center.authorizationRequests == 1)
        #expect(await fixture.center.pendingNotificationRequests().map(\.identifier) == [Self.reminderID("pending")])
    }

    @Test func offlineEnqueueReschedulesAndConfirmedRevocationClearsOnlyOwnedRequests() async throws {
        let unrelated = PendingNotification(identifier: "another.feature")
        let fixture = try Fixture(center: .init(status: .authorized, pending: [unrelated]))
        defer { fixture.clean() }
        let transport = Transport(scope: fixture.store.identity)
        let events = SyncEvents()
        let engine = try SyncEngine(store: fixture.store, transport: transport, clock: .init { Self.now },
                                    effects: fixture.scheduler.syncEffects(chaining: events.effects()))
        try await fixture.store.write { try $0.replaceProjection(.init(), cursorSeq: "1", snapshotAt: Self.timestamp(Self.now)) }
        await #expect(throws: SyncError.network) { try await engine.sync() }

        let first = Self.now.addingTimeInterval(120)
        let edited = Self.now.addingTimeInterval(600)
        let task = Self.task("offline", dueAt: Self.timestamp(first))
        try await engine.enqueue(.createTask(.init(title: task.title, projectId: task.projectId,
                                                  due: .case2(.init(kind: .instant, at: first, tz: "UTC")))), optimisticTask: task)
        let firstPending = await fixture.center.pendingNotificationRequests()
        #expect(firstPending.map(\.identifier) == ["another.feature", Self.reminderID("offline")])
        #expect(firstPending.last?.metadata == Self.plan(tasks: [task]).first?.metadata)

        let updated = Self.task(task.id, dueAt: Self.timestamp(edited))
        let due = try SyncCommand.updateTask(id: task.id, ifMatch: "\"1\"", body: .init(
            due: .init(unvalidatedValue: ["kind": "instant", "at": Self.timestamp(edited), "tz": "UTC"])))
        try await engine.enqueue(due, optimisticTask: updated)
        let editedPending = await fixture.center.pendingNotificationRequests()
        #expect(editedPending.map(\.identifier) == firstPending.map(\.identifier))
        #expect(editedPending.last?.metadata == Self.plan(tasks: [updated]).first?.metadata)
        #expect(editedPending.last?.metadata?.fireAtEpoch != firstPending.last?.metadata?.fireAtEpoch)
        #expect(await fixture.center.additions.map(\.fireAt) == [first, edited])
        #expect(await fixture.center.removals.isEmpty)
        #expect(await fixture.center.authorizationRequests == 0)

        await transport.setVerificationFailure(.httpDenial(status: 401))
        await #expect(throws: SyncError.accessLost) { try await engine.sync() }
        #expect(try await fixture.store.tasks().isEmpty)
        #expect(await fixture.center.pendingNotificationRequests() == [unrelated])
        #expect(await fixture.center.removals == [[Self.reminderID("offline")]])
        #expect(try await engine.unsyncedChanges().items.map(\.reason) == ["access_lost", "access_lost"])
        let recorded = await events.recorded
        #expect(recorded.filter { $0 == .projection }.count == 2)
        #expect(recorded.filter { $0 == .revoked }.count == 1)
    }

    @Test func snapshotCommitReconcilesAndExplicitPurgeRemovesOwnedOrphans() async throws {
        let unrelated = PendingNotification(identifier: "another.feature")
        let orphan = PendingNotification(identifier: Self.reminderID("orphan"))
        let fixture = try Fixture(center: .init(status: .authorized, pending: [unrelated, orphan]))
        defer { fixture.clean() }
        let transport = Transport(scope: fixture.store.identity)
        await transport.setVerificationFailure(nil)
        let engine = try SyncEngine(store: fixture.store, transport: transport, clock: .init { Self.now },
                                    effects: fixture.scheduler.syncEffects())
        try await engine.sync()
        #expect(await fixture.center.pendingNotificationRequests().map(\.identifier) == ["another.feature", Self.reminderID("synced")])
        #expect(await fixture.center.removals == [[orphan.identifier]])
        await fixture.scheduler.purgeCachedContent()
        try await fixture.scheduler.reconcile()
        #expect(await fixture.center.pendingNotificationRequests() == [unrelated])
        #expect(try await fixture.store.tasks().map(\.id) == ["synced"])
    }

    @Test func redactsSensitiveProjectsAndReplacesPreviouslyVisibleTitles() async throws {
        let fixture = try Fixture()
        defer { fixture.clean() }
        let due = Self.timestamp(Self.now.addingTimeInterval(120))
        let confidential = Self.task("confidential", dueAt: due, projectID: "private")
        let normal = Self.task("ordinary", dueAt: due)
        let inbox = Self.project("inbox", sensitivity: "normal")
        try await fixture.store.write {
            try $0.replaceProjection(.init(projects: [inbox, Self.project("private", sensitivity: "normal")],
                                           tasks: [confidential, normal]), cursorSeq: "1", snapshotAt: Self.timestamp(Self.now))
        }
        try await fixture.scheduler.reconcile()
        #expect(await fixture.center.additions.map(\.content.title) == [confidential.title, normal.title])

        try await fixture.store.write {
            try $0.replaceProjection(.init(projects: [inbox, Self.project("private", sensitivity: "sensitive")],
                                           tasks: [confidential, normal]), cursorSeq: "2", snapshotAt: Self.timestamp(Self.now))
        }
        try await fixture.scheduler.reconcile()
        let additions = await fixture.center.additions
        #expect(additions.map(\.identifier) == [Self.reminderID(confidential.id), Self.reminderID(normal.id), Self.reminderID(confidential.id)])
        let request = UserNotificationCenterClient.request(for: try #require(additions.last))
        #expect(request.content.title == "Taskoid reminder")
        #expect(request.content.subtitle.isEmpty && request.content.body.isEmpty)
        #expect(request.content.userInfo["url"] as? String == "taskoid://task/confidential")
    }

    @Test func missingAndUnknownProjectsRedactReminderTitles() async throws {
        let fixture = try Fixture()
        defer { fixture.clean() }
        let due = Self.timestamp(Self.now.addingTimeInterval(120))
        let missing = Self.task("missing", dueAt: due, projectID: "missing-project")
        let unknown = Self.task("unknown", dueAt: due, projectID: "unknown-project")
        let normal = Self.task("normal", dueAt: due)
        try await fixture.store.write {
            try $0.replaceProjection(.init(projects: [Self.project("inbox", sensitivity: "normal"),
                                                       Self.project("unknown-project", sensitivity: "unexpected")],
                                           tasks: [missing, unknown, normal]), cursorSeq: "1", snapshotAt: Self.timestamp(Self.now))
        }
        try await fixture.scheduler.reconcile()
        let additions = await fixture.center.additions
        #expect(additions.map(\.taskID) == ["missing", "normal", "unknown"])
        #expect(additions.map(\.content.title) == ["Taskoid reminder", normal.title, "Taskoid reminder"])
    }

    @Test func cursorExpiryAndFailedSnapshotKeepRemindersUntilNewSnapshotCommits() async throws {
        let fixture = try Fixture()
        defer { fixture.clean() }
        let task = Self.task("cached", dueAt: Self.timestamp(Self.now.addingTimeInterval(120)))
        try await fixture.store.write { try $0.replaceProjection(.init(tasks: [task]), cursorSeq: "1", snapshotAt: Self.timestamp(Self.now)) }
        try await fixture.scheduler.reconcile()
        let original = await fixture.center.pendingNotificationRequests()
        #expect(original.map(\.identifier) == [Self.reminderID("cached")])

        let transport = Transport(scope: fixture.store.identity)
        await transport.setVerificationFailure(nil)
        await transport.setCursorFailure(.problem(.cursorExpired))
        await transport.setSnapshotFailure(.network)
        let events = SyncEvents()
        let engine = try SyncEngine(store: fixture.store, transport: transport, clock: .init { Self.now },
                                    effects: fixture.scheduler.syncEffects(chaining: events.effects()))
        await #expect(throws: SyncError.network) { try await engine.poll() }
        #expect(try await fixture.store.tasks().isEmpty)
        #expect(await events.recorded == [.widgets])
        #expect(await fixture.center.pendingNotificationRequests() == original)
        let restarted = ReminderScheduler(store: fixture.store, center: fixture.center, now: { Self.now })
        try await restarted.reconcile()
        #expect(await fixture.center.pendingNotificationRequests() == original)
        #expect(await fixture.center.removals.isEmpty)

        await transport.setSnapshotFailure(nil)
        try await engine.poll()
        #expect(await fixture.center.pendingNotificationRequests().map(\.identifier) == [Self.reminderID("synced")])
        #expect(await events.recorded.last == .snapshot)
    }

    @Test func reconciliationRemovesSnoozesForDeletedAndLocallyCompletedTasksButKeepsOpenOnes() async throws {
        let fixture = try Fixture(center: .init(status: .authorized))
        defer { fixture.clean() }
        try await fixture.store.write { transaction in
            for id in ["open", "completed", "deleted"] {
                try transaction.upsert(Self.task(id))
            }
        }
        for id in ["open", "completed", "deleted"] {
            let payload = ReminderNotificationPayload(taskID: id, storeKey: fixture.store.identity.key, isRedacted: true)
            try await fixture.scheduler.snooze(payload, isCurrent: { true })
        }
        let pending = await fixture.center.pendingNotificationRequests()
        #expect(pending.count == 3)

        let engine = try SyncEngine(store: fixture.store, transport: Transport(scope: fixture.store.identity))
        try await engine.enqueue(.completeTask(id: "completed", ifMatch: "\"1\"", body: .init()))
        try await fixture.store.write { try $0.deleteTask(id: "deleted") }
        #expect(try await fixture.store.tasks().first { $0.id == "completed" }?.statusCategory == "unstarted")
        try await fixture.scheduler.reconcile()

        #expect(await fixture.center.removals == [[Self.snoozeID("completed"), Self.snoozeID("deleted")]])
        #expect(await fixture.center.pendingNotificationRequests() == pending.filter { $0.identifier == Self.snoozeID("open") })
        #expect(await fixture.center.additions.count == 3)
    }

    @Test func reconciliationAndRevocationStayInTheirWorkspaceAndPreserveOpenSnoozesUntilRevocation() async throws {
        let ownSnooze = PendingNotification(identifier: Self.snoozeID("shared"))
        let otherSnooze = PendingNotification(identifier: Self.snoozeID("shared", workspaceID: "other"))
        let ownOrphan = PendingNotification(identifier: Self.reminderID("orphan"))
        let unrelated = PendingNotification(identifier: "another.feature")
        let center = InMemoryNotificationCenterClient(status: .authorized, pending: [ownSnooze, otherSnooze, ownOrphan, unrelated])
        let fixture = try Fixture(center: center)
        defer { fixture.clean() }
        let other = try Fixture(workspaceID: "other", center: center)
        defer { other.clean() }
        let task = Self.task("shared", dueAt: Self.timestamp(Self.now.addingTimeInterval(120)))
        try await other.store.write { try $0.upsert(task) }
        try await other.scheduler.reconcile()
        try await fixture.store.write { try $0.upsert(task) }
        try await fixture.scheduler.reconcile()

        let ownReminder = Self.reminderID("shared")
        let otherReminder = Self.reminderID("shared", workspaceID: "other")
        #expect(await center.additions.map(\.identifier) == [otherReminder, ownReminder])
        #expect(await center.removals == [[ownOrphan.identifier]])
        #expect(Set(await center.pendingNotificationRequests().map(\.identifier)) ==
                [ownReminder, otherReminder, ownSnooze.identifier, otherSnooze.identifier, unrelated.identifier])

        let transport = Transport(scope: fixture.store.identity)
        await transport.setVerificationFailure(.httpDenial(status: 401))
        let engine = try SyncEngine(store: fixture.store, transport: transport, clock: .init { Self.now },
                                    effects: fixture.scheduler.syncEffects())
        await #expect(throws: SyncError.accessLost) { try await engine.sync() }
        #expect(Set(await center.pendingNotificationRequests().map(\.identifier)) ==
                [otherReminder, otherSnooze.identifier, unrelated.identifier])
        #expect(await center.removals == [[ownOrphan.identifier], [ownReminder, ownSnooze.identifier]])
    }

    @Test func matchesDaemonMetadataEvenWhenCalendarRepresentationChanges() async throws {
        let task = Self.task("same", dueAt: Self.timestamp(Self.now.addingTimeInterval(120)))
        let reminder = try #require(Self.plan(tasks: [task]).first)
        let request = UserNotificationCenterClient.request(for: reminder)
        var components = reminder.content.dateComponents
        components.calendar = nil
        let convertedTrigger = UNCalendarNotificationTrigger(dateMatching: components, repeats: false)
        #expect(convertedTrigger.dateComponents != reminder.content.dateComponents)
        let converted = UNNotificationRequest(identifier: request.identifier, content: request.content, trigger: convertedTrigger)
        let pending = UserNotificationCenterClient.pendingNotification(converted)
        #expect(pending.metadata == reminder.metadata)

        let fixture = try Fixture(center: .init(status: .authorized, pending: [pending]))
        defer { fixture.clean() }
        try await fixture.store.write { try $0.upsert(task) }
        try await fixture.scheduler.reconcile()
        #expect(await fixture.center.additions.isEmpty)
        #expect(await fixture.center.removals.isEmpty)
    }

    @Test func collectsAddFailuresAndStillSchedulesLaterReminders() async throws {
        let failedIDs = [Self.reminderID("a"), Self.reminderID("b")]
        let stale = PendingNotification(identifier: failedIDs[0])
        let fixture = try Fixture(center: .init(status: .authorized, pending: [stale], failingIdentifiers: Set(failedIDs)))
        defer { fixture.clean() }
        let due = Self.timestamp(Self.now.addingTimeInterval(120))
        try await fixture.store.write {
            for id in ["a", "b", "c"] { try $0.upsert(Self.task(id, dueAt: due)) }
        }
        do {
            try await fixture.scheduler.reconcile()
            Issue.record("Expected reconciliation to report both failed additions")
        } catch let error as ReminderSchedulingError {
            #expect(error.failures.keys.sorted() == failedIDs)
        }
        #expect(await fixture.center.additions.map(\.taskID) == ["c"])
        #expect(await fixture.center.pendingNotificationRequests().map(\.identifier) == [Self.reminderID("c")])
        #expect(await fixture.center.removals == [[stale.identifier]])
    }

    @Test func returnsGrantedAuthorizationEvenIfSchedulingFails() async throws {
        let center = InMemoryNotificationCenterClient(failingIdentifiers: [Self.reminderID("pending")])
        let fixture = try Fixture(center: center)
        defer { fixture.clean() }
        try await fixture.store.write {
            try $0.upsert(Self.task("pending", dueAt: Self.timestamp(Self.now.addingTimeInterval(120))))
        }
        #expect(try await fixture.scheduler.ensureAuthorizedForDueEdit())
        #expect(await center.authorizationRequests == 1)
        #expect(await center.pendingNotificationRequests().isEmpty)
        await #expect(throws: ReminderSchedulingError.self) { try await fixture.scheduler.reconcile() }
    }

    struct DSTCase: Sendable {
        let localTime: String
        let utcTime: String
        let month: Int
        let hour: Int
        let offset: Int
    }

    private static func task(_ id: String, dueAt: String? = nil, dueDate: String? = nil,
                             zone: String? = "UTC", category: String = "unstarted", projectID: String = "inbox") -> TaskRecord {
        TaskRecord(id: id, projectId: projectID, rank: "V0V", statusCategory: category, title: "Task \(id)",
                   dueDate: dueDate, dueAt: dueAt, dueTz: zone,
                   json: Data(#"{"ref":"INB-1","version":1,"priority":2,"blocked":false}"#.utf8))
    }

    private static func project(_ id: String, sensitivity: String) -> ProjectRecord {
        ProjectRecord(id: id, parentId: nil, name: "Project \(id)", isInbox: false, archivedAt: nil, updatedAt: nil,
                      json: Data(#"{"sensitivity":"\#(sensitivity)"}"#.utf8))
    }

    private static func identity(_ workspaceID: String = "workspace") -> StoreIdentity {
        .init(origin: "https://taskoid.example.test", principalId: "owner", workspaceId: workspaceID)
    }

    private static func reminderID(_ taskID: String, workspaceID: String = "workspace") -> String {
        "taskoid.reminder.\(identity(workspaceID).key.rawValue).\(taskID)"
    }

    private static func snoozeID(_ taskID: String, workspaceID: String = "workspace") -> String {
        "taskoid.snooze.\(identity(workspaceID).key.rawValue).\(taskID)"
    }

    private static func plan(tasks: [TaskRecord], now: Date = Self.now) -> [ScheduledReminder] {
        ReminderPlanner.plan(tasks: tasks, normalProjectIDs: [], namespace: .init(storeKey: identity().key), now: now)
    }

    private static func timestamp(_ date: Date) -> String { date.formatted(.iso8601) }

    private struct Fixture {
        let folder: URL
        let store: GRDBTaskoidStore
        let center: InMemoryNotificationCenterClient
        let scheduler: ReminderScheduler

        init(workspaceID: String = "workspace", center: InMemoryNotificationCenterClient = .init(status: .authorized)) throws {
            folder = FileManager.default.temporaryDirectory.appending(component: "taskoid-reminders-\(UUID().uuidString)")
            store = try GRDBTaskoidStore.open(at: folder.appending(component: "store.sqlite"),
                                              identity: RemindersTests.identity(workspaceID),
                                              options: .init(observesSuspensionNotifications: false))
            self.center = center
            scheduler = ReminderScheduler(store: store, center: center, now: { RemindersTests.now })
        }

        func clean() {
            try? store.close()
            try? FileManager.default.removeItem(at: folder)
        }
    }

    private actor SyncEvents {
        enum Event { case widgets, snapshot, revoked, projection }
        private(set) var recorded: [Event] = []

        nonisolated func effects() -> SyncEffects {
            .init(widgetsChanged: { await self.record(.widgets) }, snapshotCommitted: { await self.record(.snapshot) },
                  accessRevoked: { await self.record(.revoked) }, projectionChanged: { await self.record(.projection) })
        }

        private func record(_ event: Event) { recorded.append(event) }
    }

    private actor Transport: SyncTransport {
        nonisolated let scope: StoreIdentity
        nonisolated let receiptBinding = UUID().uuidString.lowercased()
        private var verificationFailure: SyncError? = .network
        private var cursorFailure: SyncError = .network
        private var snapshotFailure: SyncError?

        init(scope: StoreIdentity) { self.scope = scope }

        func setVerificationFailure(_ error: SyncError?) { verificationFailure = error }
        func setCursorFailure(_ error: SyncError) { cursorFailure = error }
        func setSnapshotFailure(_ error: SyncError?) { snapshotFailure = error }

        func verifyScope() throws -> VerifiedScope {
            if let verificationFailure { throw verificationFailure }
            return .init(identity: scope, workspaceSlug: "acme", timezone: "UTC", inboxProjectId: "inbox")
        }

        func hasChanges(since: String) throws -> Bool { throw cursorFailure }

        func snapshot() throws -> SyncSnapshot {
            if let snapshotFailure { throw snapshotFailure }
            let decoder = JSONDecoder()
            decoder.dateDecodingStrategy = .iso8601
            return try decoder.decode(SyncSnapshot.self, from: Data("""
                {"seq":"2","snapshot":{
                  "workspace":{"id":"workspace","name":"Acme","slug":"acme","timezone":"UTC","weekStart":1,"locale":"en","createdAt":"2026-01-01T00:00:00Z"},
                  "projects":[],"statuses":[],"sections":[],"labels":[],"epics":[],"comments":[],"taskRelations":[],
                  "tasks":[{"id":"synced","title":"Synced task","description":"","workspaceId":"workspace","tenantId":"acme",
                    "projectId":"inbox","statusId":"todo","statusCategory":"unstarted","rank":"V0V","ref":"INB-1","priority":2,
                    "labelIds":[],"externalRefs":[],"blocked":false,
                    "due":{"kind":"instant","at":"2027-01-02T03:04:05Z","tz":"UTC"},
                    "createdBy":"owner","createdByActorId":"actor","updatedByActorId":"actor",
                    "createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T01:00:00Z","version":1}]
                }}
                """.utf8))
        }

        func overview() -> SyncOverview {
            .init(projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [])
        }

        func portfolio(_ query: PortfolioQuery) throws -> SyncPortfolio { throw SyncError.network }
        func previewQuick(_ request: QuickRequest) throws -> QuickPreview { throw SyncError.network }
        func send(_ command: SyncCommand, idempotencyKey: String) throws -> SyncReceipt { throw SyncError.network }
    }
}
