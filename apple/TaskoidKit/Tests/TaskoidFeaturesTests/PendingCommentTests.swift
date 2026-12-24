import Foundation
import TaskoidAPI
import Testing
@testable import TaskoidFeatures
@testable import TaskoidSync

@Suite
struct PendingCommentTests {
    @Test func offlineCommentIsListedAfterConfirmedOnesUntilItSyncs() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let task = try #require(try await fixture.repository.local().tasks.first { $0.id == "a" })
        try await fixture.repository.comment(task, body: "Written on a train")

        let offline = try await fixture.repository.local().comments
        #expect(offline.map(\.body) == ["Existing note", "Written on a train"])
        #expect(offline.map(\.delivery) == [.confirmed, .pending])
        #expect(offline.map(\.taskID) == ["a", "a"])
        #expect(offline.first?.createdAt == Date(timeIntervalSince1970: 1_767_261_600))
        #expect(offline.last?.createdAt == WorkspaceFixture.now)

        try await fixture.repository.synchronize(poll: false)
        let synced = try await fixture.repository.local()
        #expect(synced.pending.isEmpty)
        #expect(synced.comments.map(\.delivery) == [.confirmed])
    }

    @Test func rejectedCommentIsMarkedNotSentUntilDiscarded() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let task = try #require(try await fixture.repository.local().tasks.first { $0.id == "a" })
        try await fixture.repository.comment(task, body: "Refused")
        await fixture.transport.setWriteError(.problem(.forbidden))
        try? await fixture.repository.synchronize(poll: false)
        let contents = try await fixture.repository.local()
        #expect(contents.comments.last?.body == "Refused")
        #expect(contents.comments.last?.delivery == .notSent)
        try await fixture.repository.discard(try #require(contents.pending.first))
        #expect(try await fixture.repository.local().comments.map(\.body) == ["Existing note"])
    }

    @Test func acknowledgedCommentIsListedOnceAfterADeepLinkRefresh() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        try await comment("Written on a train", in: fixture)
        await fixture.transport.onNextOverview { throw SyncError.network }
        await #expect(throws: SyncError.network) { try await fixture.repository.synchronize(poll: false) }
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.acknowledged])
        let sent = try await fixture.repository.local().comments
        #expect(sent.map(\.body) == ["Existing note", "Written on a train"])
        #expect(sent.map(\.delivery) == [.confirmed, .pending])

        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(sentComments: ["Written on a train"]))
        try await fixture.repository.engine.refreshForDeepLink()
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.acknowledged])
        let comments = try await fixture.repository.local().comments
        #expect(comments.map(\.id) == ["note", "sent-0"])
        #expect(comments.map(\.delivery) == [.confirmed, .confirmed])
    }

    @Test func unsentCommentStaysListedNextToAnIdenticalEarlierServerComment() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(sentComments: ["Done"], sentAt: "2026-01-01T23:59:30Z"))
        try await fixture.repository.synchronize(poll: false)
        try await comment("Done", in: fixture)
        try await loseResponse(in: fixture)

        let comments = try await fixture.repository.local().comments
        #expect(comments.map(\.body) == ["Existing note", "Done", "Done"])
        #expect(comments.map(\.delivery) == [.confirmed, .confirmed, .pending])
    }

    @Test func commentWithALostResponseIsListedOnceAfterItsReplay() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        try await comment("Written on a train", in: fixture)
        try await loseResponse(in: fixture)
        await fixture.transport.setWriteError(nil)
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(sentComments: ["Written on a train"]))
        await fixture.transport.onNextOverview { throw SyncError.network }
        await #expect(throws: SyncError.network) { try await fixture.repository.synchronize(poll: false) }

        try await fixture.repository.engine.refreshForDeepLink()
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.acknowledged])
        #expect(try await fixture.repository.local().comments.map(\.id) == ["note", "sent-0"])
    }

    @Test func expiredCommentStaysListedNextToAnIdenticalLaterServerComment() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        try await comment("Done", in: fixture)
        try await loseResponse(in: fixture)
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(sentComments: ["Done"]))
        try await synchronizeAfterReplayWindow(fixture)

        let contents = try await fixture.repository.local()
        #expect(contents.pending.map(\.state) == [.blocked])
        #expect(contents.comments.map(\.body) == ["Existing note", "Done", "Done"])
        #expect(contents.comments.map(\.delivery) == [.confirmed, .confirmed, .notSent])
    }

    @Test func expiredCommentMissingFromTheServerStaysNotSent() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        try await comment("Existing note", in: fixture)
        try await loseResponse(in: fixture)
        #expect(try await fixture.repository.local().comments.map(\.delivery) == [.confirmed, .pending])
        try await synchronizeAfterReplayWindow(fixture)

        let comments = try await fixture.repository.local().comments
        #expect(comments.map(\.body) == ["Existing note", "Existing note"])
        #expect(comments.map(\.delivery) == [.confirmed, .notSent])
    }

    @Test func commentThatNeverLeftTheDeviceStaysPendingNextToAnIdenticalServerComment() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        try await comment("Done", in: fixture)
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(sentComments: ["Done"]))
        try await fixture.repository.engine.refreshForDeepLink()
        #expect(try await fixture.repository.local().comments.map(\.delivery) == [.confirmed, .confirmed, .pending])
    }

    @Test func oneServerCommentSettlesOnlyOneOfTwoIdenticalSends() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        try await comment("Done", in: fixture)
        await fixture.transport.onNextOverview { throw SyncError.network }
        await #expect(throws: SyncError.network) { try await fixture.repository.synchronize(poll: false) }
        try await comment("Done", in: fixture)
        try await loseResponse(in: fixture)

        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(sentComments: ["Done"]))
        try await fixture.repository.engine.refreshForDeepLink()
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.acknowledged, .queued])
        let comments = try await fixture.repository.local().comments
        #expect(comments.map(\.body) == ["Existing note", "Done", "Done"])
        #expect(comments.map(\.delivery) == [.confirmed, .confirmed, .pending])
    }

    private func comment(_ body: String, in fixture: WorkspaceFixture) async throws {
        let task = try #require(try await fixture.repository.local().tasks.first { $0.id == "a" })
        try await fixture.repository.comment(task, body: body)
    }

    private func loseResponse(in fixture: WorkspaceFixture) async throws {
        await fixture.transport.setWriteError(.network)
        await #expect(throws: SyncError.network) { try await fixture.repository.synchronize(poll: false) }
    }

    private func synchronizeAfterReplayWindow(_ fixture: WorkspaceFixture) async throws {
        let later = try WorkspaceRepository(store: fixture.store, transport: fixture.transport, timezone: "Europe/Warsaw",
                                            clock: .init { WorkspaceFixture.now.addingTimeInterval(86_401) })
        try await later.synchronize(poll: false)
    }
}
