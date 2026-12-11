import Foundation
import Synchronization
import TaskoidStore
@testable import TaskoidSync
import Testing

struct ShareCaptureReplayTests {
    @Test func aSecondStoreReplaysTheExtensionWriteOnceWithItsOriginalContext() async throws {
        let identity = SyncFixture.identity
        let suite = "taskoid-share-replay-\(UUID())"
        let folder = FileManager.default.temporaryDirectory.appending(path: suite)
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer {
            defaults.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: folder)
        }
        let location = StoreLocation(storesDirectory: folder, widgetsAvailable: true)
        let appStore = try GRDBTaskoidStore.open(location: location, identity: identity)
        defer { try? appStore.close() }
        let transport = FakeSyncTransport(scope: identity, snapshot: try SyncFixture.snapshot())
        let engine = try SyncEngine(store: appStore, transport: transport)
        try await engine.sync()
        let pointer = ActiveStoreKey(suiteName: suite)
        pointer.activate(identity.key)
        let writer = try #require(ExtensionCaptureWriter(location: location, activeStore: pointer))

        let capture = QuickCapture(text: "Release notes https://example.test/a%20b", referenceInstant: SyncFixture.now,
                                   timezone: "Europe/Warsaw", locale: .pl)
        let entry = try await capture.enqueueFromExtension(writer)
        #expect(await transport.sent.isEmpty)
        #expect(await transport.previews.isEmpty)
        #expect(entry.receiptBinding == nil && entry.firstAttemptAt == nil)

        let reopened = try GRDBTaskoidStore.open(location: location, identity: identity)
        defer { try? reopened.close() }
        #expect(try await reopened.outbox.entries() == [entry])
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CaptureCreateProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let http = try HTTPSyncTransport(scope: identity, workspaceSlug: "acme", sessionID: UUID(), host: "share-replay-test",
                                         receiptBinding: transport.receiptBinding, session: session)
        let nextLaunch = try SyncEngine(store: reopened, transport: CaptureReplayTransport(reads: transport, writes: http))
        let report = try #require(try await nextLaunch.poll())
        #expect(report.receipts[entry.clientMutationId]?.idempotentReplayed == false)
        try await engine.sync()
        #expect(await transport.sent.isEmpty)
        #expect(CaptureCreateProtocol.posts.withLock { $0 } == [entry.clientMutationId])
        let request = try #require(await transport.previews.first)
        #expect(request.text == capture.text && request.referenceInstant == SyncFixture.now)
        #expect(request.timezone == "Europe/Warsaw" && request.locale == .pl)
        #expect(try await appStore.outbox.entries().isEmpty)
    }
}

private struct CaptureReplayTransport: SyncTransport {
    let reads: FakeSyncTransport
    let writes: HTTPSyncTransport
    var scope: StoreIdentity { writes.scope }
    var receiptBinding: String { writes.receiptBinding }

    func verifyScope() async throws -> VerifiedScope { try await reads.verifyScope() }
    func hasChanges(since: String) async throws -> Bool { try await reads.hasChanges(since: since) }
    func snapshot() async throws -> SyncSnapshot { try await reads.snapshot() }
    func overview() async throws -> SyncOverview { await reads.overview() }
    func portfolio(_ query: PortfolioQuery) async throws -> SyncPortfolio { await reads.portfolio(query) }
    func previewQuick(_ request: QuickRequest) async throws -> QuickPreview { await reads.previewQuick(request) }
    func send(_ command: SyncCommand, idempotencyKey: String) async throws -> SyncReceipt {
        try await writes.send(command, idempotencyKey: idempotencyKey)
    }
}

private final class CaptureCreateProtocol: URLProtocol, @unchecked Sendable {
    static let posts = Mutex<[String]>([])

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            let url = try #require(request.url)
            try #require(request.httpMethod == "POST" && url.path() == "/api/v1/tasks/quick")
            let key = try #require(request.value(forHTTPHeaderField: "Idempotency-Key"))
            Self.posts.withLock { $0.append(key) }
            let fixture = try #require(Bundle.module.url(forResource: "quickCaptureCreate", withExtension: "json", subdirectory: "Fixtures"))
            let data = try Data(contentsOf: fixture)
            let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                                       headerFields: ["Content-Type": "application/json"]))
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
