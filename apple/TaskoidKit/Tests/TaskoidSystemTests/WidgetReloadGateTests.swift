import Foundation
import Synchronization
import Testing
@testable import TaskoidSystem

struct WidgetReloadGateTests {
    @Test func reloadsOnlyChangedKindsAndClearsPreviouslyPopulatedKindsAfterColdStart() async throws {
        let url = try #require(DeepLink.task("APP-1").url)
        let today = TaskoidWidgetEntry.Row(id: "APP-1", title: "Due today", subtitle: "2026-12-11", url: url)
        let updated = TaskoidWidgetEntry.Row(id: "APP-1", title: "Due today", subtitle: "2026-12-10", url: url)
        let content = Mutex<WidgetTimelineSource.Content?>(.init(timezone: "UTC", rows: [.today: [today], .nextTask: [today]],
                                                               key: nil, projectName: nil, projectURL: nil, projectRevision: nil))
        let reloads = Mutex<[TaskoidWidgetKind]>([])
        let gate = TaskoidWidgetReloadGate(source: .init { content.withLock { $0 } }, captureBaseline: true,
                                          reload: { kind in reloads.withLock { $0.append(kind) } })
        await gate.reloadIfChanged()
        #expect(reloads.withLock { $0 }.isEmpty)

        content.withLock { $0 = .init(timezone: "UTC", rows: [.today: [updated], .nextTask: [today]],
                                      key: nil, projectName: nil, projectURL: nil, projectRevision: nil) }
        await gate.reloadIfChanged()
        await gate.reloadIfChanged()
        #expect(reloads.withLock { $0 } == [.today])

        content.withLock { $0 = nil }
        await gate.reloadIfChanged()
        await gate.reloadIfChanged()
        #expect(reloads.withLock { $0 } == [.today, .today, .nextTask])
    }

    @Test func configuredProjectRevisionOnlyInvalidatesProjectWidgets() async throws {
        let taskURL = try #require(DeepLink.task("APP-1").url)
        let projectURL = try #require(DeepLink.project("APP").url)
        let row = TaskoidWidgetEntry.Row(id: "APP-1", title: "Task", subtitle: nil, url: taskURL)
        let revision = Mutex("initial")
        let reloads = Mutex<[TaskoidWidgetKind]>([])
        let gate = TaskoidWidgetReloadGate(source: .init {
            .init(timezone: "UTC", rows: [.nextTask: [row]], key: nil, projectName: "Inbox", projectURL: projectURL,
                  projectRevision: revision.withLock { $0 })
        }, captureBaseline: true, reload: { kind in reloads.withLock { $0.append(kind) } })
        revision.withLock { $0 = "non-default project changed" }
        await gate.reloadIfChanged()
        #expect(reloads.withLock { $0 } == [.project])
    }
}
