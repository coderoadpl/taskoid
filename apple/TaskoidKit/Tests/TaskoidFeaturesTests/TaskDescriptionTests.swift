import Foundation
import TaskoidAPI
import Testing
@testable import TaskoidFeatures
@testable import TaskoidSync

@Suite
struct TaskDescriptionTests {
    @Test func offlineDescriptionEditIsOptimisticAndReplaysOnlyTheChangedField() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(descriptions: ["a": "Call the supplier"]))
        try await fixture.repository.synchronize(poll: false)
        let task = try #require(try await fixture.repository.local().tasks.first { $0.id == "a" })
        #expect(task.description == "Call the supplier")

        let edited = "  Call the supplier\nAsk for żółć and 🧾\n"
        try await fixture.repository.edit(task, change: .init(description: edited))
        let offline = try await fixture.repository.local()
        #expect(offline.tasks.first { $0.id == "a" }?.description == edited)
        #expect(offline.confirmedTasks.first { $0.id == "a" }?.description == "Call the supplier")
        #expect(offline.pending.first?.proposedEdit?.description == edited)

        try await fixture.repository.synchronize(poll: false)
        guard case let .updateTask(id, etag, body) = await fixture.transport.attempts.first?.command else {
            Issue.record("Expected a task update")
            return
        }
        #expect(id == "a" && etag == "\"4\"")
        #expect(body == .init(description: edited))
    }

    @Test func clearingADescriptionSendsAnEmptyString() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(descriptions: ["a": "Obsolete"]))
        try await fixture.repository.synchronize(poll: false)
        let task = try #require(try await fixture.repository.local().tasks.first { $0.id == "a" })
        try await fixture.repository.edit(task, change: .init(description: ""))
        #expect(try await fixture.repository.local().tasks.first { $0.id == "a" }?.description == "")
        try await fixture.repository.synchronize(poll: false)
        guard case let .updateTask(_, _, body) = await fixture.transport.attempts.first?.command else {
            Issue.record("Expected a task update")
            return
        }
        #expect(body.description == "")
    }

    @Test func descriptionLimitCountsUTF8BytesAndRejectsNull() async throws {
        let limit = WorkspaceTaskEdit.descriptionByteLimit
        #expect(WorkspaceTaskEdit.isValidDescription(String(repeating: "a", count: limit)))
        #expect(!WorkspaceTaskEdit.isValidDescription(String(repeating: "a", count: limit + 1)))
        #expect(WorkspaceTaskEdit.isValidDescription(String(repeating: "ż", count: limit / 2)))
        #expect(!WorkspaceTaskEdit.isValidDescription(String(repeating: "ż", count: limit / 2 + 1)))
        #expect(!WorkspaceTaskEdit.isValidDescription("a\u{0}b"))

        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let task = try #require(try await fixture.repository.local().tasks.first { $0.id == "a" })
        await #expect(throws: SyncError.invalidCommand) {
            try await fixture.repository.edit(task, change: .init(description: String(repeating: "a", count: limit + 1)))
        }
        #expect(try await fixture.repository.local().pending.isEmpty)
    }

    @Test func maskedDescriptionIsNeverShownOrOverwritten() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(descriptions: ["f": "[sensitive]"]))
        try await fixture.repository.synchronize(poll: false)
        let task = try #require(try await fixture.repository.local().tasks.first { $0.id == "f" })
        #expect(task.isDescriptionHidden)
        #expect(task.description.isEmpty)
        await #expect(throws: SyncError.invalidCommand) {
            try await fixture.repository.edit(task, change: .init(description: "Replacement"))
        }
        try await fixture.repository.edit(task, change: .init(title: "Allowed rename"))
        #expect(try await fixture.repository.local().tasks.first { $0.id == "f" }?.title == "Allowed rename")
    }

    @Test func rejectedDescriptionStaysAvailableForReview() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let task = try #require(try await fixture.repository.local().tasks.first { $0.id == "a" })
        try await fixture.repository.edit(task, change: .init(description: "My notes"))
        await fixture.transport.setWriteError(.problem(.preconditionFailed))
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, descriptions: ["a": "Server notes"]))
        try? await fixture.repository.synchronize(poll: false)
        let contents = try await fixture.repository.local()
        let conflict = try #require(contents.pending.first)
        #expect(conflict.isConflict)
        #expect(conflict.proposedEdit?.description == "My notes")
        #expect(contents.tasks.first { $0.id == "a" }?.description == "Server notes")
    }

    @Test @MainActor func reopenedTaskShowsTheQueuedOfflineEdit() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(descriptions: ["a": "Call the supplier"]))
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw", now: { WorkspaceFixture.now })
        await model.reload()
        let opened = TaskDetailView(model: model, task: try #require(model.serverTask("a")), review: nil)
        #expect(opened.description == "Call the supplier")
        #expect(await model.saveTaskEdit(opened.baseline, change: .init(description: "Supplier called"), sync: false))

        let reopened = TaskDetailView(model: model, task: try #require(model.serverTask("a")), review: nil)
        #expect(reopened.description == "Supplier called")
        #expect(reopened.baseline.description == "Supplier called")
        #expect(model.serverTask("a")?.description == "Call the supplier")
        #expect(model.task("a")?.pending == true)
    }

    @Test @MainActor func descriptionHiddenAfterAQueuedEditStaysHiddenWhenReopened() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw", now: { WorkspaceFixture.now })
        await model.reload()
        #expect(await model.saveTaskEdit(try #require(model.serverTask("a")), change: .init(title: "Renamed", description: "Private notes"),
                                         sync: false))
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(descriptions: ["a": "[sensitive]"]))
        try await fixture.repository.engine.refreshForDeepLink()
        await model.reload()

        let reopened = TaskDetailView(model: model, task: try #require(model.serverTask("a")), review: nil)
        #expect(reopened.baseline.isDescriptionHidden)
        #expect(reopened.baseline.title == "Renamed")
        #expect(reopened.baseline.description.isEmpty)
        #expect(reopened.description.isEmpty)
        #expect(await TaskSearch.tasks(matching: "Private notes", in: try #require(model.contents)).isEmpty)
    }

    @Test @MainActor func conflictReviewKeepsTheServerBaselineUnderTheRejectedDraft() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw", now: { WorkspaceFixture.now })
        await model.reload()
        #expect(await model.saveTaskEdit(try #require(model.serverTask("a")), change: .init(description: "My notes"), sync: false))
        await fixture.transport.setWriteError(.problem(.preconditionFailed))
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, descriptions: ["a": "Server notes"]))
        try await fixture.repository.synchronize(poll: false)
        await model.reload()

        let server = try #require(model.serverTask("a"))
        let review = TaskDetailView(model: model, task: server, review: model.conflict)
        #expect(review.description == "My notes")
        #expect(review.baseline.description == "Server notes")
        #expect(TaskDetailView(model: model, task: server, review: nil).description == "Server notes")
    }
}
