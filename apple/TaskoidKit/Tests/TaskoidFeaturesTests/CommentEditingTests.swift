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
        var untouched = CommentEdit(comments[0])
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
        var edit = CommentEdit(try #require(comments.last))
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

    @Test func anEditorFollowsItsOwnCommentWhenTwoOfflineCommentsHaveTheSameText() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        var edit = try await editorOfTheSecondIdenticalComment(in: fixture)
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, sentComments: ["OK", "OK"]))
        try await fixture.repository.synchronize(poll: false)
        #expect(try await fixture.store.outbox.entries().isEmpty)
        edit.refresh(with: try await fixture.repository.local().comments)
        #expect(edit.comment.id == "sent-1")
        #expect(edit.text == "OK, second")
        try await fixture.repository.edit(edit.comment, body: edit.text)
        #expect(try await fixture.repository.local().comments.map(\.body) == ["Existing note", "OK", "OK, second"])
        try await fixture.repository.synchronize(poll: false)
        guard case .updateComment("sent-1", "\"1\"", let body)? = await fixture.transport.attempts.last?.command else {
            Issue.record("The edit did not reach the second comment")
            return
        }
        #expect(body.body == "OK, second")
    }

    @Test func anEditorFollowsItsOwnCommentBeforeTheOutboxIsSettled() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        var edit = try await editorOfTheSecondIdenticalComment(in: fixture)
        await fixture.transport.onNextOverview { throw SyncError.network }
        await #expect(throws: SyncError.network) { try await fixture.repository.synchronize(poll: false) }
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, sentComments: ["OK", "OK"]))
        try await fixture.repository.engine.refreshForDeepLink()
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.acknowledged, .acknowledged])
        edit.refresh(with: try await fixture.repository.local().comments)
        #expect(edit.comment.id == "sent-1")
    }

    @Test(arguments: [TaskoidError.preconditionFailed, .forbidden])
    func aRejectedEditStaysInTheOpenEditorAndIsSentAgain(refusal: TaskoidError) async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        try await rejectEdit("My version", with: refusal, in: fixture)
        var edit = CommentEdit(try await note(in: fixture))
        #expect(edit.text == "My version")
        try await receiveTheirVersion(in: fixture)
        edit.refresh(with: try await fixture.repository.local().comments)
        try await expectMyVersionIsSentAgain(edit, in: fixture)
    }

    @Test func anEditRejectedWhileItsEditorIsOpenIsKept() async throws {
        let fixture = try await connected()
        defer { fixture.cleanup() }
        try await fixture.repository.edit(note(in: fixture), body: "My version")
        var edit = CommentEdit(try await note(in: fixture))
        await fixture.transport.setWriteError(.problem(.preconditionFailed))
        try await receiveTheirVersion(in: fixture)
        edit.refresh(with: try await fixture.repository.local().comments)
        try await expectMyVersionIsSentAgain(edit, in: fixture)
    }

    private func editorOfTheSecondIdenticalComment(in fixture: WorkspaceFixture) async throws -> CommentEdit {
        let task = try #require(try await fixture.repository.local().tasks.first { $0.id == "a" })
        try await fixture.repository.comment(task, body: "OK")
        try await fixture.repository.comment(task, body: "OK")
        var edit = CommentEdit(try #require(try await fixture.repository.local().comments.last))
        edit.text = "OK, second"
        return edit
    }

    private func rejectEdit(_ body: String, with refusal: TaskoidError, in fixture: WorkspaceFixture) async throws {
        try await fixture.repository.edit(note(in: fixture), body: body)
        await fixture.transport.setWriteError(.problem(refusal))
        try? await fixture.repository.synchronize(poll: false)
    }

    private func receiveTheirVersion(in fixture: WorkspaceFixture) async throws {
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, rewriting: [
            #""body":"Existing note","authorActorId":"actor","createdAt":"2026-01-01T10:00:00Z","version":1"#:
                #""body":"Their version","authorActorId":"actor","createdAt":"2026-01-01T10:00:00Z","version":2"#,
        ]))
        try await fixture.repository.synchronize(poll: false)
    }

    private func expectMyVersionIsSentAgain(_ edit: CommentEdit, in fixture: WorkspaceFixture) async throws {
        #expect(edit.text == "My version")
        #expect(edit.comment.body == "Their version")
        #expect(edit.changedElsewhere)
        #expect(edit.canSave)
        await fixture.transport.setWriteError(nil)
        try await fixture.repository.edit(edit.comment, body: edit.text)
        try await fixture.repository.synchronize(poll: false)
        guard case .updateComment("note", "\"2\"", let body)? = await fixture.transport.attempts.last?.command else {
            Issue.record("The rejected edit was not sent again")
            return
        }
        #expect(body.body == "My version")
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
