import Foundation
import TaskoidAPI
import TaskoidStore
import Testing
@testable import TaskoidFeatures
@testable import TaskoidSync

@Suite
struct CommentEditingTests {
    @Test func anEditShowsImmediatelyAndIsSentWithTheVersionItWasBasedOn() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        try await fixture.repository.edit(note(in: fixture), body: "Better note")
        let edited = try await note(in: fixture)
        #expect(edited.body == "Better note")
        #expect(edited.delivery == .pending)
        try await fixture.repository.edit(edited, body: "Best note")
        #expect(try await fixture.repository.local().pending.count == 1)
        try await fixture.repository.synchronize(poll: false)
        guard case .updateComment("note", "\"1\"", let body)? = await fixture.transport.attempts.first?.command else {
            Issue.record("The comment edit was not sent")
            return
        }
        #expect(body.body == "Best note")
        #expect(await fixture.transport.attempts.count == 1)
    }

    @Test func aDeletedCommentDisappearsAndComesBackWhenTheServerRefuses() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        try await fixture.repository.delete(note(in: fixture))
        #expect(try await fixture.repository.local().comments.isEmpty)
        await fixture.transport.setWriteError(.problem(.preconditionFailed))
        try? await fixture.repository.synchronize(poll: false)
        let refused = try await note(in: fixture)
        #expect(refused.body == "Existing note")
        #expect(refused.isRejectedDeletion)
        #expect(refused.canModify)
        await fixture.transport.setWriteError(nil)
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, rewriting: [
            #""body":"Existing note","authorActorId":"actor","createdAt":"2026-01-01T10:00:00Z","version":1"#:
                #""body":"Existing note","authorActorId":"actor","createdAt":"2026-01-01T10:00:00Z","version":2"#,
        ]))
        try await fixture.repository.synchronize(poll: false)
        try await fixture.repository.delete(note(in: fixture))
        #expect(try await fixture.repository.local().comments.isEmpty)
        #expect(try await fixture.repository.local().pending.map(\.ifMatch) == ["\"2\""])
    }

    @Test func anUnsentCommentIsReplacedOrRemovedWithoutReachingTheServer() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        let task = try #require(try await fixture.repository.local().tasks.first { $0.id == "a" })
        try await fixture.repository.comment(task, body: "Draft")
        try await fixture.repository.edit(#require(try await fixture.repository.local().comments.last), body: "Final")
        #expect(try await fixture.repository.local().comments.map(\.body) == ["Existing note", "Final"])
        #expect(try await fixture.repository.local().pending.map(\.kind) == [.addComment])
        try await fixture.repository.delete(#require(try await fixture.repository.local().comments.last))
        #expect(try await fixture.repository.local().comments.map(\.body) == ["Existing note"])
        #expect(try await fixture.repository.local().pending.isEmpty)
        #expect(await fixture.transport.attempts.isEmpty)
    }

    @Test func aCommentThatMayHaveBeenSentCannotBeEditedIntoADuplicate() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        let task = try #require(try await fixture.repository.local().tasks.first { $0.id == "a" })
        try await fixture.repository.comment(task, body: "Draft")
        let draft = try #require(try await fixture.repository.local().comments.last)
        await fixture.transport.setWriteError(.network)
        try? await fixture.repository.synchronize(poll: false)
        #expect(try await fixture.repository.local().comments.last?.canModify == false)
        await #expect(throws: SyncError.superseded) { try await fixture.repository.edit(draft, body: "Final") }
        await #expect(throws: SyncError.superseded) { try await fixture.repository.delete(draft) }
        #expect(try await fixture.repository.local().comments.map(\.body) == ["Existing note", "Draft"])
    }

    @Test func onlyTheAuthorsOwnReadableCommentsCanBeModified() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        #expect(try await note(in: fixture).canModify)
        for change in [(#""authorActorId":"actor""#, #""authorActorId":"someone""#), (#""kind":"note","body":"E"#, #""kind":"system","body":"E"#),
                       ("Existing note", "[sensitive]")] {
            await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, rewriting: [change.0: change.1]))
            try await fixture.repository.engine.refreshForDeepLink()
            let comment = try await note(in: fixture)
            #expect(!comment.canModify)
            await #expect(throws: SyncError.invalidCommand) { try await fixture.repository.edit(comment, body: "Mine now") }
        }
    }

    @Test func anOpenEditorKeepsTheTextAcrossSyncs() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        let comments = try await fixture.repository.local().comments
        var untouched = CommentEdit(comments[0], among: comments)
        var typed = untouched
        typed.text = "My version"
        #expect(!untouched.canSave)
        #expect(typed.canSave)
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, rewriting: ["Existing note": "Their version"]))
        try await fixture.repository.engine.refreshForDeepLink()
        let latest = try await fixture.repository.local().comments
        untouched.refresh(with: latest)
        typed.refresh(with: latest)
        #expect(untouched.text == "Their version")
        #expect(!untouched.changedElsewhere)
        #expect(typed.text == "My version")
        #expect(typed.changedElsewhere)
        typed.refresh(with: [])
        #expect(typed.isMissing)
        #expect(!typed.canSave)
        #expect(typed.text == "My version")
    }

    @Test func anEditorOpenedBeforeACommentWasSentFollowsItsServerCopy() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        let task = try #require(try await fixture.repository.local().tasks.first { $0.id == "a" })
        try await fixture.repository.comment(task, body: "Draft")
        let comments = try await fixture.repository.local().comments
        var edit = CommentEdit(try #require(comments.last), among: comments)
        edit.text = "Final"
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, sentComments: ["Draft"]))
        try await fixture.repository.synchronize(poll: false)
        edit.refresh(with: try await fixture.repository.local().comments)
        #expect(edit.comment.id == "sent-0")
        #expect(edit.canSave)
        #expect(!edit.changedElsewhere)
        try await fixture.repository.edit(edit.comment, body: edit.text)
        #expect(try await fixture.repository.local().comments.map(\.body) == ["Existing note", "Final"])
    }

    private func connected() async throws -> WorkspaceFixture {
        let fixture = try WorkspaceFixture()
        try await fixture.repository.synchronize(poll: false)
        return fixture
    }

    private func note(in fixture: WorkspaceFixture) async throws -> WorkspaceComment {
        try #require(try await fixture.repository.local().comments.first { $0.id == "note" })
    }
}
