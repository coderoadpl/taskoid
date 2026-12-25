import Foundation
import TaskoidAPI
import Testing
@testable import TaskoidSync
@testable import TaskoidFeatures

@Suite
struct SyncLifecycleTests {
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
