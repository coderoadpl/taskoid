import Foundation
import GRDB
import Synchronization
@testable import TaskoidStore
import Testing

@Suite(.storeExclusive, .timeLimit(.minutes(1)))
struct StoreContentionTests {
    @Test @MainActor func openingInTheBackgroundLeavesTheMainActorFreeUntilTheStoreIsReady() async throws {
        let folder = try TemporaryDirectory()
        let location = StoreLocation(storesDirectory: folder.url, widgetsAvailable: true)
        let url = location.databaseURL(for: StoreFixture.identity.key)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let hold = HeldLock.coordinatedWrite(on: url)
        let releasedBy = Mutex<String?>(nil)
        @Sendable func release(as owner: String) {
            let claimed = releasedBy.withLock { current -> Bool in
                guard current == nil else { return false }
                current = owner
                return true
            }
            if claimed { hold.release() }
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 20) { release(as: "watchdog") }
        let finished = Mutex(false)
        let opening = Task {
            let store = try await GRDBTaskoidStore.openInBackground(location: location, identity: StoreFixture.identity)
            finished.withLock { $0 = true }
            return store
        }

        try await Task.sleep(for: .milliseconds(200))
        #expect(!finished.withLock { $0 })
        release(as: "main actor")
        let store = try await opening.value
        defer { try? store.close() }

        #expect(releasedBy.withLock { $0 } == "main actor")
        #expect(try await store.pool.read { try StoreSchema.migrator.hasCompletedMigrations($0) })
    }

    @Test func enqueueOutlastsAWriteLockHeldLongerThanTheFormerOneSecondTimeout() async throws {
        let pinned = try await PinnedStore()
        defer { pinned.close() }
        let writer = try ExtensionCaptureWriter.resolve(location: pinned.location, activeStore: pinned.pointer)
        let hold = try HeldLock.writeTransaction(on: pinned.databaseURL)
        DispatchQueue.global().asyncAfter(deadline: .now() + 1.3) { hold.release() }

        let row = try writer.enqueue(StoreFixture.entry("Captured during a sync"))
        #expect(try await pinned.store.outbox.entries() == [row])
    }

    @Test func enqueueReportsBusyWithinItsBudgetAndSucceedsOnceTheLockIsGone() async throws {
        let pinned = try await PinnedStore()
        defer { pinned.close() }
        let writer = try ExtensionCaptureWriter.resolve(location: pinned.location, activeStore: pinned.pointer)
        let entry = StoreFixture.entry("Captured while the app migrates")

        let hold = try HeldLock.writeTransaction(on: pinned.databaseURL)
        let started = ContinuousClock.now
        #expect(throws: ExtensionCaptureWriter.Failure.storeBusy) { try writer.enqueue(entry, budget: 0.3) }
        #expect(ContinuousClock.now - started < .seconds(10))
        hold.release()
        #expect(try await pinned.store.outbox.entries().isEmpty)

        let row = try writer.enqueue(entry, budget: 0.3)
        #expect(try await pinned.store.outbox.entries() == [row])
    }

    @Test func coordinatedWritersTimeOutAsBusyInsteadOfBlocking() async throws {
        let pinned = try await PinnedStore()
        defer { pinned.close() }
        let writer = try ExtensionCaptureWriter.resolve(location: pinned.location, activeStore: pinned.pointer)
        let entry = StoreFixture.entry("Captured while the app opens its store")

        let hold = HeldLock.coordinatedWrite(on: pinned.databaseURL)
        #expect(throws: ExtensionCaptureWriter.Failure.storeBusy) {
            try ExtensionCaptureWriter.resolve(location: pinned.location, activeStore: pinned.pointer, budget: 0.3)
        }
        #expect(throws: ExtensionCaptureWriter.Failure.storeBusy) { try writer.enqueue(entry, budget: 0.3) }
        #expect(ExtensionCaptureWriter(location: pinned.location, activeStore: pinned.pointer) == nil)
        hold.release()

        let resolved = try ExtensionCaptureWriter.resolve(location: pinned.location, activeStore: pinned.pointer, budget: 0.3)
        #expect(resolved.workspaceSlug == "demo")
        let row = try resolved.enqueue(entry, budget: 0.3)
        #expect(try await pinned.store.outbox.entries() == [row])
    }

    @Test func missingStoresStayUnavailableRatherThanBusy() throws {
        let folder = try TemporaryDirectory()
        let location = StoreLocation(storesDirectory: folder.url, widgetsAvailable: true)
        let suite = "taskoid-contention-missing-\(UUID())"
        defer { UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite) }
        let pointer = ActiveStoreKey(suiteName: suite)
        pointer.activate(StoreFixture.identity.key)

        #expect(throws: ExtensionCaptureWriter.Failure.workspaceUnavailable) {
            try ExtensionCaptureWriter.resolve(location: location, activeStore: pointer, budget: 0.3)
        }
    }
}

private struct PinnedStore {
    let folder: TemporaryDirectory
    let location: StoreLocation
    let suite = "taskoid-contention-\(UUID())"
    let pointer: ActiveStoreKey
    let store: GRDBTaskoidStore

    var databaseURL: URL { location.databaseURL(for: StoreFixture.identity.key) }

    init() async throws {
        folder = try TemporaryDirectory()
        location = StoreLocation(storesDirectory: folder.url, widgetsAvailable: true)
        pointer = ActiveStoreKey(suiteName: suite)
        pointer.activate(StoreFixture.identity.key)
        store = try GRDBTaskoidStore.open(location: location, identity: StoreFixture.identity)
        try await store.write { try $0.setMeta(.workspaceSlug, "demo") }
    }

    func close() {
        try? store.close()
        UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite)
    }
}

private final class HeldLock: Sendable {
    private let released = DispatchSemaphore(value: 0)
    private let finished = DispatchSemaphore(value: 0)
    private let releasedOnce = Mutex(false)

    static func writeTransaction(on url: URL) throws -> HeldLock {
        let lock = HeldLock()
        let queue = try DatabaseQueue(path: url.path(percentEncoded: false))
        let acquired = DispatchSemaphore(value: 0)
        let failure = Mutex<(any Error)?>(nil)
        DispatchQueue.global().async {
            do {
                try queue.inDatabase { db in
                    try db.execute(sql: "BEGIN IMMEDIATE")
                    acquired.signal()
                    lock.released.wait()
                    try db.execute(sql: "ROLLBACK")
                }
            } catch {
                failure.withLock { $0 = error }
                acquired.signal()
            }
            lock.finished.signal()
        }
        acquired.wait()
        if let error = failure.withLock({ $0 }) { throw error }
        return lock
    }

    static func coordinatedWrite(on url: URL) -> HeldLock {
        let lock = HeldLock()
        let acquired = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            var error: NSError?
            NSFileCoordinator(filePresenter: nil).coordinate(writingItemAt: url, options: .forMerging, error: &error) { _ in
                acquired.signal()
                lock.released.wait()
            }
            if error != nil { acquired.signal() }
            lock.finished.signal()
        }
        acquired.wait()
        return lock
    }

    func release() {
        guard releasedOnce.withLock({ done in defer { done = true }; return !done }) else { return }
        released.signal()
        finished.wait()
    }
}
