import Foundation
import TaskoidAPI
import TaskoidStore
import Testing
@testable import TaskoidSync
@testable import TaskoidFeatures

@Suite
struct WorkspaceFlowTests {
    @Test @MainActor func offlineProjectionDrivesSidebarListsFiltersAndBoard() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        await fixture.transport.setVerification(.network)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw", now: { WorkspaceFixture.now })
        #expect(model.destination == .portfolio)
        #expect(WorkspaceDestination.primary == [.portfolio, .overview, .inbox, .today, .upcoming, .projects])
        await model.reload()
        #expect(model.activeProjects.map(\.name) == ["App", "Sensitive"])
        #expect(model.dispatch(.navigate(.inbox)))
        #expect(model.taskGroups.flatMap(\.tasks).map(\.id) == ["a"])
        #expect(model.dispatch(.navigate(.today)))
        #expect(model.taskGroups.map(\.title) == ["Overdue", "Today"])
        #expect(model.taskGroups.map { $0.tasks.map(\.id) } == [["a", "f"], ["b"]])
        #expect(model.dispatch(.next))
        #expect(model.selectedTask?.id == "a")
        #expect(model.dispatch(.next))
        #expect(model.selectedTask?.id == "f")
        #expect(model.dispatch(.previous))
        #expect(model.selectedTask?.id == "a")
        #expect(model.dispatch(.edit))
        #expect(model.sheet?.id == "task-a-detail")
        #expect(model.dispatch(.navigate(.upcoming)))
        #expect(model.taskGroups.map(\.title) == ["2026-01-03"])
        #expect(model.taskGroups.flatMap(\.tasks).map(\.id) == ["c"])
        #expect(model.dispatch(.navigate(.project("app"))))
        #expect(model.title == "App")
        #expect(model.taskGroups.flatMap(\.tasks).map(\.id) == ["b", "c", "d", "e"])
        let lanes = BoardColumn.make(model.statuses(for: "app"), tasks: model.taskGroups.flatMap(\.tasks))
        #expect(lanes.map(\.title) == ["To do", "Doing", "Done"])
        #expect(lanes.map { $0.tasks.map(\.id) } == [["b", "e"], ["c"], ["d"]])
        model.filter = .blocked
        #expect(model.taskGroups.flatMap(\.tasks).map(\.id) == ["c"])
        #expect(model.contents?.comments.first?.body == "Existing note")
        let widget = try await fixture.store.widgetSnapshot(.today)
        #expect(!widget.rows.contains { $0.entityId == "f" })
        let projects = try await fixture.store.widgetSnapshot(.project)
        #expect(!projects.rows.contains { $0.entityId == "private" })
    }

    @Test @MainActor func derivedListsFollowNewContentsSelectionAndFilter() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        await fixture.transport.setVerification(.network)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw", now: { WorkspaceFixture.now })
        await model.reload()
        #expect(model.dispatch(.navigate(.inbox)))
        #expect(model.dispatch(.next))
        #expect(model.selectedTask?.title == model.taskGroups.first?.tasks.first?.title)
        let inbox = try #require(model.selectedTask)
        let statuses = try #require(model.contents?.statuses)
        #expect(model.statusByID.keys.sorted() == statuses.map(\.id).sorted())

        try await fixture.repository.edit(inbox, change: .init(title: "Renamed in place"))
        await model.reload()
        #expect(model.taskGroups.flatMap(\.tasks).map(\.title) == ["Renamed in place"])
        #expect(model.selectedTask?.title == "Renamed in place")

        #expect(model.dispatch(.navigate(.project("app"))))
        #expect(model.selectedTask == nil)
        model.filter = .blocked
        #expect(model.taskGroups.flatMap(\.tasks).map(\.id) == ["c"])
        model.filter = .all
        #expect(model.taskGroups.flatMap(\.tasks).map(\.id) == ["b", "c", "d", "e"])
    }

    @Test func discreteWritesQueueOfflineAndReplayWithProjectionETags() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let contents = try await fixture.repository.local()
        let inbox = try #require(contents.tasks.first { $0.id == "a" })
        let board = try #require(contents.tasks.first { $0.id == "b" })
        let done = try #require(contents.tasks.first { $0.id == "d" })
        let due = WorkspaceDue.instant(WorkspaceFixture.now, timezone: "Europe/Warsaw")
        try await fixture.repository.edit(inbox, change: .init(title: "Edited title", priority: 1, due: .change(due)))
        try await fixture.repository.edit(board, change: .init(statusID: "doing"))
        try await fixture.repository.toggle(done)
        let open = try #require(contents.tasks.first { $0.id == "c" })
        try await fixture.repository.toggle(open)
        try await fixture.repository.comment(inbox, body: "A new note")
        try await fixture.repository.capture("Book a table tomorrow", projectID: nil)

        let offline = try await fixture.repository.local()
        #expect(offline.pending.map(\.kind) == [.updateTask, .updateTask, .reopenTask, .completeTask, .addComment, .quickCapture])
        #expect(offline.tasks.first { $0.id == "a" }?.due == due)
        #expect(offline.tasks.first { $0.id == "b" }?.category == "started")
        #expect(offline.tasks.first { $0.id == "d" }?.isClosed == false)
        #expect(offline.tasks.first { $0.id == "c" }?.isClosed == true)
        #expect(offline.confirmedTasks.first { $0.id == "a" }?.title == "Triage inbox")
        #expect(await fixture.transport.attempts.isEmpty)

        try await fixture.repository.synchronize(poll: false)
        let sent = await fixture.transport.attempts.map(\.command)
        try #require(sent.count == 6)
        guard case let .updateTask(id, etag, patch) = sent[0],
              case let .updateTask(boardID, boardETag, move) = sent[1],
              case let .reopenTask(reopened, reopenETag, _) = sent[2],
              case let .completeTask(completed, completeETag, _) = sent[3],
              case let .addComment(commented, comment) = sent[4],
              case let .quickCapture(capture) = sent[5] else { Issue.record("Unexpected write sequence"); return }
        #expect(id == "a" && etag == "\"4\"" && patch.title == "Edited title" && patch.priority == 1)
        guard case .change(let decoded) = try WorkspaceTaskEdit(patch).due else { Issue.record("Due not encoded"); return }
        #expect(decoded == due)
        #expect(boardID == "b" && boardETag == "\"1\"" && move.statusId == "doing")
        #expect(reopened == "d" && reopenETag == "\"1\"" && completed == "c" && completeETag == "\"1\"")
        #expect(commented == "a" && comment.body == "A new note")
        #expect(capture.text == "Book a table tomorrow")
        #expect(await fixture.transport.quickRequests.first?.referenceInstant == WorkspaceFixture.now)
        #expect(try await fixture.repository.local().pending.isEmpty)
    }

    @Test @MainActor func menuCaptureAppearsInWorkspaceQueueAndReplaysThroughWorkspace() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let capture = QuickAddModel(engine: fixture.repository.engine, debounce: .zero, now: { WorkspaceFixture.now })
        capture.setNetworkAvailable(false)
        capture.text = "Book a table tomorrow"
        await capture.submit()

        let queued = try #require(try await fixture.repository.local().pending.first)
        #expect(queued.kind == .quickCapture)
        #expect(queued.rawText == "Book a table tomorrow")
        #expect(capture.pendingCaptureCount == 1)

        try await fixture.repository.synchronize(poll: false)
        await capture.refreshUnsynced()
        #expect(try await fixture.repository.local().pending.isEmpty)
        #expect(capture.pendingCaptureCount == 0)
        #expect(capture.saved == .synced)
    }

    @Test @MainActor func paletteReplacesSheetInPlaceAndNavigationDismissesIt() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw")
        await model.reload()
        model.dispatch(.navigate(.inbox))
        model.dispatch(.next)

        for (action, sheetID) in [(WorkspaceAction.quickAdd, "quick-add-new"), (.unsynced, "unsynced"), (.edit, "task-a-detail")] {
            model.dispatch(.palette)
            model.runPaletteAction(action)
            #expect(model.showsSheet)
            #expect(model.sheet?.id == sheetID)
        }
        model.dispatch(.palette)
        model.runPaletteAction(.navigate(.today))
        #expect(!model.showsSheet)
        #expect(model.destination == .today)
    }

    @Test @MainActor func consecutiveShortcutTogglesQueueBothTasksInOrder() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        await fixture.transport.setVerification(.network)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw")
        await model.reload()
        model.dispatch(.navigate(.project("app")))

        #expect(model.dispatch(.next))
        #expect(model.dispatch(.toggleComplete))
        #expect(model.dispatch(.next))
        #expect(model.dispatch(.toggleComplete))
        #expect(await model.mutate(sync: false) {})

        let writes = try await fixture.repository.local().pending
        #expect(writes.map(\.taskID) == ["b", "c"])
        #expect(writes.map(\.kind) == [.completeTask, .completeTask])
        #expect(!model.writing)
    }

    @Test func confirmedTaskCannotBypassQueuedOrAttemptedWriteGuards() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let task = try #require(try await fixture.repository.local().confirmedTasks.first { $0.id == "a" })
        #expect(!task.pending)
        let outcomes = try await withThrowingTaskGroup(of: Bool.self, returning: [Bool].self) { group in
            for title in ["First edit", "Second edit"] {
                group.addTask {
                    do {
                        try await fixture.repository.edit(task, change: .init(title: title))
                        return true
                    } catch SyncError.busy {
                        return false
                    }
                }
            }
            return try await group.reduce(into: []) { $0.append($1) }
        }
        #expect(outcomes.filter { $0 }.count == 1)
        await #expect(throws: SyncError.busy) { try await fixture.repository.toggle(task) }
        let queued = try #require(try await fixture.store.outbox.entries().first)
        let id = try #require(queued.id)
        let claim = try await fixture.store.outbox.claim(id: id, lease: .init(owner: "test", duration: 90), now: WorkspaceFixture.now)
        try #require(claim != nil)

        await #expect(throws: SyncError.busy) { try await fixture.repository.edit(task, change: .init(title: "Third edit")) }
        await #expect(throws: SyncError.busy) { try await fixture.repository.toggle(task) }
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.attempted])
    }

    @Test func editCannotReplaceARejectedCompletion() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let task = try #require(try await fixture.repository.local().confirmedTasks.first { $0.id == "a" })
        try await fixture.repository.toggle(task)
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5))
        await fixture.transport.setWriteError(.problem(.preconditionFailed))
        try await fixture.repository.synchronize(poll: false)
        let contents = try await fixture.repository.local()
        let current = try #require(contents.confirmedTasks.first { $0.id == "a" })
        let completion = try #require(contents.pending.first)
        #expect(completion.kind == .completeTask && completion.isConflict && completion.rejectedETag != current.etag)

        await #expect(throws: SyncError.invalidCommand) {
            try await fixture.repository.edit(current, change: .init(title: "Wrong replacement"), replacing: completion)
        }
        #expect(try await fixture.repository.local().pending.map(\.id) == [completion.id])
    }

    @Test func conflictRefreshLeavesOriginalDraftUntilExplicitReplacement() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let task = try #require(try await fixture.repository.local().tasks.first { $0.id == "a" })
        try await fixture.repository.edit(task, change: .init(title: "Local draft", due: .change(nil)))
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(title: "Server winner", version: 5))
        await fixture.transport.setWriteError(.problem(.preconditionFailed))
        try await fixture.repository.synchronize(poll: false)
        let after = try await fixture.repository.local()
        let current = try #require(after.tasks.first { $0.id == "a" })
        let rejected = try #require(after.pending.first)
        #expect(current.title == "Server winner" && current.etag == "\"5\"")
        #expect(rejected.isConflict && rejected.rejectedETag == "\"4\"")
        #expect(rejected.copyText.contains("Local draft"))
        let draft = try #require(rejected.proposedEdit)
        guard case .change(nil) = draft.due else { Issue.record("Missing explicit due clear"); return }
        await #expect(throws: SyncError.invalidCommand) { try await fixture.repository.edit(task, change: draft, replacing: rejected) }
        #expect(try await fixture.repository.local().pending.first?.id == rejected.id)
        await fixture.transport.setWriteError(nil)
        try await fixture.repository.edit(current, change: draft, replacing: rejected)
        let replacement = try #require(try await fixture.repository.local().pending.first)
        #expect(replacement.id != rejected.id && replacement.state == .queued)
        await #expect(throws: SyncError.superseded) { try await fixture.repository.discard(rejected) }
        try await fixture.repository.synchronize(poll: false)
        let attempts = await fixture.transport.attempts
        #expect(attempts.map(\.key) == [rejected.id, replacement.id])
        guard case let .updateTask(_, etag, _) = attempts.last?.command else { Issue.record("Missing retried edit"); return }
        #expect(etag == "\"5\"")
    }

    @Test func unsyncedRetryKeepsKeyAndNeedsReviewCanFixSendPlainOrDiscard() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        await fixture.transport.setBlockers(true)
        for text in ["Fix me", "Save me", "Throw me away"] { try await fixture.repository.capture(text, projectID: nil) }
        try await fixture.repository.synchronize(poll: false)
        let reviewed = try await fixture.repository.local().pending
        try #require(reviewed.count == 3)
        #expect(reviewed.allSatisfy { $0.canEditCapture })
        #expect(reviewed.allSatisfy { $0.reason.contains("review") })
        try await fixture.repository.capture("Fixed", projectID: nil, replacing: reviewed[0])
        try await fixture.repository.capture("Save me", projectID: nil, replacing: reviewed[1], plain: true)
        try await fixture.repository.discard(reviewed[2])
        let queued = try await fixture.repository.local().pending
        #expect(queued.map(\.kind) == [.quickCapture, .createTask])
        await fixture.transport.setBlockers(false)
        await fixture.transport.setWriteError(.network)
        await #expect(throws: SyncError.network) { try await fixture.repository.synchronize(poll: false) }
        #expect(try await fixture.repository.local().pending.first?.isRetryable == true)
        await fixture.transport.setWriteError(nil)
        try await fixture.repository.synchronize(poll: false)
        #expect(await fixture.transport.attempts.map(\.key) == [queued[0].id, queued[0].id, queued[1].id])
        #expect(await fixture.transport.quickRequests.last?.referenceInstant == WorkspaceFixture.now)
        #expect(try await fixture.repository.local().pending.isEmpty)
    }

    @Test @MainActor func overviewKeepsCacheOfflineRetriesEpochAndPurgesOnRevocation() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw")
        await model.reload()
        let reached = AsyncStream<Void>.makeStream()
        let resume = AsyncStream<Void>.makeStream()
        await fixture.transport.onNextOverview {
            reached.continuation.yield(())
            reached.continuation.finish()
            for await _ in resume.stream { break }
            throw SyncError.network
        }
        let refresh = Task { await model.loadOverview() }
        for await _ in reached.stream { break }
        #expect(model.overview?.projects.first?.title == "Saved App")
        resume.continuation.yield(())
        resume.continuation.finish()
        await refresh.value
        #expect(model.overviewError != nil)
        #expect(model.overview?.projects.first?.title == "Saved App")
        let count = await fixture.transport.overviews
        await fixture.transport.onNextOverview {
            await fixture.transport.setOverview(try WorkspaceFixture.overview("New App"))
            try await fixture.store.write { try $0.setMeta(.accessEpoch, UUID().uuidString) }
        }
        await model.loadOverview()
        #expect(await fixture.transport.overviews == count + 2)
        #expect(model.overview?.projects.first?.title == "New App")
        #expect(try await fixture.repository.reads.cachedOverview()?.projects.first?.title == "New App")

        try await fixture.repository.capture("Keep this local draft", projectID: nil)
        await fixture.transport.setVerification(.problem(.unauthorized))
        await model.loadOverview()
        #expect(model.overview == nil)
        #expect(model.contents?.accessRevoked == true)
        #expect(model.contents?.projects.isEmpty == true && model.contents?.tasks.isEmpty == true)
        let blocked = try #require(model.pendings.first)
        #expect(blocked.state == .blocked && blocked.copyText == "Keep this local draft")
        #expect(!blocked.isRetryable && blocked.canDiscard)
        try await fixture.repository.discard(blocked)
        #expect(try await fixture.repository.local().pending.isEmpty)
    }

    @Test func workLogsUseTaskScopeAndSortChronologically() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let logs = try await fixture.repository.reads.taskWorkLogs(taskID: "a")
        #expect(await fixture.transport.logTaskIDs == ["a"])
        #expect(TaskWorkLogOrder.chronological(logs.items).map(\.id) == ["old", "new"])
        #expect(logs.items.first?.action == .url("https://example.test/threads/one"))
    }

    @Test func shortcutsAndPaletteOnlyDispatchMatchingCommands() {
        var keys = WorkspaceShortcuts()
        for (index, destination) in zip(["p", "o", "i", "t", "u"], WorkspaceDestination.primary).enumerated() {
            let time = Double(index) * 2
            #expect(keys.route("g", at: time, typing: false, modified: false).consumed)
            #expect(keys.route(destination.0, at: time + 0.1, typing: false, modified: false).0 == .navigate(destination.1))
        }
        #expect(keys.route("g", at: 20, typing: false, modified: false).consumed)
        #expect(!keys.route("p", at: 21, typing: false, modified: false).consumed)
        for (key, action): (String, WorkspaceAction) in [("q", .quickAdd), ("j", .next), ("k", .previous), ("x", .toggleComplete), ("e", .edit)] {
            #expect(keys.route(key, at: 30, typing: false, modified: false).0 == action)
            #expect(!keys.route(key, at: 30, typing: true, modified: false).consumed)
            #expect(!keys.route(key, at: 30, typing: false, modified: true).consumed)
        }
        let results = WorkspacePaletteItem.matching(" upcom ", commands: WorkspacePaletteItem.commands)
        #expect(results.map(\.action) == [.navigate(.upcoming)])
        #expect(WorkspacePaletteItem.matching("quick", commands: WorkspacePaletteItem.commands).map(\.action) == [.quickAdd])
    }
}
