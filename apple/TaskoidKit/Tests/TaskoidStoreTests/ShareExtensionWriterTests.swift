import Foundation
import GRDB
@testable import TaskoidStore
import Testing

@Suite(.storeExclusive)
struct ShareExtensionWriterTests {
    @Test(arguments: [false, true]) func queueIsClosedBeforeCallerResumes(fail: Bool) throws {
        let folder = try TemporaryDirectory()
        let store = try GRDBTaskoidStore.open(at: folder.databaseURL, identity: StoreFixture.identity)
        defer { try? store.close() }
        var readAfterClose: (() throws -> Void)?
        let outcome = Result {
            try ExtensionCaptureWriter.withQueue(at: folder.databaseURL) { queue in
                readAfterClose = { try queue.read { _ in () } }
                if fail { throw ExtensionCaptureWriter.Failure.invalidCapture }
                return true
            }
        }
        if fail {
            #expect(throws: ExtensionCaptureWriter.Failure.invalidCapture) { try outcome.get() }
        } else {
            #expect(try outcome.get())
        }
        let read = try #require(readAfterClose)
        #expect(throws: (any Error).self) { try read() }
    }

    @Test func writesOnlyToThePinnedActiveVerifiedStore() async throws {
        let folder = try TemporaryDirectory()
        let location = StoreLocation(storesDirectory: folder.url, widgetsAvailable: true)
        let suite = "taskoid-share-writer-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let pointer = ActiveStoreKey(suiteName: suite)
        let identity = StoreFixture.identity
        pointer.activate(identity.key)
        #expect(ExtensionCaptureWriter(location: location, activeStore: pointer) == nil)
        #expect(try FileManager.default.contentsOfDirectory(atPath: folder.url.path()).isEmpty)

        let store = try GRDBTaskoidStore.open(location: location, identity: identity)
        defer { try? store.close() }
        #expect(ExtensionCaptureWriter(location: location, activeStore: pointer) == nil)
        try await store.write { try $0.setMeta(.workspaceSlug, "demo") }
        let writer = try #require(ExtensionCaptureWriter(location: location, activeStore: pointer))
        let entry = NewOutboxEntry(kind: .quickCapture, payload: Data("{}".utf8), rawText: "Link", createdAt: .now)
        #expect(writer.workspaceSlug == "demo")
        let originalMetadata = try await store.meta()
        let row = try writer.enqueue(entry)
        #expect(try await store.outbox.entries() == [row])
        #expect(row.kind == .quickCapture && row.state == .queued && row.rawText == "Link")
        #expect(try await store.meta() == originalMetadata)
        #expect(defaults.persistentDomain(forName: suite)?.keys.sorted() == [ActiveStoreKey.defaultsKey])

        let other = StoreIdentity(origin: identity.origin, principalId: "another-user", workspaceId: identity.workspaceId)
        pointer.activate(other.key)
        #expect(throws: ExtensionCaptureWriter.Failure.workspaceUnavailable) { try writer.enqueue(entry) }
        #expect(!FileManager.default.fileExists(atPath: location.databaseURL(for: other.key).path()))
        pointer.activate(identity.key)
        try await store.write { try $0.setMeta(.accessRevoked, "true") }
        #expect(throws: ExtensionCaptureWriter.Failure.workspaceUnavailable) { try writer.enqueue(entry) }
        #expect(try await store.outbox.entries() == [row])
    }

    @Test(arguments: ["DELETE FROM grdb_migrations WHERE identifier = 'v2'", "INSERT INTO grdb_migrations VALUES ('future')"])
    func rejectsIncompleteOrSupersededSchemas(sql: String) async throws {
        let folder = try TemporaryDirectory()
        let location = StoreLocation(storesDirectory: folder.url, widgetsAvailable: true)
        let suite = "taskoid-share-schema-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let pointer = ActiveStoreKey(suiteName: suite)
        pointer.activate(StoreFixture.identity.key)
        let store = try GRDBTaskoidStore.open(location: location, identity: StoreFixture.identity)
        defer { try? store.close() }
        try await store.write { try $0.setMeta(.workspaceSlug, "demo") }
        let writer = try #require(ExtensionCaptureWriter(location: location, activeStore: pointer))
        try await store.pool.write { try $0.execute(sql: sql) }
        #expect(ExtensionCaptureWriter(location: location, activeStore: pointer) == nil)
        let entry = NewOutboxEntry(kind: .quickCapture, payload: Data(), rawText: "A draft", createdAt: .now)
        #expect(throws: ExtensionCaptureWriter.Failure.workspaceUnavailable) { try writer.enqueue(entry) }
        #expect(try await store.outbox.entries().isEmpty)
    }

    @Test(arguments: ["DELETE FROM grdb_migrations WHERE identifier = 'v3'", "INSERT INTO grdb_migrations VALUES ('future')"])
    func rejectsIntentTransactionsForIncompleteOrSupersededSchemas(sql: String) async throws {
        let folder = try TemporaryDirectory()
        let location = StoreLocation(storesDirectory: folder.url, widgetsAvailable: true)
        let suite = "taskoid-intent-schema-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let pointer = ActiveStoreKey(suiteName: suite)
        pointer.activate(StoreFixture.identity.key)
        let store = try GRDBTaskoidStore.open(location: location, identity: StoreFixture.identity)
        defer { try? store.close() }
        try await store.write { try $0.setMeta(.workspaceSlug, "demo") }
        try await store.pool.write { try $0.execute(sql: sql) }
        let writer = ActiveExtensionStore(location: location, activeStore: pointer)
        let entry = NewOutboxEntry(kind: .createTask, payload: Data(), createdAt: .now)
        #expect(throws: ExtensionCaptureWriter.Failure.workspaceUnavailable) { try writer.write { try $0.enqueue(entry) } }
        #expect(try await store.outbox.entries().isEmpty)
    }

    @Test func serializesRevocationWithAnIndependentWriter() async throws {
        let folder = try TemporaryDirectory()
        let location = StoreLocation(storesDirectory: folder.url, widgetsAvailable: true)
        let suite = "taskoid-share-revocation-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let pointer = ActiveStoreKey(suiteName: suite)
        pointer.activate(StoreFixture.identity.key)
        let store = try GRDBTaskoidStore.open(location: location, identity: StoreFixture.identity)
        defer { try? store.close() }
        try await store.write { try $0.setMeta(.workspaceSlug, "demo") }
        let writer = try #require(ExtensionCaptureWriter(location: location, activeStore: pointer))
        let entry = NewOutboxEntry(kind: .quickCapture, payload: Data(), rawText: "A private draft", createdAt: .now)

        async let revoke: Void = store.write {
            try $0.setMeta(.accessRevoked, "true")
            try $0.blockPendingOutbox(reason: "access_lost")
        }
        async let capture = Task.detached { try? writer.enqueue(entry) }.value
        let (_, row) = try await (revoke, capture)
        let rows = try await store.outbox.entries()
        #expect(rows.count == (row == nil ? 0 : 1))
        #expect(rows.allSatisfy { $0.state == .blocked && $0.blockReason == "access_lost" })
        #expect(throws: ExtensionCaptureWriter.Failure.workspaceUnavailable) { try writer.enqueue(entry) }
    }
}
