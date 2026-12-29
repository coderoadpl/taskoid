import Foundation
import Synchronization
import TaskoidStore
import Testing
@testable import TaskoidFeatures
@testable import TaskoidSync

@Suite @MainActor struct AccessConfirmationTests {
    @Test func quietPollAdvancesLastSync() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let time = Mutex(WorkspaceFixture.now)
        let repository = try WorkspaceRepository(store: fixture.store, transport: fixture.transport, timezone: "UTC",
                                                 clock: .init { time.withLock { $0 } })
        let model = MacTasksModel(repository: repository, timezone: "UTC")
        await model.retryAccessConfirmation()
        let first = try #require(model.contents?.snapshotAt)
        let before = try await fixture.store.meta()
        time.withLock { $0 = $0.addingTimeInterval(3 * 86_400) }
        await model.synchronize(poll: true, waitForCurrent: true)
        #expect(model.connectionMessage == nil)
        var after = try await fixture.store.meta()
        after[.snapshotAt] = before[.snapshotAt]
        #expect(after == before)
        await fixture.transport.setVerification(.httpDenial(status: 401))
        for _ in 0..<3 { await model.retryAccessConfirmation() }
        let lastSync = first.addingTimeInterval(3 * 86_400)
        #expect(model.contents?.snapshotAt == lastSync)
        #expect(model.accessConfirmationMessage?.contains(lastSync.formatted(date: .abbreviated, time: .shortened)) == true)
    }

    @Test(arguments: [SyncError.network, .problem(.unavailable)])
    func unavailableConnectionKeepsState(error: SyncError) async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let model = MacTasksModel(repository: fixture.repository, timezone: "UTC")
        await model.retryAccessConfirmation()
        await fixture.transport.setVerification(.httpDenial(status: 401))
        for _ in 0..<3 { await model.retryAccessConfirmation() }
        #expect(model.accessUnconfirmed)
        await fixture.transport.setVerification(error)
        await model.retryAccessConfirmation()
        #expect(model.accessUnconfirmed)
    }

    @Test func revokedStoreIsNotCalledAnOfflineCopy() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let model = MacTasksModel(repository: fixture.repository, timezone: "UTC")
        await model.retryAccessConfirmation()
        await fixture.transport.setVerification(.problem(.forbidden))
        await model.retryAccessConfirmation()
        #expect(model.contents?.accessRevoked == true)
        await fixture.transport.setVerification(.httpDenial(status: 403))
        for _ in 0..<3 { await model.retryAccessConfirmation() }
        #expect(!model.accessUnconfirmed)
        #expect(model.accessConfirmationMessage == nil)
    }

    @Test func emptyStoreIsNotCalledAnOfflineCopy() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let model = MacTasksModel(repository: fixture.repository, timezone: "UTC")
        await fixture.transport.setVerification(.httpDenial(status: 401))
        for _ in 0..<3 { await model.retryAccessConfirmation() }
        #expect(model.accessConfirmationMessage?.contains("No offline copy is available yet") == true)
    }

}
