import Foundation
import Testing
@testable import TaskoidFeatures
@testable import TaskoidSync

@Suite
struct TaskSearchTests {
    @Test func searchCoversReferenceTitleAndDescriptionInRankOrder() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        await fixture.transport.setSnapshot(try WorkspaceFixture.snapshot(
            title: "Żółw in the inbox", descriptions: ["b": "Mentions the żółw", "e": "Done deal"]))
        try await fixture.repository.synchronize(poll: false)
        let contents = try await fixture.repository.local()
        func ids(_ query: String, limit: Int = 50) async -> [String] {
            await TaskSearch.tasks(matching: query, in: contents, limit: limit).map(\.id)
        }
        #expect(await ids("zolw") == ["a", "b"])
        #expect(await ids("ŻÓŁW") == ["a", "b"])
        #expect(await ids("zolw", limit: 1) == ["a"])
        #expect(await ids("inbox  zolw") == ["a"])
        #expect(await ids("t-c") == ["c"])
        #expect(await ids("t-b mentions") == ["b"])
        #expect(await ids("done") == ["e", "d"])
        #expect(await ids("nothing like this").isEmpty)
        #expect(await ids(" \n ").isEmpty)
    }

    @Test @MainActor func searchFollowsOfflineEditsAndOpensTheTask() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw", now: { WorkspaceFixture.now })
        #expect(!model.canSearch)
        #expect(!model.dispatch(.search))
        try await fixture.repository.synchronize(poll: false)
        await model.reload()
        let task = try #require(model.task("a"))
        #expect(await model.saveTaskEdit(task, change: .init(description: "Unsent supplier details"), sync: false))
        #expect(await model.searchTasks("supplier").map(\.id) == ["a"])

        #expect(model.dispatch(.search))
        #expect(model.sheet?.id == "search")
        #expect(!model.dispatch(.task("missing")))
        #expect(model.sheet?.id == "search")
        #expect(model.dispatch(.task("a")))
        #expect(model.sheet?.id == "task-a-detail")

        model.sheet = .palette
        model.runPaletteAction(WorkspacePaletteItem(task).action)
        #expect(model.sheet?.id == "task-a-detail")
    }

    @Test @MainActor func losingAccessClosesSearch() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        let model = MacTasksModel(repository: fixture.repository, timezone: "Europe/Warsaw", now: { WorkspaceFixture.now })
        await model.reload()
        #expect(model.dispatch(.search))
        await fixture.transport.setVerification(.accessLost)
        await model.synchronize()
        #expect(model.contents?.accessRevoked == true)
        #expect(!model.canSearch)
        #expect(model.sheet == nil)
        #expect(await model.searchTasks("inbox").isEmpty)
    }

    @Test func dateLabelsAreLocalizedWithoutShiftingTheDay() throws {
        let day = try #require(TimelineDay(iso: "2026-01-03"))
        #expect(day.heading(locale: Locale(identifier: "en_US")) == "Saturday, January 3")
        #expect(day.abbreviated(locale: Locale(identifier: "en_US")) == "Jan 3, 2026")
        #expect(day.heading(locale: Locale(identifier: "pl_PL")) == "sobota, 3 stycznia")
        #expect(WorkspaceDue.date("not-a-date").display == "not-a-date")
    }
}
