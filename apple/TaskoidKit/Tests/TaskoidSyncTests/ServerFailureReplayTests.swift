import Foundation
import TaskoidAPI
import TaskoidStore
import Testing
@testable import TaskoidSync

@Suite struct ServerFailureReplayTests {
    @Test func serverFailurePostponesTheRowAndStillPullsFreshState() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setWriteError(.problem(.internalError))
        await fixture.transport.setSnapshot(try SyncFixture.snapshot(seq: "9"))

        let report = try await fixture.engine.sync()

        #expect(report.cursor == "9")
        #expect(report.receipts.isEmpty)
        #expect(await fixture.transport.operations.drop { $0 != "send" }.contains("snapshot"))
        let row = try #require(try await fixture.store.outbox.replayCandidates().first)
        #expect(row.state == .queued)
        #expect(row.serverFailures == 1)
        #expect(row.lastErrorCode == "internal")
        #expect(row.retryAt == SyncFixture.now.addingTimeInterval(30).storeMilliseconds)
    }

    @Test func postponedRowWaitsForItsBackoffBeforeTheNextSend() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setWriteError(.problem(.unavailable))
        try await fixture.engine.sync()

        fixture.clock.advance(29)
        try await fixture.engine.sync()
        #expect(await fixture.transport.sent.count == 1)

        fixture.clock.advance(1)
        try await fixture.engine.sync()
        #expect(await fixture.transport.sent.count == 2)
        let row = try #require(try await fixture.store.outbox.replayCandidates().first)
        #expect(row.serverFailures == 2)
        #expect(row.retryAt == SyncFixture.now.addingTimeInterval(30 + 60).storeMilliseconds)

        await fixture.transport.setWriteError(nil)
        fixture.clock.advance(60)
        let report = try await fixture.engine.sync()
        #expect(report.receipts.count == 1)
        #expect(try await fixture.store.outbox.replayCandidates().isEmpty)
    }

    @Test func laterRowsWaitBehindAPostponedRowToKeepCausalOrder() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let first = try await fixture.engine.enqueue(SyncFixture.create(title: "First"))
        try await fixture.engine.enqueue(SyncFixture.create(title: "Second"))
        await fixture.transport.setWriteError(.problem(.rateLimited))

        try await fixture.engine.sync()

        let sent = await fixture.transport.sent
        #expect(sent.map(\.key) == [first.clientMutationId])
        #expect(try await fixture.store.outbox.replayCandidates().count == 2)
    }

    @Test func repeatedServerFailuresQuarantineTheRowAndReleaseTheQueue() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let poison = try await fixture.engine.enqueue(SyncFixture.create(title: "Poison"))
        let next = try await fixture.engine.enqueue(SyncFixture.create(title: "Next"))
        await fixture.transport.setWriteError(.problem(.internalError))
        try await fixture.engine.sync()

        for _ in 1..<OutboxReplayer.serverFailureLimit {
            fixture.clock.advance(1_800)
            try await fixture.engine.sync()
        }

        let blocked = try await fixture.engine.unsyncedChanges().items.first { $0.id == poison.clientMutationId }
        #expect(blocked?.reason == "retry_exhausted")
        #expect(await fixture.transport.sent.filter { $0.key == poison.clientMutationId }.count == OutboxReplayer.serverFailureLimit)

        await fixture.transport.setWriteError(nil)
        fixture.clock.advance(1_800)
        let report = try await fixture.engine.sync()
        #expect(report.receipts[next.clientMutationId] != nil)
        #expect(try await fixture.store.outbox.replayCandidates().isEmpty)
    }

    @Test func pollWithOnlyBackedOffRowsSkipsTheSnapshot() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setWriteError(.problem(.internalError))
        try await fixture.engine.sync()
        let before = await fixture.transport.operations.count

        #expect(try await fixture.engine.poll() == nil)

        let operations = await fixture.transport.operations.dropFirst(before)
        #expect(!operations.contains("snapshot"))
        #expect(!operations.contains("send"))
    }

    @Test func networkFailureStillAbortsWithoutPostponing() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setWriteError(.network)

        await #expect(throws: SyncError.network) { try await fixture.engine.sync() }

        let row = try #require(try await fixture.store.outbox.replayCandidates().first)
        #expect(row.retryAt == nil)
        #expect(row.serverFailures == 0)
    }

    @Test(arguments: [
        SyncError.invalidResponse, .httpDenial(status: 401), .httpDenial(status: 403), .problem(.unauthorized), .problem(.authRequired),
    ])
    func aRepeatedlyRejectedWriteIsPostponedThenBlockedWhileThePullKeepsRunning(failure: SyncError) async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let poison = try await fixture.engine.enqueue(SyncFixture.create(title: "Poison"))
        let next = try await fixture.engine.enqueue(SyncFixture.create(title: "Next"))
        await fixture.transport.setWriteError(failure)
        await fixture.transport.setSnapshot(try SyncFixture.snapshot(seq: "9"))

        #expect(try await fixture.engine.sync().cursor == "9")
        let row = try #require(try await fixture.store.outbox.replayCandidates().first)
        #expect(row.state == .queued && row.serverFailures == 1)
        #expect(row.retryAt == SyncFixture.now.addingTimeInterval(30).storeMilliseconds)

        for _ in 1..<OutboxReplayer.serverFailureLimit {
            fixture.clock.advance(1_800)
            try await fixture.engine.sync()
        }
        let blocked = try await fixture.engine.unsyncedChanges().items.first { $0.id == poison.clientMutationId }
        #expect(blocked?.reason == "retry_exhausted")
        #expect(try await !fixture.store.tasks().isEmpty)

        await fixture.transport.setWriteError(nil)
        fixture.clock.advance(1_800)
        #expect(try await fixture.engine.sync().receipts[next.clientMutationId] != nil)
    }

    @Test(arguments: [SyncError.problem(.unauthorized), .problem(.authRequired)])
    func anUnauthorizedWriteStillPurgesWhenTheScopeCheckConfirmsTheLoss(failure: SyncError) async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setWriteError(failure, revokingWith: failure)

        await #expect(throws: SyncError.accessLost) { try await fixture.engine.sync() }

        #expect(try await fixture.store.tasks().isEmpty)
        #expect(try await fixture.engine.unsyncedChanges().items.map(\.reason) == ["access_lost"])
    }

    @Test func aRowLeasedElsewhereHoldsLaterEditsButNotThePull() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let first = try await fixture.engine.enqueue(SyncFixture.create(title: "First"))
        let second = try await fixture.engine.enqueue(SyncFixture.create(title: "Second"))
        let id = try #require(first.id)
        try #require(try await fixture.store.outbox.claim(id: id, lease: .init(owner: "extension", duration: 90),
                                                          now: SyncFixture.now) != nil)
        await fixture.transport.setSnapshot(try SyncFixture.snapshot(seq: "9"))

        #expect(try await fixture.engine.sync().cursor == "9")
        #expect(await fixture.transport.sent.isEmpty)
        #expect(try await fixture.store.outbox.entry(id: id)?.leaseOwner == "extension")

        fixture.clock.advance(91)
        try await fixture.engine.sync()
        #expect(await fixture.transport.sent.map(\.key) == [first.clientMutationId, second.clientMutationId])
    }

    @Test func aRowLeasedElsewhereDuringTheReplayStopsTheQueueAndStillPulls() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let rows = try await [
            fixture.engine.enqueue(SyncFixture.create(title: "First")),
            fixture.engine.enqueue(SyncFixture.create(title: "Second")),
            fixture.engine.enqueue(SyncFixture.create(title: "Third")),
        ]
        let second = try #require(rows[1].id)
        let outbox = fixture.store.outbox
        await fixture.transport.onSend {
            _ = try await outbox.claim(id: second, lease: .init(owner: "extension", duration: 90), now: SyncFixture.now)
        }
        await fixture.transport.setSnapshot(try SyncFixture.snapshot(seq: "9"))

        let report = try await fixture.engine.sync()

        #expect(report.cursor == "9")
        #expect(Set(report.receipts.keys) == [rows[0].clientMutationId])
        #expect(await fixture.transport.sent.map(\.key) == [rows[0].clientMutationId])
        #expect(try await outbox.replayCandidates().map(\.clientMutationId) == rows.dropFirst().map(\.clientMutationId))
    }

    @Test(arguments: [nil, SyncError.problem(.internalError)])
    func aPullByAnotherEngineDuringASendKeepsTheOutcomeOfThatSend(failure: SyncError?) async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let first = try await fixture.engine.enqueue(SyncFixture.create(title: "First"))
        let second = try await fixture.engine.enqueue(SyncFixture.create(title: "Second"))
        let other = FakeSyncTransport(scope: fixture.store.identity, snapshot: try SyncFixture.snapshot(seq: "9"),
                                      receiptBinding: fixture.transport.receiptBinding)
        let otherEngine = try SyncEngine(store: fixture.store, transport: other, clock: fixture.clock.clock)
        await fixture.transport.setWriteError(failure)
        await fixture.transport.onSend { try await otherEngine.sync() }

        await #expect(throws: SyncError.superseded) { try await fixture.engine.sync() }

        #expect(await other.sent.isEmpty)
        #expect(try await fixture.store.meta()[.cursorSeq] == "9")
        let sent = await fixture.transport.sent.map(\.key)
        let rows = try await fixture.store.outbox.entries()
        if failure == nil {
            #expect(sent == [first.clientMutationId, second.clientMutationId])
            #expect(rows.allSatisfy { $0.state == .acknowledged })
        } else {
            #expect(sent == [first.clientMutationId])
            #expect(rows.map(\.state) == [.queued, .queued])
            #expect(rows.map(\.serverFailures) == [1, 0])
        }
    }

    @Test func aSendFromBeforeSignOutStaysStoppedAfterReconnectingWithTheSameBinding() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        try await fixture.engine.enqueue(SyncFixture.create(title: "First"))
        try await fixture.engine.enqueue(SyncFixture.create(title: "Second"))
        let reconnected = FakeSyncTransport(scope: fixture.store.identity, snapshot: try SyncFixture.snapshot(seq: "9"),
                                            receiptBinding: fixture.transport.receiptBinding)
        let signedOut = try WorkspaceRepository(store: fixture.store, transport: reconnected, timezone: "UTC")
        let newEngine = try SyncEngine(store: fixture.store, transport: reconnected, clock: fixture.clock.clock)
        await fixture.transport.onSend {
            try await signedOut.purgeForSignOut()
            try await newEngine.sync()
        }

        await #expect(throws: SyncError.superseded) { try await fixture.engine.sync() }

        #expect(await fixture.transport.sent.count == 1)
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.attempted, .queued])
        #expect(try await fixture.store.meta()[.receiptBinding] == fixture.transport.receiptBinding)
    }

    @Test func aNewSessionDuringTheReplayStillStopsTheOldOne() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        try await fixture.engine.enqueue(SyncFixture.create(title: "First"))
        try await fixture.engine.enqueue(SyncFixture.create(title: "Second"))
        let store = fixture.store
        await fixture.transport.onSend { try await store.write { try $0.startSession() } }

        await #expect(throws: SyncError.superseded) { try await fixture.engine.sync() }

        #expect(await fixture.transport.sent.count == 1)
    }

    @Test func claimHonoursTheRetryTime() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setWriteError(.problem(.internalError))
        try await fixture.engine.sync()
        let row = try #require(try await fixture.store.outbox.replayCandidates().first)
        let id = try #require(row.id)
        let lease = OutboxLease(owner: "probe", duration: 30)

        #expect(try await fixture.store.outbox.claim(id: id, lease: lease, now: SyncFixture.now.addingTimeInterval(29)) == nil)
        #expect(try await fixture.store.outbox.claimable(now: SyncFixture.now.addingTimeInterval(29)).isEmpty)
        #expect(try await fixture.store.outbox.claim(id: id, lease: lease, now: SyncFixture.now.addingTimeInterval(30)) != nil)
    }

    @Test func backoffDoublesUpToHalfAnHour() {
        #expect((1...8).map(OutboxReplayer.backoff(afterFailures:)) == [30, 60, 120, 240, 480, 960, 1_800, 1_800])
    }
}
