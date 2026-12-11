import Foundation
import Synchronization
import TaskoidStore
import Testing
@testable import TaskoidSync
@testable import TaskoidSystem

struct WidgetCompletionReplayTests {
    @Test(arguments: [false, true])
    func extensionOverlaySurvivesOrSupersedesReadOnlyRefreshAndReplaysOnce(interleave: Bool) async throws {
        let identity = SyncFixture.identity
        let suite = "taskoid-widget-replay-\(UUID())"
        let folder = FileManager.default.temporaryDirectory.appending(path: suite)
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer {
            defaults.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: folder)
        }
        let location = StoreLocation(storesDirectory: folder, widgetsAvailable: true)
        let appStore = try GRDBTaskoidStore.open(location: location, identity: identity)
        defer { try? appStore.close() }
        var snapshot = try SyncFixture.snapshot()
        let taskID = "tsk_00000000000000000000000000"
        snapshot.snapshot.tasks[0].id = taskID
        snapshot.snapshot.tasks[0].version = 2
        let transport = FakeSyncTransport(scope: identity, snapshot: snapshot, receiptBinding: appStore.installID)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [WidgetCompleteProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let http = try HTTPSyncTransport(scope: identity, workspaceSlug: "acme", sessionID: UUID(), host: "widget-replay-test",
                                         receiptBinding: transport.receiptBinding, session: session)
        let engine = try SyncEngine(store: appStore, transport: SplitReplayTransport(reads: transport, writes: http))
        try await engine.sync()
        let pointer = ActiveStoreKey(suiteName: suite)
        pointer.activate(identity.key)
        let intent = CompleteTaskIntent(task: .init(key: identity.key, taskID: taskID, title: "Seed task"))
        let extensionStore = ActiveExtensionStore(location: location, activeStore: pointer)
        if interleave {
            let reached = AsyncStream<Void>.makeStream()
            let resume = AsyncStream<Void>.makeStream()
            defer { resume.continuation.finish() }
            await transport.onSnapshot {
                reached.continuation.yield(())
                for await _ in resume.stream { break }
            }
            let refresh = Task {
                defer { reached.continuation.finish() }
                try await engine.refreshForDeepLink()
            }
            var paused = reached.stream.makeAsyncIterator()
            try #require(await paused.next() != nil)
            try await intent.complete(in: extensionStore) { _ in }
            #expect(try await appStore.widgetSnapshot(.today).rows.isEmpty)
            resume.continuation.finish()
            await #expect(throws: SyncError.superseded) { try await refresh.value }
            await transport.onSnapshot {}
        } else {
            let before = await transport.operations
            try await intent.complete(in: extensionStore) { _ in }
            #expect(await transport.operations == before)
            try await engine.refreshForDeepLink()
        }
        let entry = try #require(try await appStore.outbox.entries().first)
        let repository = try WorkspaceRepository(store: appStore, transport: transport, timezone: "UTC")
        let local = try await repository.local()
        #expect(local.tasks.first?.isClosed == true && local.tasks.first?.pending == true)
        #expect(local.confirmedTasks.first?.isClosed == false)
        #expect(try await appStore.widgetSnapshot(.today).rows.isEmpty)
        #expect(try await appStore.widgetSnapshot(.nextTask).rows.isEmpty)

        snapshot.snapshot.tasks[0].statusCategory = "completed"
        snapshot.snapshot.tasks[0].version = 3
        await transport.setSnapshot(snapshot)
        let report = try await engine.sync()
        #expect(report.receipts[entry.clientMutationId]?.idempotentReplayed == false)
        #expect(try await engine.sync().receipts.isEmpty)
        #expect(WidgetCompleteProtocol.keys.withLock { $0.filter { $0 == entry.clientMutationId } } == [entry.clientMutationId])
        #expect(try await appStore.outbox.entries().isEmpty)
        let confirmed = try await repository.local().tasks.first
        #expect(confirmed?.isClosed == true && confirmed?.pending == false && confirmed?.etag == "\"3\"")
    }

    @Test func discardingQueuedWidgetCompletionRestoresProjectionBeforeNotifying() async throws {
        let identity = SyncFixture.identity
        let suite = "taskoid-widget-discard-\(UUID())"
        let folder = FileManager.default.temporaryDirectory.appending(path: suite)
        defer {
            UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: folder)
        }
        let location = StoreLocation(storesDirectory: folder, widgetsAvailable: true)
        let store = try GRDBTaskoidStore.open(location: location, identity: identity)
        defer { try? store.close() }
        let pointer = ActiveStoreKey(suiteName: suite)
        pointer.activate(identity.key)
        let extensionStore = ActiveExtensionStore(location: location, activeStore: pointer)
        let taskID = "tsk_00000000000000000000000000"
        var snapshot = try SyncFixture.snapshot()
        snapshot.snapshot.tasks[0].id = taskID
        let transport = FakeSyncTransport(scope: identity, snapshot: snapshot, receiptBinding: store.installID)
        let observed = Mutex<[[String]]>([])
        let repository = try WorkspaceRepository(store: store, transport: transport, timezone: "UTC", effects: .init(widgetsChanged: {
            let rows = try? await store.widgetSnapshot(.nextTask).rows
            observed.withLock { $0.append(rows?.map(\.entityId) ?? []) }
        }))
        try await repository.engine.sync()
        let intent = CompleteTaskIntent(task: .init(key: identity.key, taskID: taskID, title: "Seed task"))
        try await intent.complete(in: extensionStore) { _ in }
        #expect(try await store.widgetSnapshot(.today).rows.isEmpty)
        #expect(try await store.widgetSnapshot(.nextTask).rows.isEmpty)
        let pending = try #require(try await repository.local().pending.first)
        try await repository.discard(pending)

        #expect(try await store.widgetSnapshot(.today).rows.map(\.entityId) == [taskID])
        #expect(try await store.widgetSnapshot(.nextTask).rows.map(\.entityId) == [taskID])
        #expect(try await store.outbox.entries().isEmpty)
        #expect(observed.withLock { $0 } == [[taskID], [taskID]])
        let poll = try await repository.engine.poll()
        #expect(poll == nil)
        #expect(await transport.sent.isEmpty)
    }
}

private final class WidgetCompleteProtocol: URLProtocol, @unchecked Sendable {
    static let keys = Mutex<[String]>([])

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            let url = try #require(request.url)
            try #require(request.httpMethod == "POST" && url.path() == "/api/v1/tasks/tsk_00000000000000000000000000/complete")
            try #require(request.value(forHTTPHeaderField: "If-Match") == "\"2\"")
            let key = try #require(request.value(forHTTPHeaderField: "Idempotency-Key"))
            Self.keys.withLock { $0.append(key) }
            let fixture = try #require(Bundle.module.url(forResource: "widgetComplete", withExtension: "json", subdirectory: "Fixtures"))
            let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                                       headerFields: ["Content-Type": "application/json", "ETag": "\"3\""]))
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: try Data(contentsOf: fixture))
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
