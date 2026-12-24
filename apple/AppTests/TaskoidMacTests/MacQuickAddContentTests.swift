import Foundation
import Testing
@testable import Taskoid
@testable import TaskoidFeatures
@testable import TaskoidSync

@MainActor
struct MacQuickAddContentTests {
    @Test func savingRefreshesTheInboxAndOnlyDoneDismisses() async throws {
        let suite = "taskoid-mac-quick-add-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = try MacWorkspaceModel.uiTestFixture(environment: Self.emptyWorkspace, defaults: defaults)
        let tasks = try #require(workspace.tasks)
        let model = try #require(workspace.quickAdd)
        var dismissals = 0
        let view = MacQuickAddContent(workspace: workspace, shortcutError: { nil }, dismissPanel: { dismissals += 1 })
            .quickAddView(for: model)
        var unsentTitles: [String] { tasks.taskGroups.flatMap(\.unsent).map(\.title) }

        tasks.destination = .inbox
        await tasks.reload()
        model.setNetworkAvailable(false)
        model.text = "Buy a gasket"
        #expect(await model.submit())
        #expect(model.saved == .savedLocally)

        let close = try #require(view.close)
        close()
        try await Task.sleep(for: .milliseconds(100))
        #expect(dismissals == 1)
        #expect(unsentTitles.isEmpty)

        view.didSave()
        let deadline = ContinuousClock.now + .seconds(5)
        while unsentTitles.isEmpty, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(5)) }
        #expect(unsentTitles == ["Buy a gasket"])
        #expect(dismissals == 1)
    }

    private static let emptyWorkspace: [String: String] = {
        let snapshot = """
            {"seq":"1","snapshot":{
              "workspace":{"id":"test-workspace","name":"Test workspace","slug":"ui-tests","timezone":"UTC","weekStart":1,
                           "locale":"en","createdAt":"2026-01-01T10:00:00Z"},
              "projects":[],"statuses":[],"tasks":[],"sections":[],"labels":[],"epics":[],"comments":[],"taskRelations":[]}}
            """
        let overview = """
            {"projects":[],"epics":[],"needsDecision":[],"blocked":[],"activeWorkLogs":[],"unroutedWorkLogs":[]}
            """
        return ["TASKOID_TEST_SNAPSHOT": snapshot, "TASKOID_TEST_CONFLICT": snapshot, "TASKOID_TEST_OVERVIEW": overview]
    }()
}
