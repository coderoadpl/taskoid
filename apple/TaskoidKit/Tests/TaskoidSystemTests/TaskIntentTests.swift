import Foundation
import Synchronization
import TaskoidStore
import Testing
@testable import TaskoidSync
@testable import TaskoidSystem

private struct IntentStoreFixture: Sendable {
    static let project = "prj_00000000000000000000000000"
    static let privateProject = "prj_00000000000000000000000001"
    static let unknownProject = "prj_00000000000000000000000002"
    static let malformedProject = "prj_00000000000000000000000003"
    static let absentProject = "prj_00000000000000000000000004"
    static let identity = StoreIdentity(origin: "https://example.test", principalId: "owner", workspaceId: "workspace")
    let folder: URL
    let suite: String
    let store: GRDBTaskoidStore
    let access: ActiveExtensionStore

    init() throws {
        suite = "taskoid-intent-test-\(UUID())"
        folder = FileManager.default.temporaryDirectory.appending(path: suite)
        let location = StoreLocation(storesDirectory: folder, widgetsAvailable: true)
        store = try GRDBTaskoidStore.open(location: location, identity: Self.identity, options: .init(observesSuspensionNotifications: false))
        let pointer = ActiveStoreKey(suiteName: suite)
        pointer.activate(Self.identity.key)
        access = ActiveExtensionStore(location: location, activeStore: pointer)
    }

    func close() {
        try? store.close()
        UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite)
        try? FileManager.default.removeItem(at: folder)
    }

    func populate(_ count: Int) async throws {
        let normal = Self.projectRecord(Self.project, name: "Project", body: #"{"sensitivity":"normal"}"#)
        let projects = [normal,
                        Self.projectRecord(Self.privateProject, name: "Private project", body: #"{"sensitivity":"sensitive"}"#),
                        Self.projectRecord(Self.unknownProject, name: "Unclassified", body: "{}"),
                        Self.projectRecord(Self.malformedProject, name: "Malformed", body: "{")]
        let tasks = (0..<count).map { Self.task($0, project: Self.project) }
        let otherTasks = [Self.privateProject, Self.unknownProject, Self.malformedProject, Self.absentProject].enumerated()
            .map { Self.task(60 + $0.offset, project: $0.element) }
        let rows = tasks.prefix(10).map { WidgetRow(entityId: $0.id, title: $0.title, subtitle: "2026-01-02", deepLink: DeepLink.task($0.id).url?.absoluteString) }
        let overview = SyncOverview(projects: [], epics: [], blocked: [], needsDecision: tasks.map {
            .init(id: $0.id, ref: "PRJ-1", title: $0.title, projectId: $0.projectId, reasons: [.agentQuestion])
        }, activeWorkLogs: [], unroutedWorkLogs: [])
        let cached = try ReadModelRecord(kind: "overview", key: "", json: JSONEncoder().encode(overview), fetchedAt: .now)
        try await store.write { transaction in
            try transaction.replaceProjection(.init(projects: projects, tasks: tasks + otherTasks), cursorSeq: "1", snapshotAt: "fixture")
            try transaction.setMeta(.workspaceSlug, "demo")
            try transaction.putReadModel(cached)
            for kind in [WidgetKind.today, .needsDecision] { try transaction.rewriteWidgets(kind, rows: rows) }
            try transaction.rewriteWidgets(.nextTask, rows: Array(rows.prefix(1)))
            try transaction.rewriteProjectCatalog([WidgetProjectSummary(normal)])
            try transaction.rewriteProjectWidgets([Self.project: rows])
        }
    }

    static func id(_ index: Int) -> String { "tsk_\(String(format: "%026d", index))" }

    static func task(_ index: Int, project: String) -> TaskRecord {
        TaskRecord(id: id(index), projectId: project, rank: String(format: "%03d", index), statusCategory: "unstarted",
                   title: "Weekly report \(index)", description: "Reconcile budget", dueDate: "2026-01-02",
                   json: Data(#"{"ref":"PRJ-1","version":7,"priority":2,"blocked":false}"#.utf8))
    }

    static func projectRecord(_ id: String, name: String, body: String) -> ProjectRecord {
        .init(id: id, parentId: nil, name: name, isInbox: false, archivedAt: nil, updatedAt: nil, json: Data(body.utf8))
    }

    func addSubtask(_ index: Int, of parent: Int, category: String) async throws {
        let base = Self.task(index, project: Self.project)
        let body = #"{"ref":"PRJ-2","version":3,"priority":2,"blocked":false}"#
        try await store.write { transaction in
            let projects = try transaction.projects()
            let subtask = TaskRecord(id: base.id, projectId: base.projectId, parentId: Self.id(parent), rank: base.rank, statusCategory: category, title: base.title,
                                     description: base.description, dueDate: nil, json: Data(body.utf8))
            try transaction.replaceProjection(.init(projects: projects, tasks: transaction.tasks() + [subtask]), cursorSeq: "2", snapshotAt: "fixture",
                                              clearWidgets: false)
        }
    }

    func completion(_ index: Int, key: StoreKey = Self.identity.key) -> CompleteTaskIntent {
        CompleteTaskIntent(task: .init(key: key, taskID: Self.id(index), title: "Weekly report \(index)"))
    }
}

@Suite struct OpenQuickCaptureIntentTests {
    @Test @MainActor func opensAnEmptyCaptureWithoutWritingToTheOutbox() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(1)
        let opened = Mutex<[URL]>([])
        let intent = OpenQuickCaptureIntent(opener: QuickCaptureOpener { url in
            opened.withLock { $0.append(url) }
            return true
        })
        _ = try await intent.perform()
        #expect(opened.withLock { $0.map(\.absoluteString) } == ["taskoid://add"])
        #expect(try await fixture.store.outbox.entries().isEmpty)
    }
}

@Suite struct CompleteTaskIntentTests {
    @Test func restartAfterSQLitePurgeReloadsPrivateTimelinesBeforeRecordingTheEmptyHashes() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(2)
        let history = WidgetReloadHistory(directory: fixture.folder)
        let source = WidgetTimelineSource(store: fixture.access)
        await TaskoidWidgetReloadGate(source: source, history: history, reload: { _ in }).reloadIfChanged()
        let populated = try history.read()
        let affected = TaskoidWidgetKind.allCases.filter { populated[$0.rawValue]?.isEmpty == false }
        #expect(Set(affected) == Set(TaskoidWidgetKind.taskCompletionKinds))

        try await fixture.store.write { try $0.purgeCachedContent() }
        #expect(try history.read() == populated)
        let reloads = Mutex<[TaskoidWidgetKind]>([])
        let restarted = TaskoidWidgetReloadGate(source: source, history: history, reload: { kind in
            #expect((try? history.read()[kind.rawValue]) == populated[kind.rawValue])
            reloads.withLock { $0.append(kind) }
        })
        #expect(reloads.withLock { $0 }.isEmpty)
        await restarted.reloadIfChanged()
        await restarted.reloadIfChanged()
        #expect(reloads.withLock { $0 } == affected)
        #expect(try history.read().values.allSatisfy(\.isEmpty))
    }

    @Test func appReloadsRevertedProjectionAfterIndependentIntentInvalidatesItsHistory() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(2)
        let history = WidgetReloadHistory(directory: fixture.folder)
        let source = WidgetTimelineSource(store: fixture.access)
        let appReloads = Mutex<[TaskoidWidgetKind]>([])
        let gate = TaskoidWidgetReloadGate(source: source, history: history, reload: { kind in appReloads.withLock { $0.append(kind) } })
        await gate.reloadIfChanged()
        appReloads.withLock { $0.removeAll() }
        let initial = try #require(source.read()).rows[.nextTask]

        try await fixture.completion(0).complete(in: fixture.access) { _ in }
        #expect(source.read()?.rows[.nextTask] != initial)
        let queued = try #require(try await fixture.store.outbox.entries().first?.id)
        let claim = try #require(try await fixture.store.outbox.claim(id: queued, lease: .init(owner: "test", duration: 90), now: .now))
        #expect(try await fixture.store.outbox.block(id: queued, claim: claim, reason: "rejected"))
        try await fixture.populate(2)
        #expect(source.read()?.rows[.nextTask] == initial)

        await gate.reloadIfChanged()
        await gate.reloadIfChanged()
        #expect(Set(appReloads.withLock { $0 }) == Set(TaskoidWidgetKind.taskCompletionKinds))
        #expect(appReloads.withLock { $0.count } == TaskoidWidgetKind.taskCompletionKinds.count)
    }

    @Test func completionIsVisibleInEveryProjectionBeforeTimelineReload() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(2)
        let reloads = Mutex<[TaskoidWidgetKind]>([])
        let key = IntentStoreFixture.identity.key
        let before = try await fixture.store.meta()[.projectionRevision]
        #expect(try await fixture.store.widgetSnapshot(.nextTask).rows.map(\.entityId) == [IntentStoreFixture.id(0)])
        try await fixture.completion(0).complete(in: fixture.access) { kind in
            let source = WidgetTimelineSource(store: fixture.access)
            #expect(source.read(kind: kind)?.rows[kind]?.map(\.id) == [IntentStoreFixture.id(1)])
            #expect((try? fixture.access.read { _, transaction in try transaction.pendingCompletionIDs() }) == [IntentStoreFixture.id(0)])
            reloads.withLock { $0.append(kind) }
        }
        #expect(reloads.withLock { $0 } == [.today, .nextTask, .project, .needsDecision])
        let row = try #require(try await fixture.store.outbox.entries().first)
        #expect(row.kind == .completeTask && row.state == .queued && row.receiptBinding == nil && row.firstAttemptAt == nil)
        let payload = try JSONSerialization.jsonObject(with: row.payload) as? [String: Any]
        #expect(payload?["ifMatch"] as? String == "\"7\"")
        #expect(try await fixture.store.meta()[.projectionRevision] != before)
        #expect(fixture.access.activeStore.current == key)
        await #expect(throws: SyncError.busy) {
            try await fixture.completion(0).complete(in: fixture.access) { _ in Issue.record("Duplicate write reloaded widgets") }
        }
        #expect(try await fixture.store.outbox.entries() == [row])
    }

    @Test func openSubtaskRefusesCompletionAndExplainsItInTheWidgetForAMinute() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(1)
        try await fixture.addSubtask(1, of: 0, category: "started")
        let before = try await fixture.store.widgetSnapshot(.nextTask).rows
        let now = Date(timeIntervalSince1970: 1_767_312_000)
        let message = try #require(TaskIntentFailure.openSubtasks.errorDescription)
        #expect(String(localized: TaskIntentFailure.openSubtasks.localizedStringResource) == message)

        let reloads = Mutex<[TaskoidWidgetKind]>([])
        await #expect(throws: TaskIntentFailure.openSubtasks) {
            try await fixture.completion(0).complete(in: fixture.access, now: now) { kind in reloads.withLock { $0.append(kind) } }
        }
        #expect(reloads.withLock { $0 } == TaskoidWidgetKind.taskCompletionKinds.filter(\.supportsCompletion))
        #expect(try await fixture.store.outbox.entries().isEmpty)
        #expect(try await fixture.store.widgetSnapshot(.nextTask).rows == before)

        let source = WidgetTimelineSource(store: fixture.access)
        let timeline = TaskoidWidgetProvider(kind: .nextTask, source: source, now: { now }).timeline()
        #expect(timeline.entries.map(\.date) == [now, now.addingTimeInterval(60)])
        #expect(timeline.entries.map { entry in entry.rows.first.flatMap(entry.refusalMessage) } == [message, nil])
        let today = TaskoidWidgetProvider(kind: .today, source: source, now: { now }).timeline()
        #expect(today.entries.map(\.date) == today.entries.map(\.date).sorted())
        #expect(today.entries.last?.rows.allSatisfy { today.entries.last?.refusalMessage(for: $0) == nil } == true)
    }

    @Test func closedOrLocallyCompletedSubtasksAllowCompletion() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(1)
        try await fixture.addSubtask(1, of: 0, category: "completed")
        try await fixture.addSubtask(2, of: 1, category: "started")
        await #expect(throws: TaskIntentFailure.openSubtasks) { try await fixture.completion(0).complete(in: fixture.access) { _ in } }
        try await fixture.completion(2).complete(in: fixture.access) { _ in }
        #expect(WidgetCompletionRefusal.read(in: fixture.folder) == nil)
        try await fixture.completion(0).complete(in: fixture.access) { _ in }
        #expect(try await fixture.store.outbox.entries().map(\.kind) == [.completeTask, .completeTask])
    }

    @Test func unsentSubtaskRefusesCompletion() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(1)
        let subtask = try SyncCommand.createTask(.init(title: "Offline subtask", parentId: IntentStoreFixture.id(0)))
            .entry(createdAt: .now, mutationID: UUID())
        try await fixture.store.write { _ = try $0.enqueue(subtask) }
        await #expect(throws: TaskIntentFailure.openSubtasks) { try await fixture.completion(0).complete(in: fixture.access) { _ in } }
        #expect(try await fixture.store.outbox.entries().map(\.kind) == [.createTask])
    }

    @Test func acknowledgedCompletionRejectsDuplicateAndIsExcludedFromQueries() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(2)
        try await fixture.completion(0).complete(in: fixture.access) { _ in }
        let row = try #require(try await fixture.store.outbox.entries().first)
        let id = try #require(row.id)
        let claim = try #require(try await fixture.store.outbox.claim(id: id, lease: .init(owner: "test", duration: 90), now: .now))
        try #require(try await fixture.store.outbox.acknowledge(id: id, claim: claim, result: Data("{}".utf8)))
        let acknowledged = try await fixture.store.outbox.entries()
        #expect(acknowledged.map(\.state) == [.acknowledged])

        let query = TaskQuery(store: fixture.access)
        let ids = (0...1).map { fixture.completion($0).task.id }
        #expect(try await query.entities(for: ids).map(\.id) == [ids[1]])
        #expect(try await query.entities(matching: "week").map(\.id) == [ids[1]])
        await #expect(throws: SyncError.busy) {
            try await fixture.completion(0).complete(in: fixture.access) { _ in Issue.record("Acknowledged completion reloaded widgets") }
        }
        #expect(try await fixture.store.outbox.entries() == acknowledged)
    }

    @Test func revocationNonNormalAndStaleSelectionsRejectWithoutSideEffects() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(1)
        let other = StoreIdentity(origin: "https://other.example.test", principalId: "owner", workspaceId: "workspace").key
        await #expect(throws: ExtensionCaptureWriter.Failure.workspaceUnavailable) {
            try await fixture.completion(0, key: other).complete(in: fixture.access) { _ in Issue.record("Stale selection reloaded widgets") }
        }
        for index in 60...64 {
            await #expect(throws: SyncError.invalidCommand) {
                try await fixture.completion(index).complete(in: fixture.access) { _ in Issue.record("Invalid completion reloaded widgets") }
            }
        }
        try await fixture.store.write { try $0.setMeta(.accessRevoked, "true") }
        await #expect(throws: ExtensionCaptureWriter.Failure.workspaceUnavailable) {
            try await fixture.completion(0).complete(in: fixture.access) { _ in Issue.record("Revoked workspace reloaded widgets") }
        }
        #expect(try await fixture.store.outbox.entries().isEmpty)
    }

    @Test func fiftyCompletionsInterleaveWithWALReaderAndTimelineReloads() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(50)
        let reader = try #require(try WidgetProjectionReader.open(at: fixture.store.databaseURL))
        defer { try? reader.close() }
        let progress = Mutex(0)
        let reloads = Mutex(0)
        let tables: [WidgetKind] = [.today, .needsDecision, .nextTask]
        let scope = ScopedEntityID(key: IntentStoreFixture.identity.key, resource: IntentStoreFixture.project)
        let readReady = AsyncStream<Void>.makeStream()
        let writeCommitted = AsyncStream<Void>.makeStream()
        let read = Task.detached {
            defer { readReady.continuation.finish() }
            var rows: [String] = []
            for await _ in writeCommitted.stream {
                let presentation = try #require(try reader.visiblePresentation(for: tables, projectID: scope.resource, includeProject: true))
                rows = presentation.projectRows.map(\.entityId)
                #expect((presentation.rows[.today] ?? []).map(\.entityId) == rows)
                #expect((presentation.rows[.needsDecision] ?? []).map(\.entityId) == rows)
                #expect((presentation.rows[.nextTask] ?? []).map(\.entityId) == Array(rows.prefix(1)))
                progress.withLock { $0 += 1 }
                readReady.continuation.yield(())
            }
            return rows
        }
        defer { writeCommitted.continuation.finish(); readReady.continuation.finish() }
        var ready = readReady.stream.makeAsyncIterator()
        for index in 0..<50 {
            try await fixture.completion(index).complete(in: fixture.access) { kind in
                let source = WidgetTimelineSource(store: fixture.access)
                let provider = TaskoidWidgetProvider(kind: kind, source: source, now: { Date(timeIntervalSince1970: 1_767_312_000) })
                let entry = provider.timeline(project: kind == .project ? scope.value : nil).entries.first
                #expect(entry?.rows.contains { $0.id == IntentStoreFixture.id(index) } == false)
                reloads.withLock { $0 += 1 }
            }
            writeCommitted.continuation.yield(())
            if index % 5 == 0 { _ = await ready.next() }
        }
        writeCommitted.continuation.finish()
        #expect(try await read.value.isEmpty)
        #expect(progress.withLock { $0 } == 50)
        #expect(reloads.withLock { $0 } == 200)
        let entries = try await fixture.store.outbox.entries()
        #expect(entries.count == 50 && Set(entries.map(\.clientMutationId)).count == 50)
    }
}

@Suite struct CreateTaskIntentTests {
    @Test func storesSanitizedLiteralTitleWithoutOpeningAppOrParsingAssignments() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(1)
        let intent = CreateTaskIntent()
        intent.taskTitle = "  Fix\u{202E}\u{2069}\u{0}\n assign:agent:example  "
        let row = try await intent.create(in: fixture.access)
        #expect(!CreateTaskIntent.openAppWhenRun)
        #expect(row.kind == .createTask && row.state == .queued && row.rawText == nil)
        let payload = try JSONSerialization.jsonObject(with: row.payload) as? [String: Any]
        #expect(payload?.keys.sorted() == ["title"])
        #expect(payload?["title"] as? String == "Fix assign:agent:example")
        #expect(try await fixture.store.outbox.entries() == [row])
    }

    @Test func rejectsEmptyOverlongAndRevokedWrites() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(0)
        let intent = CreateTaskIntent()
        for title in ["\u{202E} \n", String(repeating: "a", count: 501)] {
            intent.taskTitle = title
            await #expect(throws: TaskIntentFailure.invalidTitle) { try await intent.create(in: fixture.access) }
        }
        try await fixture.store.write { try $0.setMeta(.accessRevoked, "true") }
        intent.taskTitle = "Valid title"
        await #expect(throws: ExtensionCaptureWriter.Failure.workspaceUnavailable) { try await intent.create(in: fixture.access) }
        #expect(try await fixture.store.outbox.entries().isEmpty)
    }
}

@Suite struct TaskQueryTests {
    @Test func openTaskRejectsOldEntityAfterWorkspaceSwitchOrSensitivityChange() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(1)
        let first = IntentStoreFixture.identity
        let second = StoreIdentity(origin: first.origin, principalId: first.principalId, workspaceId: "another-workspace")
        let otherStore = try GRDBTaskoidStore.open(location: fixture.access.location, identity: second)
        defer { try? otherStore.close() }
        let local = try await fixture.store.workspaceProjection()
        try await otherStore.write { transaction in
            try transaction.replaceProjection(.init(projects: local.projects, tasks: local.tasks), cursorSeq: "1", snapshotAt: "fixture")
            try transaction.setMeta(.workspaceSlug, "other")
        }
        let query = TaskQuery(store: fixture.access)
        let entity = try #require(try await query.entities(matching: "week").first)
        let originalURL = try #require(try await query.url(for: entity))
        #expect(try DeepLinkParser.parse(originalURL) == .scopedTask(IntentStoreFixture.id(0), storeKey: first.key.rawValue))

        fixture.access.activeStore.activate(second.key)
        #expect(try await query.url(for: entity) == nil)
        let otherEntity = try #require(try await query.entities(matching: "week").first)
        #expect(try await query.url(for: otherEntity) != nil)

        fixture.access.activeStore.activate(first.key)
        let sensitive = IntentStoreFixture.projectRecord(IntentStoreFixture.project, name: "Private", body: #"{"sensitivity":"sensitive"}"#)
        try await fixture.store.write { transaction in
            try transaction.replaceProjection(.init(projects: [sensitive], tasks: local.tasks), cursorSeq: "2", snapshotAt: "fixture")
        }
        #expect(try await query.url(for: entity) == nil)
    }

    @Test func omitsSensitiveUnknownMalformedMissingAndRevokedProjects() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(1)
        let query = TaskQuery(store: fixture.access)
        let ids = [0, 60, 61, 62, 63].map { fixture.completion($0).task.id }
        #expect(try await query.entities(for: ids).map(\.id) == [ids[0]])
        let results = try await query.entities(matching: "week budg")
        #expect(results.map(\.id) == [ids[0]])
        let entity = try #require(results.first)
        #expect(try await query.url(for: entity) == DeepLink.scopedTask(IntentStoreFixture.id(0), storeKey: IntentStoreFixture.identity.key.rawValue).url)
        let projects = WidgetProjectQuery(store: fixture.access)
        #expect(try await projects.suggestedEntities().map(\.name) == ["Project"])
        #expect(try await projects.entities(matching: "Private").isEmpty)
        try await fixture.store.write { try $0.setMeta(.accessRevoked, "true") }
        await #expect(throws: TaskIntentFailure.unavailable) { try await query.entities(for: ids) }
        await #expect(throws: TaskIntentFailure.unavailable) { try await query.entities(matching: "week") }
        #expect(try await query.url(for: entity) == nil)
        #expect(try await projects.suggestedEntities().isEmpty)
    }

    @Test func reportsAMissingWorkspaceOrAnUnreadableStoreInsteadOfNoResults() async throws {
        await #expect(throws: TaskIntentFailure.unavailable) { try await TaskQuery(store: nil).entities(matching: "week") }
        await #expect(throws: TaskIntentFailure.unavailable) { try await TaskQuery(store: nil).entities(for: ["task"]) }

        let suite = "taskoid-intent-corrupt-\(UUID())"
        let folder = FileManager.default.temporaryDirectory.appending(path: suite)
        defer {
            UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: folder)
        }
        let location = StoreLocation(storesDirectory: folder, widgetsAvailable: true)
        let key = IntentStoreFixture.identity.key
        let database = location.databaseURL(for: key)
        try FileManager.default.createDirectory(at: database.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(repeating: 0x5A, count: 8192).write(to: database)
        let pointer = ActiveStoreKey(suiteName: suite)
        pointer.activate(key)
        let query = TaskQuery(store: ActiveExtensionStore(location: location, activeStore: pointer))
        await #expect(throws: TaskIntentFailure.storeUnreadable) { try await query.entities(matching: "week") }
        let entity = TaskEntity(key: key, taskID: IntentStoreFixture.id(0), title: "Task")
        await #expect(throws: TaskIntentFailure.storeUnreadable) { try await query.url(for: entity) }
    }
}

@Suite struct SearchTasksIntentTests {
    @Test func returnsNormalProjectEntitiesFromFtsPrefixSearch() async throws {
        let fixture = try IntentStoreFixture()
        defer { fixture.close() }
        try await fixture.populate(2)
        let intent = SearchTasksIntent()
        intent.text = "reconcile budg"
        let results = try await intent.search(using: .init(store: fixture.access))
        #expect(results.map(\.title) == ["Weekly report 0", "Weekly report 1"])
        intent.text = "#?!"
        #expect(try await intent.search(using: .init(store: fixture.access)).isEmpty)
    }
}
