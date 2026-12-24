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
}
