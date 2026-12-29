import Foundation
import TaskoidAPI
import Testing
@testable import TaskoidSync
@testable import TaskoidFeatures

@Suite
struct SyncLifecycleTests {
    @Test(arguments: [401, 403]) @MainActor
    func repeatedBareDenialsKeepOfflineEditsAndExplainUnconfirmedAccess(status: Int) async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw")
        await model.reload()
        let task = try #require(model.task("a"))
        #expect(await model.mutate(sync: false) { try await fixture.repository.toggle(task) })
        await fixture.transport.setVerification(.httpDenial(status: status))
        for _ in 0..<2 { await model.synchronize(waitForCurrent: true) }
        #expect(!model.accessUnconfirmed)
        await model.synchronize(waitForCurrent: true)
        #expect(model.accessUnconfirmed)
        #expect(model.connectionMessage?.contains("Access could not be confirmed") == true)
        #expect(model.connectionMessage?.contains("offline copy") == true)
        #expect(model.connectionMessage?.contains("Last synced:") == true)
        #expect(model.contents?.accessRevoked == false)
        #expect(model.task("a") != nil && model.pendings.count == 1)
        #expect(await fixture.transport.attempts.isEmpty)

        await fixture.transport.setVerification(nil)
        await model.synchronize(waitForCurrent: true)
        #expect(model.connectionMessage == nil)
        #expect(!model.accessUnconfirmed)
        #expect(model.contents?.accessRevoked == false)
    }

    @Test @MainActor func successfulMeClearsUncertaintyEvenWhenTheSnapshotFails() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "UTC")
        await model.reload()
        await fixture.transport.setVerification(.httpDenial(status: 401))
        for _ in 0..<3 { await model.synchronize(waitForCurrent: true) }
        #expect(model.accessUnconfirmed)
        await fixture.transport.setVerification(nil)
        await fixture.transport.setSnapshotError(.network)
        await model.synchronize(waitForCurrent: true)
        #expect(!model.accessUnconfirmed)
        #expect(model.accessConfirmationMessage == nil)
        #expect(model.connectionMessage?.contains("unreachable") == true)
        #expect(model.task("a") != nil)
    }

    @Test @MainActor func realDenialAfterBareDenialsStillPurgesTheOfflineCopy() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw")
        await model.reload()
        await fixture.transport.setVerification(.httpDenial(status: 403))
        for _ in 0..<3 { await model.synchronize(waitForCurrent: true) }
        await fixture.transport.setVerification(.problem(.forbidden))
        await model.synchronize(waitForCurrent: true)
        #expect(model.contents?.accessRevoked == true)
        #expect(model.contents?.tasks.isEmpty == true)
        #expect(model.connectionMessage?.contains("did not grant access") == true)
    }

    @Test @MainActor func busyEngineKeepsTheMutationSyncUntilTheOtherSyncFinishes() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw", busyRetryDelay: .milliseconds(5))
        await model.reload()
        let task = try #require(model.task("a"))
        let gate = SyncGate()
        await fixture.transport.onNextSnapshot { await gate.pause() }
        let outside = Task { try await fixture.repository.synchronize(poll: false) }
        await gate.waitUntilPaused()

        #expect(await model.mutate { try await fixture.repository.toggle(task) })
        try await Task.sleep(for: .milliseconds(20))
        #expect(model.syncing)
        #expect(await fixture.transport.attempts.isEmpty)

        await gate.resume()
        try await outside.value
        await model.synchronize(poll: true, waitForCurrent: true)

        #expect(await fixture.transport.attempts.count == 1)
        #expect(!model.needsSync)
        #expect(try await fixture.repository.local().pending.isEmpty)
    }

    @Test @MainActor func expiredBackgroundTimeKeepsNeedsSyncForTheNextRun() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let activity = ActivityLog()
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw", syncActivity: activity.syncActivity)
        await model.reload()
        let task = try #require(model.task("a"))
        #expect(await model.mutate(sync: false) { try await fixture.repository.toggle(task) })
        let gate = SyncGate()
        await fixture.transport.onNextSnapshot { await gate.pause() }

        model.flushPendingChanges()
        await gate.waitUntilPaused()
        #expect(activity.begun == 1)
        activity.expire()
        await gate.resume()
        while model.syncing { try await Task.sleep(for: .milliseconds(1)) }

        #expect(model.needsSync)
        #expect(activity.ended == 1)

        await model.synchronize(poll: true)
        #expect(!model.needsSync)
        #expect(activity.begun == 2 && activity.ended == 2)
    }

    @Test @MainActor func refusedBackgroundTimeStartsNoSyncAndKeepsNeedsSyncForTheNextRun() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let activity = ActivityLog()
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw", syncActivity: activity.syncActivity)
        await model.reload()
        let task = try #require(model.task("a"))
        #expect(await model.mutate(sync: false) { try await fixture.repository.toggle(task) })
        let verifications = await fixture.transport.verifications

        activity.refusesNext = true
        await model.synchronize()
        #expect(await fixture.transport.verifications == verifications)
        #expect(await fixture.transport.attempts.isEmpty)
        #expect(model.needsSync && !model.syncing)
        #expect(activity.begun == 1 && activity.ended == 1)

        await model.synchronize(poll: true)
        #expect(await fixture.transport.attempts.count == 1)
        #expect(!model.needsSync)
        #expect(activity.begun == 2 && activity.ended == 2)
    }

    @Test @MainActor func connectionStatusShowsWaitingToSyncAfterARefusalUntilTheNextSync() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let suite = "taskoid-sync-status-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let activity = ActivityLog()
        let workspace = MacWorkspaceModel(defaults: defaults, syncActivity: activity.syncActivity)
        let identity = fixture.store.identity
        let connection = WorkspaceConnection(origin: try #require(URL(string: identity.origin)), principalID: identity.principalId,
                                             workspaceID: identity.workspaceId, slug: "acme", name: "Fixture", timezone: "Europe/Warsaw",
                                             weekStart: 1)
        let portfolio = try PortfolioRepository(store: fixture.store, transport: fixture.transport)
        workspace.install(connection, prepared: (portfolio, fixture.repository, nil), now: { WorkspaceFixture.now })
        let navigation = IOSWorkspaceNavigation(workspace: workspace)
        let model = try #require(workspace.tasks)
        await model.synchronize(waitForCurrent: true)
        #expect(navigation.connectionStatus == "Up to date")

        activity.refusesNext = true
        await navigation.syncNow()
        #expect(model.pendings.isEmpty)
        #expect(navigation.connectionStatus == "Waiting to sync.")
        await navigation.syncNow()
        #expect(navigation.connectionStatus == "Up to date")

        let task = try #require(model.task("a"))
        #expect(await model.mutate(sync: false) { try await fixture.repository.toggle(task) })
        activity.refusesNext = true
        await model.synchronize(poll: true)
        #expect(!model.needsSync)
        #expect(navigation.connectionStatus == "Waiting to sync.")
        await navigation.syncNow()
        #expect(navigation.connectionStatus == "Up to date")
    }

    @Test @MainActor func cancellingTheCallerDoesNotCancelTheSync() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw")
        await model.reload()
        let gate = SyncGate()
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(title: "Renamed", version: 5))
        await fixture.transport.onNextSnapshot { await gate.pause() }

        let caller = Task { await model.synchronize() }
        await gate.waitUntilPaused()
        caller.cancel()
        await gate.resume()
        await caller.value
        await model.synchronize(poll: true, waitForCurrent: true)

        #expect(model.task("a")?.title == "Renamed")
        #expect(!model.needsSync)
    }

    @Test @MainActor func pollingStopsOnCancellationAndForAStoppedModel() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw")
        let before = await fixture.transport.verifications

        let polling = Task { await model.runPolling { .foreground } }
        while await fixture.transport.verifications == before { await Task.yield() }
        polling.cancel()
        await polling.value
        #expect(model.contents != nil)

        await model.stopForSignOut()
        let stoppedAt = await fixture.transport.verifications
        await model.runPolling { .withoutKeyWindow }
        #expect(await fixture.transport.verifications == stoppedAt)
    }

    @Test @MainActor func reloadHeldAcrossStopForSignOutLeavesContentsNilAndReturnsFalse() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw")
        #expect(model.contents == nil)

        let entered = Latch()
        let release = Latch()
        defer { release.open() }
        model.readLocal = {
            let local = try await fixture.repository.local()
            entered.open()
            await release.wait()
            return local
        }

        let reloading = Task { await model.reload() }
        await entered.wait()
        await model.stopForSignOut()
        release.open()

        #expect(await reloading.value == false)
        #expect(model.contents == nil)
    }

    @Test @MainActor func reloadCancelledDuringReadStillUpdatesContentsAndReturnsFalse() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw")
        #expect(model.contents == nil)

        let entered = Latch()
        let release = Latch()
        defer { release.open() }
        model.readLocal = {
            let local = try await fixture.repository.local()
            entered.open()
            await release.wait()
            return local
        }

        let reloading = Task { await model.reload() }
        await entered.wait()
        reloading.cancel()
        release.open()

        #expect(await reloading.value == false)
        #expect(model.task("a") != nil)
    }
}

@MainActor
private final class ActivityLog {
    private(set) var begun = 0
    private(set) var ended = 0
    var refusesNext = false
    private var expiration: SyncActivity.End?

    var syncActivity: SyncActivity {
        SyncActivity { [self] expired in
            begun += 1
            expiration = expired
            if refusesNext {
                refusesNext = false
                expired()
            }
            var open = true
            return { [self] in
                guard open else { return }
                open = false
                ended += 1
            }
        }
    }

    func expire() { expiration?() }
}

private actor SyncGate {
    private var paused: CheckedContinuation<Void, Never>?
    private var entered: CheckedContinuation<Void, Never>?

    func pause() async {
        await withCheckedContinuation { continuation in
            paused = continuation
            entered?.resume()
            entered = nil
        }
    }

    func waitUntilPaused() async {
        if paused != nil { return }
        await withCheckedContinuation { entered = $0 }
    }

    func resume() {
        paused?.resume()
        paused = nil
    }
}
