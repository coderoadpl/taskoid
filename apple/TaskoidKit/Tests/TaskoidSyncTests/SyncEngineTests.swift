import Foundation
import TaskoidAPI
import TaskoidStore
import Testing
@testable import TaskoidSync

@Suite struct SyncEngineTests {
    @Test func offlineCreateIsSentExactlyOnceOnReconnect() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        await fixture.transport.setVerificationError(.problem(.tailnetIdentityUnavailable))
        let entry = try await fixture.engine.enqueue(SyncFixture.create())
        await #expect(throws: SyncError.problem(.tailnetIdentityUnavailable)) { try await fixture.engine.sync() }
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.queued])
        #expect(await fixture.transport.sent.isEmpty)

        await fixture.transport.setVerificationError(nil)
        let report = try await fixture.engine.sync()
        #expect(report.receipts[entry.clientMutationId]?.idempotentReplayed == false)
        try await fixture.engine.sync()
        #expect(await fixture.transport.sent.map(\.key) == [entry.clientMutationId])
        #expect(try await fixture.store.outbox.entries().isEmpty)
    }

    @Test func postCommitTimeoutReplaysTheSameMutationAfterEngineRestart() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        let entry = try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setTimeoutAfterCommit()
        await #expect(throws: SyncError.network) { try await fixture.engine.sync() }
        let uncertain = try #require(try await fixture.store.outbox.entries().first)
        #expect(uncertain.state == .queued)
        #expect(uncertain.attempts == 1)
        #expect(uncertain.receiptBinding == "https://taskoid.example.test|owner")
        #expect(uncertain.firstAttemptAt == SyncFixture.now.storeMilliseconds)

        fixture.clock.advance(86_399)
        let restarted = try SyncEngine(store: fixture.store, transport: fixture.transport, clock: fixture.clock.clock)
        let report = try await restarted.sync()
        #expect(report.receipts[entry.clientMutationId]?.idempotentReplayed == true)
        let attempts = await fixture.transport.sent
        #expect(attempts.map(\.key) == [entry.clientMutationId, entry.clientMutationId])
        #expect(attempts.map(\.receipt.idempotentReplayed) == [false, true])
    }

    @Test func expiredCursorClearsProjectionBeforeReplayAndReloadsSnapshot() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        let window = PortfolioQuery(from: "2026-01-01", to: "2026-01-31")
        try await fixture.engine.sync(portfolio: window)
        #expect(try await fixture.store.widgetSnapshot(.today).rows.map(\.title) == ["Seed task"])
        #expect(try await fixture.store.readModel(kind: "portfolio", key: window.cacheKey) != nil)

        let queued = try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setCursorError(.problem(.cursorExpired))
        await fixture.transport.setSnapshot(try SyncFixture.snapshot(seq: "11"))
        let store = fixture.store
        await fixture.transport.onSend { () async throws in
            #expect(try await store.tasks().isEmpty)
            #expect(try await store.searchTasks(matching: "Seed").isEmpty)
            #expect(try await store.readModel(kind: "overview", key: "") == nil)
            #expect(try await store.readModel(kind: "portfolio", key: window.cacheKey) == nil)
            #expect(try await store.widgetSnapshot(.today).rows.isEmpty)
            #expect(try await store.meta()[.cursorSeq] == nil)
            #expect(try await store.outbox.entries().map(\.clientMutationId) == [queued.clientMutationId])
        }
        let report = try await fixture.engine.sync(portfolio: window)
        #expect(report.cursor == "11")
        let widget = try await store.widgetSnapshot(.today)
        #expect(widget.cursorSeq == "11")
        #expect(widget.rows.map(\.title) == ["Seed task"])
        #expect(try await store.readModel(kind: "portfolio", key: window.cacheKey) != nil)
        let persisted = try #require(try await store.tasks().first)
        #expect(persisted.dueAt == "2026-01-02T03:04:05.321Z")
        #expect(persisted.dueTz == "Europe/Warsaw")
        #expect(try WireJSON.decode(SyncSnapshot.SnapshotPayload.TasksPayloadPayload.self, from: persisted.json).labelIds == ["label-1"])
    }

    @Test(arguments: [-1.0, 86_400.0, 86_401.0])
    func outOfWindowAttemptsAreBlocked(delta: TimeInterval) async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setTimeoutAfterCommit()
        await #expect(throws: SyncError.network) { try await fixture.engine.sync() }
        fixture.clock.advance(delta)
        try await fixture.engine.sync()
        let blocked = try #require(try await fixture.store.outbox.entries().first)
        #expect(blocked.state == .blocked)
        #expect(blocked.blockReason == "receipt_window_elapsed")
        #expect(await fixture.transport.sent.count == 1)
    }

    @Test func attemptsWithADifferentBindingAreNeverSent() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        let entry = try await fixture.engine.enqueue(SyncFixture.create())
        let id = try #require(entry.id)
        let claim = try #require(try await fixture.store.outbox.claim(id: id, lease: .init(owner: "old-process", duration: 30),
                                                                     now: SyncFixture.now, receiptBinding: "https://taskoid.example.test|old-user", accessEpoch: nil))
        #expect(try await fixture.store.outbox.release(id: id, claim: claim, lastErrorCode: "network"))
        try await fixture.engine.sync()
        let blocked = try #require(try await fixture.store.outbox.entry(id: id))
        #expect(blocked.state == .blocked)
        #expect(blocked.blockReason == "receipt_binding_changed")
        #expect(await fixture.transport.sent.isEmpty)
    }

    @Test(arguments: [SyncError.problem(.unauthorized), SyncError.problem(.insufficientScope)])
    func confirmedScopeLossPurgesCacheButRetainsLocallyAuthoredWrites(denial: SyncError) async throws {
        let suite = "taskoid-sync-tests.\(UUID().uuidString)"
        let active = ActiveStoreKey(suiteName: suite)
        let fixture = try SyncFixture(activeStore: active)
        defer {
            UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite)
            fixture.clean()
        }
        active.activate(fixture.store.identity.key)
        try await fixture.engine.sync()
        let entry = try await fixture.engine.enqueue(SyncFixture.create(title: "Draft to keep"))
        await fixture.transport.setVerificationError(denial)

        await #expect(throws: SyncError.accessLost) { try await fixture.engine.sync() }
        #expect(try await fixture.store.tasks().isEmpty)
        #expect(try await fixture.store.readModel(kind: "overview", key: "") == nil)
        #expect(try await fixture.store.widgetSnapshot(.today).rows.isEmpty)
        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
        #expect(active.current == nil)
        let unsynced = try await fixture.engine.unsyncedChanges().items
        #expect(unsynced.map(\.id) == [entry.clientMutationId])
        #expect(unsynced.map(\.state) == [.blocked])
        #expect(unsynced.map(\.reason) == ["access_lost"])
        #expect(unsynced.first?.copyText.contains("Draft to keep") == true)
        #expect(await fixture.transport.sent.isEmpty)
    }

    @Test func anAmbiguousWriteDenialOnlyPurgesOnFailedScopeCheck() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let first = try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setWriteError(.problem(.forbidden))
        await #expect(throws: SyncError.problem(.forbidden)) { try await fixture.engine.sync() }
        #expect(try await !fixture.store.tasks().isEmpty)
        #expect(try await fixture.engine.unsyncedChanges().items.first?.reason == "rejected:forbidden")

        try await fixture.engine.enqueue(SyncFixture.create())
        let untouched = try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setWriteError(.problem(.forbidden), revokingWith: .problem(.insufficientScope))
        await #expect(throws: SyncError.accessLost) { try await fixture.engine.sync() }
        #expect(try await fixture.store.tasks().isEmpty)
        let blocked = try await fixture.engine.unsyncedChanges().items
        #expect(blocked.first?.id == first.clientMutationId)
        #expect(blocked.first?.reason == "rejected:forbidden")
        #expect(blocked.last?.id == untouched.clientMutationId)
        #expect(blocked.last?.reason == "access_lost")
        #expect(await fixture.transport.sent.count == 2)
    }

    @Test func readScopeLossPurgesBeforeSendingEvenWhenMeStillSucceeds() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setCursorError(.problem(.insufficientScope))
        await #expect(throws: SyncError.accessLost) { try await fixture.engine.sync() }
        #expect(try await fixture.store.tasks().isEmpty)
        #expect(try await fixture.engine.unsyncedChanges().items.first?.reason == "access_lost")
        #expect(await fixture.transport.sent.isEmpty)
    }

    @Test func replayPreservesAnExplicitNullPatchAndItsVersion() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        var patch = TaskoidTaskPatch()
        patch.due = .clear
        patch.start = .set(.date("2026-03-15"))
        let body = try patch.encode()
        let entry = try await fixture.engine.enqueue(.updateTask(id: "task-1", ifMatch: "\"4\"", body: body))
        try await fixture.engine.sync()
        let sent = try #require(await fixture.transport.sent.first)
        guard case .updateTask(let id, let ifMatch, let replayedBody) = sent.command else {
            Issue.record("Expected an update command")
            return
        }
        #expect(id == "task-1")
        #expect(ifMatch == "\"4\"")
        #expect(sent.key == entry.clientMutationId)
        #expect(try WireJSON.encode(replayedBody) == WireJSON.encode(body))
    }

    @Test func oldSnapshotCannotRepopulateCacheAfterRevocation() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        let pause = SuspensionPoint()
        await fixture.transport.onSnapshot { await pause.pause() }
        let oldSync = Task { try await fixture.engine.sync() }
        await pause.waitUntilPaused()
        await #expect(throws: SyncError.busy) { try await fixture.engine.sync() }
        let denied = FakeSyncTransport(scope: fixture.store.identity, snapshot: try SyncFixture.snapshot())
        await denied.setVerificationError(.httpDenial(status: 403))
        let second = try SyncEngine(store: fixture.store, transport: denied, clock: fixture.clock.clock)
        await #expect(throws: SyncError.accessLost) { try await second.sync() }
        await pause.resume()
        await #expect(throws: SyncError.superseded) { try await oldSync.value }
        #expect(try await fixture.store.tasks().isEmpty)
    }

    @Test(arguments: [true, false])
    func offlinePolishCaptureReusesOriginalPreviewContext(blockers: Bool) async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        let text = "Kupić uszczelkę jutro o 10 #Kamper p2"
        let local = TaskRecord(id: "local-1", projectId: "inbox", rank: "V0V", statusCategory: "unstarted", title: text, json: Data())
        let capture = QuickCapture(text: text, referenceInstant: SyncFixture.now, timezone: "Europe/Warsaw", locale: .pl)
        let queued = try await fixture.engine.enqueue(.quickCapture(capture), optimisticTask: local)
        #expect(try await fixture.store.tasks().first?.title == text)
        #expect(try await fixture.store.widgetSnapshot(.nextTask).rows.first?.title == text)
        fixture.clock.advance(86_400)
        await fixture.transport.setBlockers(blockers)
        let report = try await fixture.engine.sync()
        let preview = try #require(await fixture.transport.previews.first)
        #expect(preview.mode == .preview)
        #expect(preview.text == text)
        #expect(preview.locale == .pl)
        #expect(preview.timezone == "Europe/Warsaw")
        #expect(preview.referenceInstant == SyncFixture.now)
        #expect(preview.acceptOneOff == nil)
        if blockers {
            let item = try #require(try await fixture.engine.unsyncedChanges().items.first)
            #expect(item.state == .needsReview)
            #expect(item.copyText == text)
            #expect(report.receipts.isEmpty)
            #expect(await fixture.transport.sent.isEmpty)
        } else {
            #expect(report.receipts[queued.clientMutationId]?.idempotentReplayed == false)
            #expect(await fixture.transport.sent.map(\.key) == [queued.clientMutationId])
            #expect(try await fixture.engine.unsyncedChanges().items.isEmpty)
        }
    }

    @Test func quickCreateRetryDoesNotRunANewPreviewAfterCommit() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        let capture = QuickCapture(text: "Jutro o 10", referenceInstant: SyncFixture.now, timezone: "Europe/Warsaw", locale: .pl)
        let queued = try await fixture.engine.enqueue(.quickCapture(capture))
        await fixture.transport.setTimeoutAfterCommit()
        await #expect(throws: SyncError.network) { try await fixture.engine.sync() }
        await fixture.transport.setBlockers(true)
        let report = try await fixture.engine.sync()
        #expect(await fixture.transport.previews.count == 1)
        #expect(await fixture.transport.sent.map(\.key) == [queued.clientMutationId, queued.clientMutationId])
        #expect(report.receipts[queued.clientMutationId]?.idempotentReplayed == true)
    }

    @Test func pollingSkipsSnapshotWithoutChangesAndReloadsWhenFeedAdvances() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        #expect(try await fixture.engine.poll() == nil)
        #expect(await fixture.transport.operations == ["me", "snapshot", "overview", "me", "changes:7"])
        await fixture.transport.setChanged(true)
        await fixture.transport.setSnapshot(try SyncFixture.snapshot(seq: "8"))
        #expect(try await fixture.engine.poll()?.cursor == "8")
        #expect(try await fixture.store.widgetSnapshot(.today).cursorSeq == "8")
    }
}
