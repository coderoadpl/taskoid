import Foundation
import TaskoidAPI
import Testing
@testable import TaskoidFeatures
@testable import TaskoidSync

@Suite
struct TaskDetailEditingTests {
    @Test func everyFieldIsOptimisticOfflineAndReplaysOnePatch() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let task = try await Self.task("p", in: fixture)
        #expect(task.sectionID == "now" && task.epicID == "launch" && task.labelIDs == ["home", "work"])
        #expect(task.deadline == .date("2026-02-01") && task.blocked && task.blockedReason == "Waiting for the offer")

        try await fixture.repository.edit(task, change: .init(
            sectionID: .change("later"), statusID: "doing", labels: .init(added: ["phone"], removed: ["home"]),
            epicID: .change("growth"), deadline: .change(.date("2026-03-01")), blockedReason: .change("Waiting for Ola")
        ))
        let offline = try await Self.task("p", in: fixture)
        #expect(offline.pending && offline.sectionID == "later" && offline.statusID == "doing" && offline.category == "started")
        #expect(offline.labelIDs == ["work", "phone"] && offline.epicID == "growth")
        #expect(offline.deadline == .date("2026-03-01") && offline.blockedReason == "Waiting for Ola")
        #expect(try await fixture.repository.local().confirmedTasks.first { $0.id == "p" }?.epicID == "launch")

        #expect(try await Self.sentPatch(fixture) == [
            "sectionId": "later", "statusId": "doing", "labelIds": ["add": ["phone"], "remove": ["home"]] as NSDictionary,
            "epicId": "growth", "deadline": ["kind": "date", "date": "2026-03-01"] as NSDictionary, "blockedReason": "Waiting for Ola",
        ])
        guard case .updateTask("p", "\"7\"", _) = await fixture.transport.attempts.first?.command else {
            Issue.record("Expected a conditional update of the edited task")
            return
        }
    }

    @Test func clearingFieldsSendsExplicitNulls() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let task = try await Self.task("p", in: fixture)
        try await fixture.repository.edit(task, change: .init(sectionID: .change(nil), labels: .init(removed: ["home", "work"]), epicID: .change(nil),
                                                              deadline: .change(nil), blocked: false, blockedReason: .change(nil)))
        let offline = try await Self.task("p", in: fixture)
        #expect(offline.sectionID == nil && offline.epicID == nil && offline.deadline == nil && offline.labelIDs.isEmpty)
        #expect(!offline.blocked && offline.blockedReason == nil)
        #expect(try await Self.sentPatch(fixture) == [
            "sectionId": NSNull(), "epicId": NSNull(), "deadline": NSNull(), "blockedReason": NSNull(), "blocked": false,
            "labelIds": ["remove": ["home", "work"]] as NSDictionary,
        ])
    }

    @Test @MainActor func projectMoveRemapsStatusAndSectionForTheWholeBranch() async throws {
        let fixture = try await Self.organizedFixture(inboxCategories: Self.closedAndStarted)
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        let task = try #require(model.serverTask("p"))
        var draft = TaskDetailDraft(task, workspaceZone: model.timezone)
        draft.select(project: "inb", movedFrom: task, statuses: try #require(model.contents).statuses)
        #expect(draft.sectionID == nil && draft.statusID == "inbox-todo")
        #expect(draft.epicID == "launch" && draft.labelIDs == ["home", "work"])
        let edit = draft.edit(from: task, statuses: try #require(model.contents).statuses)
        #expect(edit == .init(projectID: "inb"))
        #expect(try Self.isValid(draft, from: task, in: model))
        #expect(await model.saveTaskEdit(task, change: edit, sync: false))

        let moved = try #require(model.task("p"))
        #expect(moved.projectID == "inb" && moved.statusID == "inbox-todo" && moved.sectionID == nil && moved.epicID == "launch")
        let child = try #require(model.task("p1"))
        #expect(child.projectID == "inb" && child.statusID == "inbox-todo" && child.parentID == "p" && child.pending)
        let grandchild = try #require(model.task("p11"))
        #expect(grandchild.projectID == "inb" && grandchild.statusID == "inbox-started" && grandchild.sectionID == nil && grandchild.pending)
        #expect(model.task("p2")?.statusID == "inbox-completed" && model.task("p3")?.statusID == "inbox-cancelled")
        #expect(!model.canAddSubtask(to: "p"))
        #expect(try await Self.sentPatch(fixture) == ["projectId": "inb"])
    }

    @Test @MainActor func returningToTheOriginalProjectRestoresItsSectionAndStatus() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        let task = try #require(model.serverTask("p"))
        let statuses = try #require(model.contents).statuses
        var draft = TaskDetailDraft(task, workspaceZone: model.timezone)
        draft.select(project: "inb", movedFrom: task, statuses: statuses)
        draft.select(project: "app", movedFrom: task, statuses: statuses)
        #expect(draft.edit(from: task, statuses: statuses).isEmpty)
    }

    @Test @MainActor func moveWithoutAMatchingStatusWaitsForAChoice() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        let contents = try #require(model.contents)
        let task = try #require(model.serverTask("c"))
        var draft = TaskDetailDraft(task, workspaceZone: model.timezone)
        draft.select(project: "inb", movedFrom: task, statuses: contents.statuses)
        #expect(try draft.statusID == nil && !Self.isValid(draft, from: task, in: model))
        draft.statusID = "inbox-todo"
        #expect(try Self.isValid(draft, from: task, in: model))
        #expect(draft.edit(from: task, statuses: contents.statuses) == .init(projectID: "inb", statusID: "inbox-todo"))
    }

    @Test(arguments: [("started", "p11"), ("completed", "p2"), ("cancelled", "p3")])
    @MainActor func moveIsBlockedWhenADescendantHasNoMatchingStatus(missing: String, blocker: String) async throws {
        let fixture = try await Self.organizedFixture(inboxCategories: Self.closedAndStarted.filter { $0 != missing })
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        let statuses = try #require(model.contents).statuses
        let task = try #require(model.serverTask("p"))
        var draft = TaskDetailDraft(task, workspaceZone: model.timezone)
        draft.select(project: "inb", movedFrom: task, statuses: statuses)
        #expect(draft.statusID == "inbox-todo")
        #expect(try !Self.isValid(draft, from: task, in: model))
        #expect(draft.taskBlockingMove(from: task, applyingTo: task, descendants: model.descendants(of: "p"), statuses: statuses)?.id == blocker)

        draft.select(project: "app", movedFrom: task, statuses: statuses)
        draft.title = "Renamed in place"
        #expect(try Self.isValid(draft, from: task, in: model))
    }

    @Test @MainActor func moveAlreadyAppliedByAnotherClientSettlesWithoutAnEmptyUpdate() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        let baseline = try #require(model.serverTask("p"))
        var draft = TaskDetailDraft(baseline, workspaceZone: model.timezone)
        draft.select(project: "inb", movedFrom: baseline, statuses: try #require(model.contents).statuses)

        await fixture.transport.setSnapshot(try Self.branchMovedOnServer())
        try await fixture.repository.synchronize(poll: false)
        await model.reload()
        let current = try #require(model.serverTask("p"))
        #expect(current.projectID == "inb" && current.etag != baseline.etag)
        let edit = draft.edit(from: baseline, statuses: try #require(model.contents).statuses)
        #expect(edit == .init(projectID: "inb"))
        #expect(await model.saveTaskEdit(current, change: edit, sync: false))
        #expect(model.actionError == nil && model.contents?.pending.isEmpty == true)
        #expect(model.task("p")?.pending == false)
        try await fixture.repository.synchronize(poll: false)
        #expect(await fixture.transport.attempts.isEmpty)
    }

    @Test @MainActor func titleEditStaysSavableAfterAnotherClientMovesTheTask() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        let baseline = try #require(model.serverTask("p"))
        var draft = TaskDetailDraft(baseline, workspaceZone: model.timezone)
        draft.title = "Plan the relaunch"
        let current = try await Self.branchMovedByAnotherClient(fixture, model: model)
        #expect(current.projectID == "inb" && current.statusID != baseline.statusID)

        #expect(try Self.isValid(draft, from: baseline, in: model))
        let edit = draft.edit(from: baseline, statuses: try #require(model.contents).statuses)
        #expect(await model.saveTaskEdit(current, change: edit, sync: false))
        #expect(model.actionError == nil && model.contents?.pending.count == 1)
        #expect(model.task("p")?.projectID == "inb" && model.task("p")?.title == "Plan the relaunch")
        #expect(try await Self.sentPatch(fixture) == ["title": "Plan the relaunch"])
    }

    @Test @MainActor func unrelatedFieldEditsNeverMoveTheTaskBack() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        let baseline = try #require(model.serverTask("p"))
        var draft = TaskDetailDraft(baseline, workspaceZone: model.timezone)
        draft.description = "Agenda"
        draft.priority = 1
        draft.toggle(label: "phone")
        draft.epicID = "growth"
        draft.blockedReason = "Waiting for Ola"
        let current = try await Self.branchMovedByAnotherClient(fixture, model: model)

        #expect(try Self.isValid(draft, from: baseline, in: model))
        let edit = draft.edit(from: baseline, statuses: try #require(model.contents).statuses)
        #expect(await model.saveTaskEdit(current, change: edit, sync: false))
        #expect(try await Self.sentPatch(fixture) == [
            "description": "Agenda", "priority": 1, "labelIds": ["add": ["phone"]] as NSDictionary,
            "epicId": "growth", "blockedReason": "Waiting for Ola",
        ])
    }

    @Test @MainActor func statusOrSectionOfTheFormerProjectCannotBeSavedAfterAMove() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        let baseline = try #require(model.serverTask("p"))
        var status = TaskDetailDraft(baseline, workspaceZone: model.timezone)
        status.statusID = "doing"
        var section = TaskDetailDraft(baseline, workspaceZone: model.timezone)
        section.sectionID = "later"
        #expect(try Self.isValid(status, from: baseline, in: model) && Self.isValid(section, from: baseline, in: model))

        _ = try await Self.branchMovedByAnotherClient(fixture, model: model)
        #expect(try !Self.isValid(status, from: baseline, in: model) && !Self.isValid(section, from: baseline, in: model))
    }

    @Test func editsTheServerAlreadyHasAreNeverQueued() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let task = try await Self.task("p", in: fixture)
        let alreadyApplied: [WorkspaceTaskEdit] = [
            .init(title: "  Plan the launch "), .init(description: ""), .init(projectID: "app"), .init(sectionID: .change("now")),
            .init(statusID: "todo"), .init(priority: 2), .init(labels: .init(added: ["home"], removed: ["phone"])),
            .init(epicID: .change("launch")), .init(due: .change(nil)), .init(deadline: .change(.date("2026-02-01"))),
            .init(blocked: true), .init(blockedReason: .change("Waiting for the offer")),
        ]
        for change in alreadyApplied { try await fixture.repository.edit(task, change: change) }
        #expect(try await fixture.repository.local().pending.isEmpty)

        try await fixture.repository.edit(task, change: .init(projectID: "app", priority: 1, labels: .init(added: ["home", "phone"])))
        #expect(try await Self.sentPatch(fixture) == ["priority": 1, "labelIds": ["add": ["phone"]] as NSDictionary])
    }

    @Test func settlingAReviewedEditDiscardsItsRejectedCopy() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.edit(try await Self.task("p", in: fixture), change: .init(projectID: "inb"))
        await fixture.transport.setWriteError(.problem(.preconditionFailed))
        await fixture.transport.setSnapshot(try Self.branchMovedOnServer())
        try await fixture.repository.synchronize(poll: false)
        let rejected = try #require(try await fixture.repository.local().pending.first)
        #expect(rejected.isConflict)

        try await fixture.repository.edit(try await Self.task("p", in: fixture), change: .init(projectID: "inb"), replacing: rejected)
        #expect(try await fixture.repository.local().pending.isEmpty)
        #expect(await fixture.transport.attempts.count == 1)
    }

    @Test(.timeLimit(.minutes(1))) func settlementKeepsTheRejectedCopyWhenASyncCommitsANewerTaskFirst() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.edit(try await Self.task("p", in: fixture), change: .init(projectID: "inb"))
        await fixture.transport.setWriteError(.problem(.preconditionFailed))
        await fixture.transport.setSnapshot(try Self.branchMovedOnServer())
        try await fixture.repository.synchronize(poll: false)
        let rejected = try #require(try await fixture.repository.local().pending.first)
        let reviewed = try await Self.task("p", in: fixture)

        let written = AsyncStream<Void>.makeStream()
        let commit = DispatchSemaphore(value: 0)
        let sync = Task {
            try await fixture.store.write { transaction in
                var record = try #require(try transaction.task(id: "p"))
                var fields = try #require(try JSONSerialization.jsonObject(with: record.json) as? [String: Any])
                fields["version"] = 9
                record.json = try JSONSerialization.data(withJSONObject: fields)
                try transaction.upsert(record)
                written.continuation.yield()
                commit.wait()
            }
        }
        for await _ in written.stream { break }
        let settlement = Task { try await fixture.repository.edit(reviewed, change: .init(projectID: "inb"), replacing: rejected) }
        try await Task.sleep(for: .milliseconds(300))
        commit.signal()
        try await sync.value
        await #expect(throws: SyncError.superseded) { try await settlement.value }
        #expect(try await fixture.repository.local().pending.map(\.id) == [rejected.id])

        await #expect(throws: SyncError.superseded) {
            try await fixture.repository.edit(reviewed, change: .init(projectID: "inb"), replacing: rejected)
        }
        #expect(try await fixture.repository.local().pending.map(\.id) == [rejected.id])

        let refreshed = try await Self.task("p", in: fixture)
        #expect(refreshed.etag == "\"9\"")
        try await fixture.repository.edit(refreshed, change: .init(projectID: "inb"), replacing: rejected)
        #expect(try await fixture.repository.local().pending.isEmpty)
    }

    @Test func staleEditIsNotSettledAgainstAnOldServerCopy() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let stale = try await Self.task("p", in: fixture)
        await fixture.transport.setSnapshot(try Self.branchMovedOnServer())
        try await fixture.repository.synchronize(poll: false)
        await #expect(throws: SyncError.superseded) {
            try await fixture.repository.edit(stale, change: .init(projectID: "app"))
        }
    }

    @Test @MainActor func reviewKeepsTheDetachAfterTheParentMovedToTheSameProject() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        let subtask = try #require(model.serverTask("p1"))
        var draft = TaskDetailDraft(subtask, workspaceZone: model.timezone)
        draft.select(project: "inb", movedFrom: subtask, statuses: try #require(model.contents).statuses)
        #expect(await model.saveTaskEdit(subtask, change: draft.edit(from: subtask, statuses: try #require(model.contents).statuses), sync: false))
        await fixture.transport.setWriteError(.problem(.preconditionFailed))
        await fixture.transport.setSnapshot(try Self.branchMovedOnServer())
        try await fixture.repository.synchronize(poll: false)
        await model.reload()

        let server = try #require(model.serverTask("p1"))
        #expect(server.projectID == "inb" && server.parentID == "p")
        let review = TaskDetailView(model: model, task: server, review: model.conflict)
        let edit = review.draft.edit(from: review.baseline, statuses: try #require(model.contents).statuses)
        #expect(!edit.isEmpty)
        #expect(try Self.isValid(review.draft, from: review.baseline, in: model))
        #expect(await model.saveTaskEdit(server, change: edit, replacing: model.conflict, sync: false))
        #expect(model.task("p1")?.parentID == nil && model.task("p1")?.projectID == "inb")
        await fixture.transport.setWriteError(nil)
        #expect(try await Self.sentPatch(fixture) == ["parentId": NSNull()])
        guard case .updateTask("p1", "\"2\"", _) = await fixture.transport.attempts.last?.command else {
            Issue.record("Expected the detach against the reviewed server version")
            return
        }
    }

    @Test @MainActor func openSubtaskMoveKeepsTheDetachWhenTheParentMovesFirst() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        let baseline = try #require(model.serverTask("p1"))
        var draft = TaskDetailDraft(baseline, workspaceZone: model.timezone)
        draft.select(project: "inb", movedFrom: baseline, statuses: try #require(model.contents).statuses)
        await fixture.transport.setSnapshot(try Self.branchMovedOnServer())
        try await fixture.repository.synchronize(poll: false)
        await model.reload()
        let edit = draft.edit(from: baseline, statuses: try #require(model.contents).statuses)
        #expect(await model.saveTaskEdit(try #require(model.serverTask("p1")), change: edit, sync: false))
        #expect(try await Self.sentPatch(fixture) == ["parentId": NSNull()])
    }

    @Test func movingASubtaskToAnotherProjectDetachesItFromItsParent() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.edit(try await Self.task("p1", in: fixture), change: .init(projectID: "inb"))
        let moved = try await Self.task("p1", in: fixture)
        #expect(moved.parentID == nil && moved.epicID == "launch" && moved.projectID == "inb")
        #expect(try await Self.sentPatch(fixture) == ["projectId": "inb", "parentId": NSNull()])
    }

    @Test func epicBelongsToTheRootTaskAndReachesItsSubtasks() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let subtask = try await Self.task("p1", in: fixture)
        await #expect(throws: SyncError.invalidCommand) {
            try await fixture.repository.edit(subtask, change: .init(epicID: .change("growth")))
        }
        #expect(try await fixture.repository.local().pending.isEmpty)
        try await fixture.repository.edit(try await Self.task("p", in: fixture), change: .init(epicID: .change("growth")))
        #expect(try await Self.task("p1", in: fixture).epicID == "growth")
        #expect(try await Self.task("p11", in: fixture).epicID == "growth")
        #expect(try await Self.task("a", in: fixture).epicID == nil)
    }

    @Test @MainActor func subtaskIsListedOfflineAndReplacedByItsServerCopy() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        #expect(model.subtasks(of: "p").map(\.id) == ["p1", "p2"])
        await fixture.transport.setWriteError(.network)
        #expect(await model.addSubtask(to: "p", title: "  Send invitations "))
        let unsent = try #require(model.unsentSubtasks(of: "p").first)
        #expect(unsent.title == "Send invitations" && unsent.projectID == "app" && unsent.delivery == .pending)
        #expect(model.unsentSubtasks(of: "p").count == 1)

        await fixture.transport.setWriteError(nil)
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(
            version: 5, createdTasks: [("Send invitations", "app")], organized: true,
            fields: ["created-0": #""parentId":"p","epicId":"launch""#]
        ))
        await model.synchronize(waitForCurrent: true)
        guard case .createTask(let body) = await fixture.transport.attempts.last?.command else {
            Issue.record("Expected a created subtask")
            return
        }
        #expect(body == .init(title: "Send invitations", parentId: "p", projectId: "app"))
        #expect(model.unsentSubtasks(of: "p").isEmpty)
        #expect(model.subtasks(of: "p").filter { $0.title == "Send invitations" }.map(\.id) == ["created-0"])
    }

    @Test @MainActor func subtasksStopAtTheServerDepthLimit() async throws {
        let fixture = try await Self.organizedFixture(fields: [
            "a": #""parentId":"p11""#, "b": #""parentId":"a""#,
        ])
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        #expect(model.canAddSubtask(to: "p") && model.canAddSubtask(to: "p11") && model.canAddSubtask(to: "a"))
        #expect(!model.canAddSubtask(to: "b"))
        #expect(await !model.addSubtask(to: "b", title: "Too deep"))
        #expect(await fixture.transport.attempts.isEmpty)
    }

    @Test @MainActor func parentWaitsForItsOpenSubtasks() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        #expect(model.hasOpenSubtasks("p") && model.hasOpenSubtasks("p1") && !model.hasOpenSubtasks("p11"))
        #expect(!model.toggle("p"))
        #expect(model.actionError != nil)
        #expect(model.contents?.pending.isEmpty == true)

        let task = try #require(model.serverTask("p"))
        var draft = TaskDetailDraft(task, workspaceZone: model.timezone)
        draft.statusID = "done"
        #expect(try !Self.isValid(draft, from: task, in: model, canComplete: false))
        #expect(try Self.isValid(draft, from: task, in: model))
    }

    @Test @MainActor func unblockingClearsTheReasonAndBlankReasonsAreNotSent() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        let task = try #require(model.serverTask("p"))
        var draft = TaskDetailDraft(task, workspaceZone: model.timezone)
        draft.blocked = false
        #expect(draft.edit(from: task, statuses: []) == .init(blocked: false, blockedReason: .change(nil)))
        draft.blocked = true
        #expect(draft.edit(from: task, statuses: []).isEmpty)
        draft.blockedReason = " \n"
        #expect(draft.edit(from: task, statuses: []) == .init(blockedReason: .change(nil)))

        let open = try #require(model.serverTask("a"))
        var blocking = TaskDetailDraft(open, workspaceZone: model.timezone)
        blocking.blockedReason = "Typed and then left unblocked"
        #expect(blocking.edit(from: open, statuses: []).isEmpty)
        blocking.blocked = true
        #expect(blocking.edit(from: open, statuses: []) == .init(blocked: true, blockedReason: .change("Typed and then left unblocked")))
    }

    @Test func blockedReasonLimitCountsCodePoints() async throws {
        let limit = WorkspaceTaskEdit.blockedReasonLimit
        #expect(WorkspaceTaskEdit.isValidBlockedReason(String(repeating: "🧾", count: limit)))
        #expect(!WorkspaceTaskEdit.isValidBlockedReason(String(repeating: "a", count: limit + 1)))
        #expect(!WorkspaceTaskEdit.isValidBlockedReason("a\u{0}b"))
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let task = try await Self.task("p", in: fixture)
        await #expect(throws: SyncError.invalidCommand) {
            try await fixture.repository.edit(task, change: .init(blockedReason: .change(String(repeating: "a", count: limit + 1))))
        }
    }

    @Test func maskedBlockedReasonIsNeverShownOrOverwritten() async throws {
        let fixture = try await Self.organizedFixture(fields: ["f": #""blockedReason":"[sensitive]""#])
        defer { fixture.cleanup() }
        let task = try await Self.task("f", in: fixture)
        #expect(task.isBlockedReasonHidden && task.blockedReason == nil)
        await #expect(throws: SyncError.invalidCommand) {
            try await fixture.repository.edit(task, change: .init(blockedReason: .change("Replacement")))
        }
        var draft = TaskDetailDraft(task, workspaceZone: .gmt)
        draft.blocked = true
        #expect(draft.edit(from: task, statuses: []) == .init(blocked: true))
    }

    @Test @MainActor func reopenedTaskKeepsEveryQueuedFieldAndIgnoresTheServerCopy() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        let opened = TaskDetailView(model: model, task: try #require(model.serverTask("p")), review: nil)
        let change = WorkspaceTaskEdit(sectionID: .change("later"), labels: .init(added: ["phone"]), epicID: .change(nil),
                                       deadline: .change(nil), blocked: false, blockedReason: .change(nil))
        #expect(await model.saveTaskEdit(opened.baseline, change: change, sync: false))

        let relaunched = try await Self.model(fixture)
        let reopened = TaskDetailView(model: relaunched, task: try #require(relaunched.serverTask("p")), review: nil).draft
        #expect(reopened.sectionID == "later" && reopened.epicID == nil && reopened.deadline.due == nil)
        #expect(reopened.labelIDs == ["home", "work", "phone"])
        #expect(!reopened.blocked && reopened.blockedReason.isEmpty)
    }

    @Test @MainActor func rejectedMoveIsReviewedAgainstTheServerCopy() async throws {
        let fixture = try await Self.organizedFixture()
        defer { fixture.cleanup() }
        let model = try await Self.model(fixture)
        #expect(await model.saveTaskEdit(try #require(model.serverTask("p")),
                                         change: .init(projectID: "inb", labels: .init(added: ["phone"])), sync: false))
        await fixture.transport.setWriteError(.problem(.preconditionFailed))
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, organized: true))
        try await fixture.repository.synchronize(poll: false)
        await model.reload()

        let server = try #require(model.serverTask("p"))
        #expect(model.task("p")?.projectID == "app" && model.task("p1")?.pending == false)
        let review = TaskDetailView(model: model, task: server, review: model.conflict)
        #expect(review.baseline.projectID == "app")
        #expect(review.draft.projectID == "inb" && review.draft.labelIDs == ["home", "work", "phone"])
        #expect(review.draft.edit(from: review.baseline, statuses: try #require(model.contents).statuses) ==
                .init(projectID: "inb", labels: .init(added: ["phone"])))
    }

    private static let closedAndStarted = ["started", "completed", "cancelled"]

    private static func branchMovedOnServer() throws -> SyncSnapshot {
        try WorkspaceFixture.snapshot(version: 5, organized: true, inboxCategories: closedAndStarted, branchInInbox: true)
    }

    @MainActor private static func branchMovedByAnotherClient(_ fixture: WorkspaceFixture, model: MacTasksModel) async throws -> WorkspaceTask {
        await fixture.transport.setSnapshot(try branchMovedOnServer())
        try await fixture.repository.synchronize(poll: false)
        await model.reload()
        return try #require(model.serverTask("p"))
    }

    @MainActor private static func isValid(_ draft: TaskDetailDraft, from baseline: WorkspaceTask, in model: MacTasksModel,
                                           canComplete: Bool = true) throws -> Bool {
        let contents = try #require(model.contents)
        return draft.isValid(from: baseline, applyingTo: try #require(model.serverTask(baseline.id)), descendants: model.descendants(of: baseline.id),
                             statuses: contents.statuses, sections: contents.sections, canComplete: canComplete)
    }

    private static func organizedFixture(fields: [String: String] = [:], inboxCategories: [String] = []) async throws -> WorkspaceFixture {
        let fixture = try WorkspaceFixture()
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(organized: true, fields: fields, inboxCategories: inboxCategories))
        try await fixture.repository.synchronize(poll: false)
        return fixture
    }

    private static func task(_ id: String, in fixture: WorkspaceFixture) async throws -> WorkspaceTask {
        try #require(try await fixture.repository.local().tasks.first { $0.id == id })
    }

    @MainActor private static func model(_ fixture: WorkspaceFixture) async throws -> MacTasksModel {
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw", now: { WorkspaceFixture.now })
        await model.reload()
        return model
    }

    private static func sentPatch(_ fixture: WorkspaceFixture) async throws -> NSDictionary {
        try await fixture.repository.synchronize(poll: false)
        guard case .updateTask(_, _, let body) = await fixture.transport.attempts.last?.command else {
            Issue.record("Expected a task update")
            return [:]
        }
        return try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? NSDictionary)
    }
}
