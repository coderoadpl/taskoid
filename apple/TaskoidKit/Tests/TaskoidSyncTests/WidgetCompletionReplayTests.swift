import Foundation
import Synchronization
import TaskoidStore
import Testing
@testable import TaskoidSync

struct WidgetCompletionReplayTests {
    @Test func extensionOverlaySurvivesReadOnlyRefreshAndReplaysUsingTheConditionalHeader() async throws {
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
        let engine = try SyncEngine(store: appStore, transport: transport)
        try await engine.sync()
        let before = await transport.operations
        let pointer = ActiveStoreKey(suiteName: suite)
        pointer.activate(identity.key)
        let entry = try ExtensionTaskCommands.complete(id: taskID, storeKey: identity.key,
                                                       in: .init(location: location, activeStore: pointer))
        #expect(await transport.operations == before)
        let repository = try WorkspaceRepository(store: appStore, transport: transport, timezone: "UTC")
        let local = try await repository.local()
        #expect(local.tasks.first?.isClosed == true && local.tasks.first?.pending == true)
        #expect(local.confirmedTasks.first?.isClosed == false)
        #expect(try await appStore.widgetSnapshot(.today).rows.isEmpty)
        try await engine.refreshForDeepLink()
        #expect(try await appStore.widgetSnapshot(.today).rows.isEmpty)
        #expect(try await repository.local().tasks.first?.isClosed == true)

        snapshot.snapshot.tasks[0].statusCategory = "completed"
        snapshot.snapshot.tasks[0].version = 3
        await transport.setSnapshot(snapshot)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [WidgetCompleteProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let http = try HTTPSyncTransport(scope: identity, workspaceSlug: "acme", sessionID: UUID(), host: "widget-replay-test",
                                         receiptBinding: transport.receiptBinding, session: session)
        let replay = try SyncEngine(store: appStore, transport: SplitReplayTransport(reads: transport, writes: http))
        let report = try #require(try await replay.poll())
        #expect(report.receipts[entry.clientMutationId]?.idempotentReplayed == false)
        #expect(WidgetCompleteProtocol.keys.withLock { $0.filter { $0 == entry.clientMutationId } } == [entry.clientMutationId])
        #expect(try await appStore.outbox.entries().isEmpty)
        let confirmed = try await repository.local().tasks.first
        #expect(confirmed?.isClosed == true && confirmed?.pending == false && confirmed?.etag == "\"3\"")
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
