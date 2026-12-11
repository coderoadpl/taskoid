import Foundation
import TaskoidStore
@testable import TaskoidSync
import Testing

struct LegacyWorkspaceUpgradeTests {
    @Test func movesTheProjectionAndPendingWritesAndLeavesNoLegacyCopyAfterSignOut() async throws {
        let fixture = try Fixture()
        defer { fixture.cleanup() }
        let identity = SyncFixture.identity
        let transport = FakeSyncTransport(scope: identity, snapshot: try SyncFixture.snapshot())
        let legacy = try GRDBTaskoidStore.open(location: fixture.local, identity: identity, options: fixture.options)
        do {
            let repository = try WorkspaceRepository(store: legacy, transport: transport, timezone: "UTC")
            try await repository.synchronize(poll: false)
            let capture = QuickCapture(text: "Offline draft", referenceInstant: SyncFixture.now, timezone: "UTC", locale: .en)
            _ = try await repository.engine.enqueue(.quickCapture(capture))
            repository.endSession()
        }
        let queued = try #require(try await legacy.outbox.entries().first)
        #expect(queued.state == .queued)
        #expect(try await legacy.meta()[.workspaceSlug] == "acme")
        let installID = legacy.installID
        try legacy.close()
        let oldFiles = StoreFiles.urls(of: fixture.local.databaseURL(for: identity.key))
        #expect(oldFiles.allSatisfy { FileManager.default.fileExists(atPath: $0.path(percentEncoded: false)) })

        let shared = try GRDBTaskoidStore.open(location: fixture.shared, identity: identity, options: fixture.options, migratingFrom: fixture.local)
        defer { try? shared.close() }
        let repository = try WorkspaceRepository(store: shared, transport: transport, timezone: "UTC")
        #expect(shared.installID == installID && shared.identity == identity)
        #expect(try await shared.outbox.entries() == [queued])
        #expect(try await repository.local().confirmedTasks.map(\.id) == ["task-1"])
        #expect(oldFiles.allSatisfy { !FileManager.default.fileExists(atPath: $0.path(percentEncoded: false)) })

        try await repository.purgeForSignOut()
        #expect(try await repository.local().confirmedTasks.isEmpty)
        #expect(try await shared.meta()[.workspaceSlug] == nil)
        #expect(try await shared.outbox.entries() == [queued])
        #expect(oldFiles.allSatisfy { !FileManager.default.fileExists(atPath: $0.path(percentEncoded: false)) })
    }

    @Test func existingIndependentSharedStoreIsNeverReplaced() async throws {
        let fixture = try Fixture()
        defer { fixture.cleanup() }
        let identity = SyncFixture.identity
        let legacy = try GRDBTaskoidStore.open(location: fixture.local, identity: identity, options: fixture.options)
        let queued = try await legacy.write {
            try $0.enqueue(.init(kind: .quickCapture, payload: Data(), rawText: "Legacy draft", createdAt: .now))
        }
        try legacy.close()
        let shared = try GRDBTaskoidStore.open(location: fixture.shared, identity: identity, options: fixture.options)
        let sharedID = shared.installID
        try shared.close()

        let reopened = try GRDBTaskoidStore.open(location: fixture.shared, identity: identity, options: fixture.options, migratingFrom: fixture.local)
        defer { try? reopened.close() }
        #expect(reopened.installID == sharedID)
        #expect(try await reopened.outbox.entries().isEmpty)
        let original = try GRDBTaskoidStore.open(location: fixture.local, identity: identity, options: fixture.options)
        defer { try? original.close() }
        #expect(try await original.outbox.entries() == [queued])
    }

    @Test func resumesLegacyCleanupIfTheVerifiedCopyWasAlreadyPublished() async throws {
        let fixture = try Fixture()
        defer { fixture.cleanup() }
        let identity = SyncFixture.identity
        let original = try GRDBTaskoidStore.open(location: fixture.local, identity: identity, options: fixture.options)
        let installID = original.installID
        let queued = try await original.write {
            try $0.enqueue(.init(kind: .quickCapture, payload: Data(), rawText: "Unsent draft", createdAt: .now))
        }
        try original.close()
        let from = StoreFiles.urls(of: fixture.local.databaseURL(for: identity.key))
        let to = StoreFiles.urls(of: fixture.shared.databaseURL(for: identity.key))
        try FileManager.default.createDirectory(at: fixture.shared.storesDirectory, withIntermediateDirectories: true)
        for (old, copy) in zip(from, to) { try FileManager.default.copyItem(at: old, to: copy) }
        let published = try GRDBTaskoidStore.open(location: fixture.shared, identity: identity, options: fixture.options)
        try await published.write { try $0.setMeta(.migratedLegacyInstallId, installID) }
        try published.close()

        let reopened = try GRDBTaskoidStore.open(location: fixture.shared, identity: identity, options: fixture.options, migratingFrom: fixture.local)
        defer { try? reopened.close() }
        #expect(try await reopened.outbox.entries() == [queued])
        #expect(try await reopened.meta()[.migratedLegacyInstallId] == nil)
        #expect(from.allSatisfy { !FileManager.default.fileExists(atPath: $0.path(percentEncoded: false)) })
    }

    private struct Fixture {
        let directory = FileManager.default.temporaryDirectory.appending(path: "taskoid-upgrade-\(UUID())")
        let local: StoreLocation
        let shared: StoreLocation
        let options = StoreOptions(observesSuspensionNotifications: false)

        init() throws {
            local = StoreLocation.local(applicationSupport: directory.appending(path: "Application Support"))
            let group = directory.appending(path: "Group")
            shared = try #require(StoreLocation.shared(appGroup: "test", groupContainer: { _ in group }))
        }

        func cleanup() { try? FileManager.default.removeItem(at: directory) }
    }
}
