import Foundation
import SQLite3
import TaskoidAPI
import TaskoidStore
import Testing
@testable import TaskoidSync

@Suite struct SyncEngineTests {
    @Test func duplicateVisibleTaskIDsRejectSnapshotWithoutReplacingWidgets() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let original = try await fixture.store.widgetSnapshot(.nextTask)
        var snapshot = try SyncFixture.snapshot(seq: "8")
        let task = snapshot.snapshot.tasks[0]
        snapshot.snapshot.tasks.append(task)
        await fixture.transport.setSnapshot(snapshot)

        await #expect(throws: SyncError.invalidResponse) { try await fixture.engine.sync() }
        let after = try await fixture.store.widgetSnapshot(.nextTask)
        #expect(after.cursorSeq == original.cursorSeq && after.rows == original.rows)
    }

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
        #expect(uncertain.receiptBinding == fixture.transport.receiptBinding)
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

    @Test func optimisticEditDuringCursorResetQueuesWithoutRestoringTheClearedTask() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        var edited = try #require(try await fixture.store.tasks().first)
        edited.title = "Offline edit"
        await fixture.transport.setCursorError(.problem(.cursorExpired))
        await fixture.transport.setSnapshot(try SyncFixture.snapshot(seq: "11"))
        let pause = SuspensionPoint()
        await fixture.transport.onSnapshot { await pause.pause() }
        let resetting = Task { try await fixture.engine.poll() }
        await pause.waitUntilPaused()
        await fixture.transport.onSnapshot {}

        let edit = try await fixture.engine.enqueue(
            .updateTask(id: edited.id, ifMatch: "\"1\"", body: .init(title: edited.title)), optimisticTask: edited
        )
        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
        #expect(try await fixture.store.tasks().isEmpty)
        #expect(try await fixture.store.widgetSnapshot(.today).rows.isEmpty)
        #expect(try await fixture.store.outbox.entries() == [edit])
        await pause.resume()
        #expect(try await resetting.value?.cursor == "11")
        #expect(await fixture.transport.sent.isEmpty)

        await fixture.transport.setCursorError(nil)
        let report = try await fixture.engine.sync()
        #expect(report.receipts[edit.clientMutationId] != nil)
        #expect(await fixture.transport.sent.map(\.key) == [edit.clientMutationId])
    }

    @Test func widgetEpicsRequireEvidenceFromANormalProject() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        var snapshot = try SyncFixture.snapshot()
        var sensitive = try #require(snapshot.snapshot.projects.first)
        sensitive.id = "private"
        sensitive.sensitivity = .sensitive
        snapshot.snapshot.projects.append(sensitive)

        let epic = try WireJSON.decode(SyncSnapshot.SnapshotPayload.EpicsPayloadPayload.self, from: Data("""
            {"id":"private-epic","name":"Sensitive epic title","description":"","workspaceId":"workspace",
             "ref":"E-1","state":"active","rank":"a","color":"gray","ownerActorId":null,
             "startOn":null,"targetOn":null,"startedAt":null,"completedAt":null,"cancelledAt":null,
             "createdByActorId":"actor","updatedByActorId":"actor","createdAt":"2026-01-01T00:00:00Z",
             "updatedAt":"2026-01-01T00:00:00Z","version":1,
             "progress":{"total":0,"notStarted":0,"started":0,"completed":0,"cancelled":0,"percent":null,"points":null}}
            """.utf8))
        var publicEpic = epic
        publicEpic.id = "public-epic"
        publicEpic.name = "Normal epic title"
        snapshot.snapshot.epics = [epic, publicEpic]
        snapshot.snapshot.tasks[0].epicId = publicEpic.id
        await fixture.transport.setSnapshot(snapshot)

        try await fixture.engine.sync()
        let widget = try await fixture.store.widgetSnapshot(.epics)
        #expect(widget.rows.map(\.entityId) == [publicEpic.id])
    }

    @Test func anOptimisticTaskInASensitiveProjectNeverEntersTaskWidgets() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        var snapshot = try SyncFixture.snapshot()
        var sensitive = try #require(snapshot.snapshot.projects.first)
        sensitive.id = "private"
        sensitive.sensitivity = .sensitive
        snapshot.snapshot.projects.append(sensitive)
        await fixture.transport.setSnapshot(snapshot)
        try await fixture.engine.sync()

        var optimistic = try #require(try await fixture.store.tasks().first)
        optimistic.id = "local-private"
        optimistic.projectId = sensitive.id
        optimistic.title = "Private draft"
        optimistic.dueDate = "2025-01-01"
        optimistic.dueAt = nil
        try await fixture.engine.enqueue(.createTask(.init(title: optimistic.title, projectId: sensitive.id)), optimisticTask: optimistic)

        #expect(try await fixture.store.tasks().contains { $0.id == "local-private" })
        for kind in [WidgetKind.today, .nextTask] {
            #expect(try await fixture.store.widgetSnapshot(kind).rows.map(\.entityId) == ["task-1"])
        }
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

    @Test func rotatingBindingForTheSameIdentityBlocksAnUncertainWrite() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        let entry = try await fixture.engine.enqueue(SyncFixture.create())
        let id = try #require(entry.id)
        await fixture.transport.setTimeoutAfterCommit()
        await #expect(throws: SyncError.network) { try await fixture.engine.sync() }
        #expect(await fixture.transport.sent.map(\.key) == [entry.clientMutationId])

        let rotated = FakeSyncTransport(scope: fixture.store.identity, snapshot: try SyncFixture.snapshot())
        #expect(rotated.receiptBinding != fixture.transport.receiptBinding)
        let engine = try SyncEngine(store: fixture.store, transport: rotated, clock: fixture.clock.clock)
        let report = try await engine.sync()
        let blocked = try #require(try await fixture.store.outbox.entry(id: id))
        #expect(blocked.state == .blocked)
        #expect(blocked.blockReason == "receipt_binding_changed")
        #expect(blocked.receiptBinding == fixture.transport.receiptBinding)
        #expect(report.receipts.isEmpty)
        #expect(await !rotated.operations.contains("send"))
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

    @Test func confirmedAccessLossInvalidatesAndNotifiesEvenWhenPurgeIsLocked() async throws {
        let suite = "taskoid-sync-tests.\(UUID().uuidString)"
        let active = ActiveStoreKey(suiteName: suite)
        let effects = AccessLossEffects()
        let fixture = try SyncFixture(effects: .init(
            widgetsChanged: { await effects.record(.widgets) },
            accessRevoked: { await effects.record(.accessRevoked) }
        ), activeStore: active)
        defer {
            UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite)
            fixture.clean()
        }
        try await fixture.engine.sync()
        await effects.reset()
        active.activate(fixture.store.identity.key)
        await fixture.transport.setVerificationError(.problem(.unauthorized))

        var connection: OpaquePointer?
        let opened = sqlite3_open_v2(fixture.store.databaseURL.path, &connection, SQLITE_OPEN_READWRITE, nil)
        defer { _ = sqlite3_close(connection) }
        try #require(opened == SQLITE_OK)
        try #require(sqlite3_exec(connection, "BEGIN IMMEDIATE", nil, nil, nil) == SQLITE_OK)
        await #expect {
            try await fixture.engine.sync()
        } throws: { StoreFailure($0) == .busy }

        #expect(try await fixture.store.tasks().map(\.title) == ["Seed task"])
        #expect(active.current == nil)
        #expect(await effects.events == [.accessRevoked, .widgets])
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
        await denied.setVerificationError(.problem(.forbidden))
        let second = try SyncEngine(store: fixture.store, transport: denied, clock: fixture.clock.clock)
        await #expect(throws: SyncError.accessLost) { try await second.sync() }
        await pause.resume()
        await #expect(throws: SyncError.superseded) { try await oldSync.value }
        #expect(try await fixture.store.tasks().isEmpty)
    }

    @Test(arguments: [true, false])
    func delayed401CannotRevokeNewlyVerifiedAccess(rotateBinding: Bool) async throws {
        let suite = "taskoid-sync-tests.\(UUID().uuidString)"
        let active = ActiveStoreKey(suiteName: suite)
        let fixture = try SyncFixture(activeStore: active)
        defer {
            UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite)
            fixture.clean()
        }
        try await fixture.engine.sync()
        let oldEpoch = try #require(try await fixture.store.meta()[.accessEpoch])
        let pause = SuspensionPoint()
        await fixture.transport.onSnapshot {
            await pause.pause()
            throw SyncError.problem(.unauthorized)
        }
        let oldSync = Task { try await fixture.engine.sync() }
        await pause.waitUntilPaused()

        let binding = rotateBinding ? UUID().uuidString.lowercased() : fixture.transport.receiptBinding
        let current = FakeSyncTransport(scope: fixture.store.identity, snapshot: try SyncFixture.snapshot(seq: "8"), receiptBinding: binding)
        let engine = try SyncEngine(store: fixture.store, transport: current, clock: fixture.clock.clock, activeStore: active)
        if rotateBinding {
            #expect(try await engine.poll() == nil)
        } else {
            #expect(try await engine.sync().cursor == "8")
        }
        let newEpoch = try #require(try await fixture.store.meta()[.accessEpoch])
        #expect(newEpoch != oldEpoch)
        active.activate(fixture.store.identity.key)
        let draft = try await engine.enqueue(SyncFixture.create(title: "Draft for the current session"))
        await fixture.transport.setVerificationError(.problem(.unauthorized))
        await pause.resume()
        await #expect(throws: SyncError.superseded) { try await oldSync.value }

        let meta = try await fixture.store.meta()
        #expect(meta[.accessEpoch] == newEpoch)
        #expect(meta[.accessRevoked] == nil)
        #expect(meta[.cursorSeq] == (rotateBinding ? "7" : "8"))
        #expect(try await fixture.store.tasks().map(\.title) == ["Seed task"])
        #expect(try await fixture.store.outbox.entries() == [draft])
        #expect(active.current == fixture.store.identity.key)
    }

    @Test(arguments: [true, false])
    func offlinePolishCaptureReusesOriginalPreviewContext(blockers: Bool) async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let text = "Kupić uszczelkę jutro o 10 #Kamper p2"
        let local = TaskRecord(id: "local-1", projectId: "inbox", rank: "V0V", statusCategory: "unstarted",
                               title: text, dueDate: "2026-01-01", json: Data())
        let capture = QuickCapture(text: text, referenceInstant: SyncFixture.now, timezone: "Europe/Warsaw", locale: .pl)
        let queued = try await fixture.engine.enqueue(.quickCapture(capture), optimisticTask: local)
        #expect(try await fixture.store.tasks().first { $0.id == local.id }?.title == text)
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

    @Test func cancellationAfterQuickPreviewReleasesTheLeaseBeforeSend() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        let capture = QuickCapture(text: "Jutro o 10", referenceInstant: SyncFixture.now, timezone: "Europe/Warsaw", locale: .pl)
        let queued = try await fixture.engine.enqueue(.quickCapture(capture))
        let pause = SuspensionPoint()
        await fixture.transport.onPreview { await pause.pause() }
        let cancelled = Task { try await fixture.engine.sync() }
        await pause.waitUntilPaused()
        #expect(try await fixture.store.outbox.entries().first?.state == .attempted)
        cancelled.cancel()
        await pause.resume()
        await #expect(throws: CancellationError.self) { try await cancelled.value }

        let released = try #require(try await fixture.store.outbox.entries().first)
        #expect(released.state == .queued)
        #expect(released.leaseOwner == nil)
        #expect(released.leaseUntil == nil)
        #expect(await !fixture.transport.operations.contains("send"))
        await fixture.transport.onPreview(nil)
        let report = try await fixture.engine.sync()
        #expect(report.receipts[queued.clientMutationId]?.idempotentReplayed == false)
        #expect(await fixture.transport.sent.map(\.key) == [queued.clientMutationId])
        #expect(try await fixture.store.outbox.entries().isEmpty)
    }

    @Test func aClaimCancelledBeforeSendKeepsItsReplayWindowClosed() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        let capture = QuickCapture(text: "Jutro o 10", referenceInstant: SyncFixture.now, timezone: "Europe/Warsaw", locale: .pl)
        let queued = try await fixture.engine.enqueue(.quickCapture(capture))
        let pause = SuspensionPoint()
        await fixture.transport.onPreview { await pause.pause() }
        let cancelled = Task { try await fixture.engine.sync() }
        await pause.waitUntilPaused()
        cancelled.cancel()
        await pause.resume()
        await #expect(throws: CancellationError.self) { try await cancelled.value }
        let released = try #require(try await fixture.store.outbox.entries().first)
        #expect(released.state == .queued && released.receiptBinding == nil)

        await fixture.transport.onPreview(nil)
        fixture.clock.advance(86_401)
        let report = try await fixture.engine.sync()
        #expect(report.receipts[queued.clientMutationId]?.idempotentReplayed == false)
        #expect(await fixture.transport.sent.map(\.key) == [queued.clientMutationId])
        #expect(try await fixture.store.outbox.entries().isEmpty)
    }

    @Test func theReplayWindowStartsWhenTheWriteIsSent() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        let capture = QuickCapture(text: "Jutro o 10", referenceInstant: SyncFixture.now, timezone: "Europe/Warsaw", locale: .pl)
        let queued = try await fixture.engine.enqueue(.quickCapture(capture))
        let clock = fixture.clock
        await fixture.transport.onPreview { clock.advance(60) }
        await fixture.transport.setTimeoutAfterCommit()
        await #expect(throws: SyncError.network) { try await fixture.engine.sync() }
        let uncertain = try #require(try await fixture.store.outbox.entries().first)
        #expect(uncertain.firstAttemptAt == SyncFixture.now.addingTimeInterval(60).storeMilliseconds)
        #expect(uncertain.receiptBinding == fixture.transport.receiptBinding)

        await fixture.transport.onPreview(nil)
        fixture.clock.advance(86_399)
        let report = try await fixture.engine.sync()
        #expect(report.receipts[queued.clientMutationId]?.idempotentReplayed == true)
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

    @Test func backgroundRefreshChecksChangesAndDownloadsForNewRevisionOrPendingWrites() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        #expect(try await !fixture.engine.refreshInBackground())
        #expect(await fixture.transport.operations == ["me", "snapshot", "overview", "me", "changes:7"])

        await fixture.transport.setChanged(true)
        await fixture.transport.setSnapshot(try SyncFixture.snapshot(seq: "8"))
        #expect(try await fixture.engine.refreshInBackground())
        #expect(try await fixture.store.widgetSnapshot(.today).cursorSeq == "8")

        await fixture.transport.setChanged(false)
        let queued = try await fixture.engine.enqueue(.createTask(.init(title: "Pending")))
        await fixture.transport.setRemote(try SyncFixture.remoteTask(id: "task-2", title: "Pending"))
        await fixture.transport.setFeed([
            try SyncFixture.page([SyncFixture.change("9", entityId: "task-2", action: "task.create")], nextSeq: "9"),
        ])
        #expect(try await fixture.engine.refreshInBackground())
        #expect(await fixture.transport.operations.suffix(6) == ["me", "changes:8", "send", "feed:8", "task:task-2", "overview"])
        #expect(try await fixture.store.widgetSnapshot(.today).cursorSeq == "9")
        #expect(await fixture.transport.sent.map(\.key) == [queued.clientMutationId])
    }

    @Test func closedSessionCannotStartOverviewAfterItsSnapshotReturns() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        let pause = SuspensionPoint()
        await fixture.transport.onSnapshot { await pause.pause() }
        let refresh = Task { try await fixture.engine.refreshInBackground() }
        await pause.waitUntilPaused()
        fixture.engine.endSession()
        await pause.resume()
        await #expect(throws: CancellationError.self) { try await refresh.value }
        #expect(await fixture.transport.operations == ["me", "snapshot"])
    }

    @Test(arguments: [false, true]) func sessionEpochChangePreventsStaleReplayOrAcknowledgement(sendStarted: Bool) async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        let capture = QuickCapture(text: "Jutro o 10", referenceInstant: SyncFixture.now, timezone: "UTC", locale: .pl)
        _ = try await fixture.engine.enqueue(.quickCapture(capture))
        let pause = SuspensionPoint()
        if sendStarted { await fixture.transport.onSend { await pause.pause() } }
        else { await fixture.transport.onPreview { await pause.pause() } }
        let refresh = Task { try await fixture.engine.refreshInBackground() }
        await pause.waitUntilPaused()
        try await fixture.store.write {
            try $0.purgeCachedContent()
            try $0.setMeta(.accessEpoch, UUID().uuidString)
            try $0.setMeta(.receiptBinding, nil)
        }
        await pause.resume()
        await #expect(throws: SyncError.superseded) { try await refresh.value }
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.attempted])
        #expect(await fixture.transport.operations.contains("send") == sendStarted)
        #expect(await !fixture.transport.operations.contains("snapshot"))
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

private actor AccessLossEffects {
    enum Event: Sendable { case widgets, accessRevoked }

    private(set) var events: [Event] = []

    func record(_ event: Event) { events.append(event) }
    func reset() { events.removeAll() }
}
