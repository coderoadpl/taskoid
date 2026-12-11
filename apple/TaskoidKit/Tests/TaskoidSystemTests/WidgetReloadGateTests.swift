import Foundation
import Synchronization
import Testing
@testable import TaskoidSystem

struct WidgetReloadGateTests {
    @Test func reloadsOnlyChangedKinds() async throws {
        let url = try #require(DeepLink.task("APP-1").url)
        let today = TaskoidWidgetEntry.Row(id: "APP-1", title: "Due today", subtitle: "2026-12-11", url: url)
        let updated = TaskoidWidgetEntry.Row(id: "APP-1", title: "Due today", subtitle: "2026-12-10", url: url)
        let content = Mutex<WidgetTimelineSource.Content?>(.init(timezone: "UTC", rows: [.today: [today], .nextTask: [today]],
                                                               key: nil, projectName: nil, projectURL: nil, projectRevision: nil))
        let reloads = Mutex<[TaskoidWidgetKind]>([])
        let reads = Mutex(0)
        let gate = TaskoidWidgetReloadGate(source: .init {
            reads.withLock { $0 += 1 }
            return content.withLock { $0 }
        }, reload: { kind in reloads.withLock { $0.append(kind) } })
        #expect(reads.withLock { $0 } == 0)
        await gate.reloadIfChanged()
        #expect(reloads.withLock { $0 } == [.today, .nextTask])
        reloads.withLock { $0.removeAll() }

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

    @Test func forceReloadAllDoesNotDependOnReadingSQLite() async {
        let reloaded = Mutex<[TaskoidWidgetKind]>([])
        let gate = TaskoidWidgetReloadGate(source: .init {
            Issue.record("Privacy invalidation attempted to read SQLite")
            return nil
        }, reload: { kind in reloaded.withLock { $0.append(kind) } })
        await gate.forceReloadAll()
        #expect(reloaded.withLock { $0 } == TaskoidWidgetKind.allCases)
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
        }, reload: { kind in reloads.withLock { $0.append(kind) } })
        await gate.reloadIfChanged()
        reloads.withLock { $0.removeAll() }
        revision.withLock { $0 = "non-default project changed" }
        await gate.reloadIfChanged()
        #expect(reloads.withLock { $0 } == [.project])
    }
}
