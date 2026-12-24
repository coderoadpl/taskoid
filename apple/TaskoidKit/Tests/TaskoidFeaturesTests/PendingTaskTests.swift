import Foundation
import TaskoidAPI
import Testing
@testable import TaskoidFeatures
@testable import TaskoidSync

@Suite @MainActor
struct PendingTaskTests {
    @Test func offlineTaskIsListedInTheInboxUntilItSyncs() async throws {
        let (fixture, model) = try await syncedModel()
        defer { fixture.cleanup() }
        try await fixture.repository.capture("Buy a gasket", projectID: nil)
        await model.reload()

        model.destination = .inbox
        #expect(model.unsentRows.map(\.title) == ["Buy a gasket"])
        #expect(model.unsentRows.map(\.delivery) == [.pending])
        #expect(model.taskGroups.flatMap(\.tasks).map(\.id) == ["a"])
        model.destination = .project("app")
        #expect(model.unsentRows.isEmpty)

        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, createdTasks: [("Buy a gasket", "inb")]))
        await model.synchronize()
        model.destination = .inbox
        #expect(model.unsentRows.isEmpty)
        #expect(model.taskGroups.flatMap(\.tasks).map(\.id) == ["a", "created-0"])
    }

    @Test func offlineTaskIsListedInItsProjectWithItsDueDate() async throws {
        let (fixture, model) = try await syncedModel()
        defer { fixture.cleanup() }
        try await fixture.repository.createLinkedTask(title: "Ship the build", projectID: "app", due: .date("2026-01-05"))
        try await fixture.repository.capture("Write release notes", projectID: "app")
        await model.reload()

        model.destination = .project("app")
        #expect(model.unsentRows.map(\.title) == ["Ship the build", "Write release notes"])
        #expect(model.unsentRows.map(\.due) == [.date("2026-01-05"), nil])
        for (filter, visible) in [(ProjectList.Filter.open, 2), (.closed, 0), (.blocked, 0)] {
            model.filter = filter
            #expect(model.unsentRows.count == visible)
        }
        model.destination = .inbox
        #expect(model.unsentRows.isEmpty)
    }

    @Test func offlineTaskIsVisibleInAnOtherwiseEmptyList() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.capture("Before the first sync", projectID: nil)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw") { WorkspaceFixture.now }
        await model.reload()
        model.destination = .inbox
        #expect(model.contents?.hasSnapshot == false)
        #expect(model.unsentRows.map(\.title) == ["Before the first sync"])
    }

    @Test(arguments: ["missing", "inb"])
    func offlineTaskWithoutAnOpenProjectFallsBackToTheInbox(projectID: String) async throws {
        let (fixture, model) = try await syncedModel()
        defer { fixture.cleanup() }
        try await fixture.repository.createLinkedTask(title: "Homeless", projectID: projectID, due: nil)
        await model.reload()
        model.destination = .inbox
        #expect(model.unsentRows.map(\.title) == ["Homeless"])
    }

    @Test(arguments: [true, false])
    func acknowledgedTaskSurvivesAFailedRefreshAndIsThenListedOnce(quickCapture: Bool) async throws {
        let (fixture, model) = try await syncedModel()
        defer { fixture.cleanup() }
        if quickCapture { try await fixture.repository.capture("Ship the build", projectID: "app") }
        else { try await fixture.repository.createLinkedTask(title: "Ship the build", projectID: "app", due: nil) }
        await fixture.transport.onNextOverview { throw SyncError.network }
        await model.synchronize()
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.acknowledged])
        model.destination = .project("app")
        #expect(model.unsentRows.map(\.title) == ["Ship the build"])
        #expect(model.unsentRows.map(\.delivery) == [.pending])
        #expect(model.pendings.isEmpty)

        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, createdTasks: [("Ship the build", "app")]))
        try await fixture.repository.engine.refreshForDeepLink()
        await model.reload()
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.acknowledged])
        #expect(model.unsentRows.isEmpty)
        #expect(model.taskGroups.flatMap(\.tasks).filter { $0.title == "Ship the build" }.map(\.id) == ["created-0"])
    }

    @Test func acknowledgedTaskFiledElsewhereByTheServerIsNotRepeatedInTheInbox() async throws {
        let (fixture, model) = try await syncedModel()
        defer { fixture.cleanup() }
        try await fixture.repository.capture("Ship the build #App", projectID: nil)
        await fixture.transport.onNextOverview { throw SyncError.network }
        await model.synchronize()
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, createdTasks: [("Ship the build", "app")]))
        try await fixture.repository.engine.refreshForDeepLink()
        await model.reload()
        model.destination = .inbox
        #expect(model.unsentRows.isEmpty)
        model.destination = .project("app")
        #expect(model.taskGroups.flatMap(\.tasks).contains { $0.id == "created-0" })
    }

    @Test func rejectedTaskStaysListedAsNotSentUntilDiscarded() async throws {
        let (fixture, model) = try await syncedModel()
        defer { fixture.cleanup() }
        try await fixture.repository.createLinkedTask(title: "Refused", projectID: "app", due: nil)
        await fixture.transport.setWriteError(.problem(.forbidden))
        await model.synchronize()
        model.destination = .project("app")
        #expect(model.unsentRows.map(\.title) == ["Refused"])
        #expect(model.unsentRows.map(\.delivery) == [.notSent])

        try await fixture.repository.discard(try #require(model.pendings.first))
        await model.reload()
        #expect(model.unsentRows.isEmpty)
    }

    @Test func quickAddNeedingReviewStaysListedAsNotSent() async throws {
        let (fixture, model) = try await syncedModel()
        defer { fixture.cleanup() }
        await fixture.transport.setBlockers(true)
        try await fixture.repository.capture("Water plants every blue moon", projectID: nil)
        await model.synchronize()
        model.destination = .inbox
        #expect(model.pendings.map(\.state) == [.needsReview])
        #expect(model.unsentRows.map(\.title) == ["Water plants every blue moon"])
        #expect(model.unsentRows.map(\.delivery) == [.notSent])
    }

    @Test func unsentTaskStaysListedNextToAnIdenticalServerTask() async throws {
        let (fixture, model) = try await syncedModel()
        defer { fixture.cleanup() }
        try await fixture.repository.createLinkedTask(title: "Water plants", projectID: "app", due: nil)
        await fixture.transport.setWriteError(.network)
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(version: 5, createdTasks: [("Water plants", "app")]))
        await model.synchronize()
        try await fixture.repository.engine.refreshForDeepLink()
        await model.reload()
        model.destination = .project("app")
        #expect(model.taskGroups.flatMap(\.tasks).contains { $0.id == "created-0" })
        #expect(model.unsentRows.map(\.title) == ["Water plants"])
        #expect(model.unsentRows.map(\.delivery) == [.pending])
    }

    @Test func revokedAccessHidesUnsentTasksButKeepsThemInUnsynced() async throws {
        let (fixture, model) = try await syncedModel()
        defer { fixture.cleanup() }
        try await fixture.repository.capture("Private plan", projectID: nil)
        await fixture.transport.setVerification(.accessLost)
        await model.synchronize()
        model.destination = .inbox
        #expect(model.contents?.accessRevoked == true)
        #expect(model.unsentRows.isEmpty)
        #expect(model.pendings.count == 1)
    }

    @Test func boardListsUnsentTasksInTheColumnNewTasksStartIn() async throws {
        let (fixture, model) = try await syncedModel()
        defer { fixture.cleanup() }
        try await fixture.repository.createLinkedTask(title: "Ship the build", projectID: "app", due: nil)
        await model.reload()
        model.destination = .project("app")
        let statuses = model.statuses(for: "app")
        let columns = BoardColumn.make(statuses, groups: model.taskGroups)
        #expect(columns.map { $0.unsent.map(\.title) } == [["Ship the build"], [], []])
        #expect(columns.map(\.count) == [3, 1, 1])

        let withoutStatuses = BoardColumn.make([], groups: model.taskGroups)
        #expect(withoutStatuses.map(\.id) == ["other"])
        #expect(withoutStatuses.first?.unsent.map(\.title) == ["Ship the build"])
    }

    private func syncedModel() async throws -> (WorkspaceFixture, MacTasksModel) {
        let fixture = try WorkspaceFixture()
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw") { WorkspaceFixture.now }
        await model.reload()
        return (fixture, model)
    }
}

private extension MacTasksModel {
    var unsentRows: [WorkspaceUnsentTask] { taskGroups.flatMap(\.unsent) }
}
