import Foundation
import TaskoidStore
import TaskoidSync
@testable import TaskoidSystem
import Testing
import UserNotifications

@MainActor
struct NotificationResponderTests {
    private static let taskID = "tsk_01arz3ndektsv4rrffq69g5fav"
    nonisolated private static let now = Date(timeIntervalSince1970: 1_800_000_000)
    private static let identity = StoreIdentity(origin: "https://taskoid.example.test", principalId: "owner", workspaceId: "test")

    @Test func defaultTapRoutesOnlyTheValidatedTaskInTheActiveWorkspace() async throws {
        let fixture = try Fixture()
        defer { fixture.clean() }
        let recorder = Recorder()
        let router = DeepLinkRouter()
        let responder = fixture.responder(recorder, route: { url in
            recorder.urls.append(url)
            await router.receive(url) { recorder.links.append($0) }?.value
        })
        let response = UNNotificationDefaultActionIdentifier
        await responder.respond(to: response, request: Self.request())
        await responder.respond(to: response, request: Self.request(taskID: "INB-1?url=https://example.test"))
        await responder.respond(to: response, request: Self.request(taskID: "invalid"))
        let otherKey = StoreIdentity(origin: Self.identity.origin, principalId: "owner", workspaceId: "other").key
        await responder.respond(to: response, request: Self.request(key: otherKey))
        await responder.respond(to: response, request: Self.request(identifier: "unrelated"))
        await responder.respond(to: response, request: Self.request(category: "unrelated"))
        recorder.isCurrent = false
        await responder.respond(to: response, request: Self.request())
        #expect(recorder.urls.map(\.absoluteString) == ["taskoid://task/\(Self.taskID)"])
        #expect(recorder.links == [.task(Self.taskID)])
        #expect(recorder.notices.isEmpty)
    }

    @Test func openThreadUsesTheScopedLoaderAndExistingOpenerAndPasteboard() async throws {
        let fixture = try Fixture()
        defer { fixture.clean() }
        let recorder = Recorder()
        let responder = fixture.responder(recorder, load: { id in
            recorder.loaded.append(id)
            return recorder.nextAction
        })
        recorder.nextAction = .url("https://example.test/threads/one")
        await responder.respond(to: ReminderNotificationCategory.openThread, request: Self.request())
        recorder.nextAction = .terminal(["codex", "resume", "session with spaces"])
        await responder.respond(to: ReminderNotificationCategory.openThread, request: Self.request())
        recorder.nextAction = .copy("thread-id", label: "Thread ID")
        await responder.respond(to: ReminderNotificationCategory.openThread, request: Self.request())
        recorder.nextAction = .url("file:///local")
        await responder.respond(to: ReminderNotificationCategory.openThread, request: Self.request())
        await responder.respond(to: ReminderNotificationCategory.openThread, request: Self.request(taskID: "invalid"))
        #expect(recorder.loaded == Array(repeating: Self.taskID, count: 4))
        #expect(recorder.urls.map(\.absoluteString) == ["https://example.test/threads/one"])
        #expect(recorder.copies == ["codex resume 'session with spaces'", "thread-id"])
        #expect(recorder.notices == ["The WorkLog thread could not be opened or copied."])
    }

    @Test func reportsMissingAndOfflineWorkLogsWithoutPerformingAnAction() async throws {
        let fixture = try Fixture()
        defer { fixture.clean() }
        let recorder = Recorder()
        await fixture.responder(recorder, load: { _ in nil }).respond(to: ReminderNotificationCategory.openThread, request: Self.request())
        await fixture.responder(recorder, load: { _ in throw SyncError.network }).respond(to: ReminderNotificationCategory.openThread, request: Self.request())
        #expect(recorder.urls.isEmpty && recorder.copies.isEmpty)
        #expect(recorder.notices == ["This task has no WorkLog thread to open.",
                                     "No WorkLog is cached for this task. Connect to the workspace to open its thread."])
    }

    @Test func doesNotOpenAWorkLogAfterTheWorkspaceChangesDuringTheLoad() async throws {
        let fixture = try Fixture()
        defer { fixture.clean() }
        let recorder = Recorder()
        let responder = fixture.responder(recorder, load: { _ in
            recorder.isCurrent = false
            return .url("https://example.test/threads/one")
        })
        await responder.respond(to: ReminderNotificationCategory.openThread, request: Self.request())
        #expect(recorder.urls.isEmpty && recorder.notices.isEmpty)
    }

    @Test(arguments: [(true, "normal", true), (false, "sensitive", true), (false, "normal", false)])
    func snoozeUsesScopedOneShotAndPreservesRedaction(originalRedacted: Bool, projectSensitivity: String, redact: Bool) async throws {
        let fixture = try Fixture()
        defer { fixture.clean() }
        let recorder = Recorder()
        let task = TaskRecord(id: Self.taskID, projectId: "p", rank: "a", statusCategory: "started", title: "Task title",
                              json: Data("{}".utf8))
        let project = ProjectRecord(id: "p", parentId: nil, name: "Project", isInbox: false, archivedAt: nil, updatedAt: nil,
                                    json: Data(#"{"sensitivity":"\#(projectSensitivity)"}"#.utf8))
        try await fixture.store.write {
            try $0.replaceProjection(.init(projects: [project], tasks: [task]), cursorSeq: "1", snapshotAt: "2027-01-15T08:00:00Z")
        }
        let responder = fixture.responder(recorder)
        await responder.respond(to: ReminderNotificationCategory.snooze, request: Self.request(isRedacted: originalRedacted))
        let additions = await fixture.center.additions
        let snooze = try #require(additions.first)
        let request = UserNotificationCenterClient.request(for: snooze)
        let identifier = "taskoid.snooze.\(Self.identity.key.rawValue).\(Self.taskID)"
        #expect(additions.count == 1)
        #expect(snooze.fireAt == Self.now.addingTimeInterval(900))
        #expect(snooze.identifier == identifier)
        #expect(request.content.title == (redact ? "Taskoid reminder" : task.title))
        #expect(request.content.subtitle.isEmpty && request.content.body.isEmpty)
        #expect(request.content.categoryIdentifier == ReminderNotificationCategory.identifier)
        #expect(request.content.userInfo["isSensitive"] as? Bool == redact)
        #expect(request.content.userInfo["storeKeyHash"] as? String == Self.identity.key.rawValue)
        #expect(request.content.userInfo["taskId"] as? String == Self.taskID)
        let trigger = try #require(request.trigger as? UNCalendarNotificationTrigger)
        #expect(!trigger.repeats && trigger.dateComponents.date == snooze.fireAt)
        try await fixture.scheduler.reconcile()
        #expect(await fixture.center.pendingNotificationRequests().map(\.identifier) == [identifier])
        await responder.respond(to: ReminderNotificationCategory.snooze, request: request)
        #expect(await fixture.center.additions.count == 2)
        await fixture.scheduler.purgeCachedContent()
        #expect(await fixture.center.pendingNotificationRequests().isEmpty)
        #expect(await fixture.center.deliveredPurges == 1)
        #expect(await fixture.center.authorizationRequests == 0)
        #expect(recorder.notices.isEmpty)
    }

    private static func request(taskID: String = taskID, key: StoreKey = identity.key, isRedacted: Bool = false,
                                identifier: String? = nil, category: String = ReminderNotificationCategory.identifier) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.categoryIdentifier = category
        content.userInfo = ["taskId": taskID, "storeKeyHash": key.rawValue, "isSensitive": isRedacted,
                            "url": "taskoid://view/today"]
        return UNNotificationRequest(identifier: identifier ?? "taskoid.reminder.\(key.rawValue).\(taskID)", content: content, trigger: nil)
    }

    private final class Recorder: LinkOpener, PasteboardWriter {
        var isCurrent = true
        var nextAction: EpicWorkLog.Action?
        var urls: [URL] = []
        var links: [DeepLink] = []
        var copies: [String] = []
        var loaded: [String] = []
        var notices: [String] = []

        func open(_ url: URL) -> Bool { urls.append(url); return true }
        func write(_ value: String) -> Bool { copies.append(value); return true }
    }

    @MainActor
    private struct Fixture {
        let folder: URL
        let store: GRDBTaskoidStore
        let center = InMemoryNotificationCenterClient(status: .authorized)
        let scheduler: ReminderScheduler

        init() throws {
            folder = FileManager.default.temporaryDirectory.appending(component: "taskoid-notification-test-\(UUID())")
            store = try GRDBTaskoidStore.open(at: folder.appending(component: "store.sqlite"), identity: identity,
                                              options: .init(observesSuspensionNotifications: false))
            scheduler = ReminderScheduler(store: store, center: center, now: { now })
        }

        func responder(_ recorder: Recorder, route: @escaping @MainActor (URL) async -> Void = { _ in },
                       load: @escaping @MainActor (String) async throws -> EpicWorkLog.Action? = { _ in nil }) -> NotificationResponder {
            NotificationResponder(storeKey: identity.key, isCurrent: { recorder.isCurrent }, route: route,
                                  loadWorkLogAction: load, actions: .init(links: recorder, pasteboard: recorder),
                                  scheduler: scheduler, showNotice: { recorder.notices.append($0) })
        }

        func clean() {
            try? store.close()
            try? FileManager.default.removeItem(at: folder)
        }
    }
}

private extension NotificationResponder {
    func respond(to action: String, request: UNNotificationRequest) async {
        await respond(to: .init(actionIdentifier: action, request: request))
    }
}
