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
        let plan = ReminderPlanner.plan(tasks: tasks, now: Self.now)
        #expect(plan.map(\.taskID) == (100..<160).map { "task-\($0)" })
    }

    @Test func skipsDateOnlyPastClosedAndInvalidDues() {
        let future = Self.timestamp(Self.now.addingTimeInterval(60))
        let tasks = [
            Self.task("date-only", dueDate: "2027-01-02"),
            Self.task("past", dueAt: Self.timestamp(Self.now.addingTimeInterval(-1))),
            Self.task("now", dueAt: Self.timestamp(Self.now)),
            Self.task("completed", dueAt: future, category: "completed"),
            Self.task("canceled", dueAt: future, category: "canceled"),
            Self.task("deleted", dueAt: future, category: "deleted"),
            Self.task("bad-time", dueAt: "not-a-date"),
            Self.task("missing-zone", dueAt: future, zone: nil),
            Self.task("open", dueAt: future, category: "started"),
        ]
        #expect(ReminderPlanner.plan(tasks: tasks, now: Self.now).map(\.taskID) == ["open"])
    }

    @Test(arguments: [
        DSTCase(at: "2027-03-28T02:30", expectedUTC: "2027-03-28T01:30:00Z", month: 3, day: 28, hour: 3, offset: 7200),
        DSTCase(at: "2027-10-31T02:30", expectedUTC: "2027-10-31T00:30:00Z", month: 10, day: 31, hour: 2, offset: 7200),
        DSTCase(at: "2027-10-31T02:30:00+01:00", expectedUTC: "2027-10-31T01:30:00Z", month: 10, day: 31, hour: 2, offset: 3600),
    ])
    func warsawDST(test: DSTCase) throws {
        let task = Self.task("dst", dueAt: test.at, zone: "Europe/Warsaw")
        let reminder = try #require(ReminderPlanner.plan(tasks: [task], now: Self.now).first)
        #expect(reminder.fireAt == (try Date.ISO8601FormatStyle().parse(test.expectedUTC)))
        let zone = try #require(TimeZone(secondsFromGMT: test.offset))
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.timeZone = zone
        let expected = DateComponents(calendar: gregorian, timeZone: zone, year: 2027,
                                      month: test.month, day: test.day, hour: test.hour, minute: 30, second: 0)
        let request = UserNotificationCenterClient.request(for: reminder)
        let trigger = try #require(request.trigger as? UNCalendarNotificationTrigger)
        #expect(trigger.dateComponents == expected)
        #expect(!trigger.repeats)
        #expect(request.content.userInfo["url"] as? String == "taskoid://task/dst")
        #expect(UserNotificationCenterClient.pendingNotification(request).content == reminder.content)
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
        #expect(additions.last?.identifier == "taskoid.reminder.edited")
        #expect(additions.last?.fireAt == edited)
        #expect(await fixture.center.removals == [["taskoid.reminder.completed", "taskoid.reminder.deleted"]])
        #expect(await fixture.center.pendingNotificationRequests().map(\.identifier) == ["taskoid.reminder.edited", "taskoid.reminder.unchanged"])
    }

    @Test func promptsOnlyOnExplicitDueEdit() async throws {
        let fixture = try Fixture(status: .notDetermined)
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
        #expect(await fixture.center.pendingNotificationRequests().map(\.identifier) == ["taskoid.reminder.pending"])
    }

    @Test func offlineEnqueueReschedulesAndConfirmedRevocationClearsOnlyOwnedRequests() async throws {
        let unrelated = PendingNotification(identifier: "another.feature")
        let fixture = try Fixture(pending: [unrelated])
        defer { fixture.clean() }
        let transport = Transport(scope: fixture.store.identity)
        let engine = try SyncEngine(store: fixture.store, transport: transport, clock: .init { Self.now },
                                    effects: fixture.scheduler.syncEffects())
        try await fixture.store.write { try $0.replaceProjection(.init(), cursorSeq: "1", snapshotAt: Self.timestamp(Self.now)) }
        await #expect(throws: SyncError.network) { try await engine.sync() }

        let first = Self.now.addingTimeInterval(120)
        let edited = Self.now.addingTimeInterval(600)
        let task = Self.task("offline", dueAt: Self.timestamp(first))
        try await engine.enqueue(.createTask(.init(title: task.title, projectId: task.projectId,
                                                  due: .case2(.init(kind: .instant, at: first, tz: "UTC")))), optimisticTask: task)
        let firstPending = await fixture.center.pendingNotificationRequests()
        #expect(firstPending.map(\.identifier) == ["another.feature", "taskoid.reminder.offline"])
        #expect(firstPending.last?.content == ReminderPlanner.plan(tasks: [task], now: Self.now).first?.content)

        let updated = Self.task(task.id, dueAt: Self.timestamp(edited))
        let due = try SyncCommand.updateTask(id: task.id, ifMatch: "\"1\"", body: .init(
            due: .init(unvalidatedValue: ["kind": "instant", "at": Self.timestamp(edited), "tz": "UTC"])))
        try await engine.enqueue(due, optimisticTask: updated)
        let editedPending = await fixture.center.pendingNotificationRequests()
        #expect(editedPending.map(\.identifier) == firstPending.map(\.identifier))
        #expect(editedPending.last?.content == ReminderPlanner.plan(tasks: [updated], now: Self.now).first?.content)
        #expect(editedPending.last?.content?.dateComponents != firstPending.last?.content?.dateComponents)
        #expect(await fixture.center.additions.map(\.fireAt) == [first, edited])
        #expect(await fixture.center.removals.isEmpty)
        #expect(await fixture.center.authorizationRequests == 0)

        await transport.setVerificationFailure(.httpDenial(status: 401))
        await #expect(throws: SyncError.accessLost) { try await engine.sync() }
        #expect(try await fixture.store.tasks().isEmpty)
        #expect(await fixture.center.pendingNotificationRequests() == [unrelated])
        #expect(await fixture.center.removals == [["taskoid.reminder.offline"]])
        #expect(try await engine.unsyncedChanges().items.map(\.reason) == ["access_lost", "access_lost"])
    }

    @Test func snapshotCommitReconcilesAndExplicitPurgeRemovesOwnedOrphans() async throws {
        let unrelated = PendingNotification(identifier: "another.feature")
        let orphan = PendingNotification(identifier: "taskoid.reminder.orphan")
        let fixture = try Fixture(pending: [unrelated, orphan])
        defer { fixture.clean() }
        let transport = Transport(scope: fixture.store.identity)
        await transport.setVerificationFailure(nil)
        let engine = try SyncEngine(store: fixture.store, transport: transport, clock: .init { Self.now },
                                    effects: fixture.scheduler.syncEffects())
        try await engine.sync()
        #expect(await fixture.center.pendingNotificationRequests().map(\.identifier) == ["another.feature", "taskoid.reminder.synced"])
        #expect(await fixture.center.removals == [[orphan.identifier]])
        await fixture.scheduler.purgeCachedContent()
        try await fixture.scheduler.reconcile()
        #expect(await fixture.center.pendingNotificationRequests() == [unrelated])
        #expect(try await fixture.store.tasks().map(\.id) == ["synced"])
    }

    struct DSTCase: Sendable {
        let at: String
        let expectedUTC: String
        let month: Int
        let day: Int
        let hour: Int
        let offset: Int
    }

    private static func task(_ id: String, dueAt: String? = nil, dueDate: String? = nil,
                             zone: String? = "UTC", category: String = "unstarted") -> TaskRecord {
        TaskRecord(id: id, projectId: "inbox", rank: "V0V", statusCategory: category, title: "Task \(id)",
                   dueDate: dueDate, dueAt: dueAt, dueTz: zone, json: Data("{}".utf8))
    }

    private static func timestamp(_ date: Date) -> String { date.formatted(.iso8601) }

    private struct Fixture {
        let folder: URL
        let store: GRDBTaskoidStore
        let center: InMemoryNotificationCenterClient
        let scheduler: ReminderScheduler

        init(status: UNAuthorizationStatus = .authorized, pending: [PendingNotification] = []) throws {
            folder = FileManager.default.temporaryDirectory.appending(component: "taskoid-reminders-\(UUID().uuidString)")
            store = try GRDBTaskoidStore.open(at: folder.appending(component: "store.sqlite"),
                                              identity: .init(origin: "https://taskoid.example.test", principalId: "owner", workspaceId: "workspace"),
                                              options: .init(observesSuspensionNotifications: false))
            center = InMemoryNotificationCenterClient(status: status, pending: pending)
            scheduler = ReminderScheduler(store: store, center: center, now: { RemindersTests.now })
        }

        func clean() {
            try? store.close()
            try? FileManager.default.removeItem(at: folder)
        }
    }

    private actor Transport: SyncTransport {
        nonisolated let scope: StoreIdentity
        nonisolated let receiptBinding = UUID().uuidString.lowercased()
        private var verificationFailure: SyncError? = .network

        init(scope: StoreIdentity) { self.scope = scope }

        func setVerificationFailure(_ error: SyncError?) { verificationFailure = error }

        func verifyScope() throws -> VerifiedScope {
            if let verificationFailure { throw verificationFailure }
            return .init(identity: scope, workspaceSlug: "acme", timezone: "UTC", inboxProjectId: "inbox")
        }

        func hasChanges(since: String) throws -> Bool { throw SyncError.network }

        func snapshot() throws -> SyncSnapshot {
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
        func previewQuick(_ request: QuickRequest) throws -> Bool { throw SyncError.network }
        func send(_ command: SyncCommand, idempotencyKey: String) throws -> SyncReceipt { throw SyncError.network }
    }
}
