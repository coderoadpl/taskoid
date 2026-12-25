import Foundation
import SwiftUI
import Synchronization
import TaskoidStore
import Testing
import WidgetKit
@testable import TaskoidSync
@testable import TaskoidSystem

@MainActor
struct WidgetProjectionFlowTests {
    private static let inbox = "prj_00000000000000000000000000"
    private static let app = "prj_00000000000000000000000001"
    private static let sensitive = "prj_00000000000000000000000002"

    @Test func timelinesAndViewsUseOnlyVisibleRowsFromTheFixtureStore() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let snapshot = try await seed(fixture)
        try await fixture.repository.synchronize(poll: false)
        let source = WidgetTimelineSource(databaseURL: fixture.store.databaseURL, key: fixture.store.identity.key)
        let expected = [
            TaskoidWidgetKind.today: ["Triage inbox", "Today in Warsaw"],
            .needsDecision: ["Today in Warsaw"],
            .nextTask: ["Triage inbox"],
            .agents: ["Agent working"],
            .project: ["Triage inbox"] + Array(repeating: "Triage inbox", count: 7),
            .epics: (0..<5).map { "Active epic \($0)" },
        ]
        for kind in TaskoidWidgetKind.allCases {
            let provider = TaskoidWidgetProvider(kind: kind, source: source, now: { WorkspaceFixture.now })
            let timeline = provider.timeline()
            let entry = try #require(timeline.entries.first)
            #expect(timeline.entries.count == (kind == .today ? 2 : 1))
            #expect(entry.date == WorkspaceFixture.now)
            #expect(entry.rows.map(\.title) == expected[kind])
            #expect(entry.rows.count <= kind.table.rowLimit)
            #expect(!entry.rows.contains { $0.title.localizedCaseInsensitiveContains("sensitive") })
            for row in entry.rows {
                #expect(try DeepLinkParser.parse(row.url) == kind.rowDestination(id: row.id))
                #expect((entry.completion(for: row) != nil) == kind.supportsCompletion)
            }
            #expect(timeline.policy == .after(entry.date.addingTimeInterval(900)))
            for family in kind.families {
                let size = Self.size(for: family)
                let link = try #require(entry.url(for: family))
                #expect(try DeepLinkParser.parse(link).url == link)
                #expect(entry.visibleRows(for: family).count <= kind.table.rowLimit)
                let rendered = ImageRenderer(content: WidgetRowsView(entry: entry, family: family).frame(width: size.width, height: size.height))
                let image = try #require(rendered.cgImage)
                #expect(image.width == Int(size.width) && image.height == Int(size.height))
            }
        }
        #expect(snapshot.snapshot.projects.contains { $0.sensitivity == .sensitive })
        try await fixture.store.write { try $0.setMeta(.accessRevoked, "true") }
        #expect(source.read() == nil)
        for kind in TaskoidWidgetKind.allCases {
            #expect(TaskoidWidgetProvider(kind: kind, source: source).timeline().entries.first?.rows.isEmpty == true)
        }
    }

    @Test func refusedCompletionReplacesTheTitleInTheRenderedRow() throws {
        let key = StoreIdentity(origin: "https://example.test", principalId: "owner", workspaceId: "workspace").key
        let url = try #require(URL(string: "taskoid://today"))
        let rows = (0..<8).map { TaskoidWidgetEntry.Row(id: "task-\($0)", title: "Weekly report \($0)", subtitle: "2026-01-02", url: url) }
        let refusal = WidgetCompletionRefusal(task: .init(key: key, resource: "task-0"), at: WorkspaceFixture.now)
        for family in TaskoidWidgetKind.today.families {
            let size = Self.size(for: family)
            let images = try [nil, refusal].map { refusal in
                let entry = TaskoidWidgetEntry(date: WorkspaceFixture.now, kind: .today, rows: rows, storeKey: key, refusal: refusal)
                let renderer = ImageRenderer(content: WidgetRowsView(entry: entry, family: family).frame(width: size.width, height: size.height))
                return try #require(renderer.cgImage)
            }
            #expect(images[0].dataProvider?.data != images[1].dataProvider?.data)
        }
    }

    @Test func newerOverviewCannotExposeTaskOrAgentTextFromUnverifiedProjects() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let snapshot = try await seed(fixture)
        let stable = snapshot.snapshot.tasks[1]
        let moved = snapshot.snapshot.tasks[0]
        var overview = try WorkspaceFixture.overview("Fixture")
        overview.needsDecision = [
            .init(id: stable.id, ref: "SECRET-1", title: "Private renamed task", projectId: stable.projectId, reasons: [.agentReview]),
            .init(id: moved.id, ref: "SECRET-2", title: "Private moved task", projectId: Self.sensitive, reasons: [.agentReview]),
            .init(id: moved.id, ref: "SECRET-3", title: "Unverified move", projectId: Self.app, reasons: [.agentReview]),
        ]
        overview.activeWorkLogs = [(Self.app, stable.id), (Self.sensitive, moved.id), (Self.app, moved.id)].enumerated().map { index, link in
            .init(id: "wl_0000000000000000000000000\(index)", agentKind: "Private agent \(index)", projectId: link.0,
                  taskIds: [link.1], host: "Private host", lastActivityAt: WorkspaceFixture.now,
                  open: .case1(.init(kind: .url, url: "https://example.test/work")))
        }
        await fixture.transport.setOverview(overview)
        try await fixture.repository.synchronize(poll: false)

        let decisions = try await fixture.store.widgetSnapshot(.needsDecision).rows
        #expect(decisions.map(\.entityId) == [stable.id])
        #expect(decisions.map(\.title) == [stable.title])
        #expect(decisions.map(\.subtitle) == [stable.ref])
        let agents = try await fixture.store.widgetSnapshot(.agents).rows
        #expect(agents.map(\.entityId) == [overview.activeWorkLogs[0].id])
        #expect(agents.map(\.title) == ["Agent working"])
        #expect(agents.allSatisfy { $0.subtitle == nil })
    }

    @Test func projectConfigurationUsesOnlyItsOwnProjectAndDefaultsToInbox() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        _ = try await seed(fixture)
        try await fixture.repository.synchronize(poll: false)
        let provider = TaskoidWidgetProvider(kind: .project, source: .init(databaseURL: fixture.store.databaseURL,
                                                                         key: fixture.store.identity.key))
        let key = fixture.store.identity.key
        let app = ScopedEntityID(key: key, resource: Self.app).value
        let sensitive = ScopedEntityID(key: key, resource: Self.sensitive).value
        #expect(provider.snapshot().projectName == "Inbox")
        #expect(provider.snapshot(project: app).projectName == "App")
        #expect(provider.snapshot(project: app).rows.map(\.title) == ["Today in Warsaw", "Tomorrow", "Too far"])
        #expect(provider.snapshot(project: app).projectURL == DeepLink.project(Self.app).url)
        #expect(provider.snapshot(project: sensitive).rows.isEmpty)
        #expect(provider.snapshot(project: sensitive).projectName == nil)
    }

    private static func size(for family: WidgetFamily) -> CGSize {
        switch family {
        case .systemSmall: .init(width: 140, height: 140)
        case .systemMedium: .init(width: 290, height: 140)
        case .systemExtraLarge: .init(width: 610, height: 290)
        #if os(iOS)
        case .accessoryCircular: .init(width: 60, height: 60)
        case .accessoryInline: .init(width: 170, height: 25)
        case .accessoryRectangular: .init(width: 160, height: 64)
        #endif
        default: .init(width: 290, height: 290)
        }
    }

    @Test func todayRolloverIncludesNewlyDueTasksWithoutSync() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        _ = try await seed(fixture)
        try await fixture.repository.synchronize(poll: false)
        let beforeMidnight = try Date.ISO8601FormatStyle().parse("2026-01-02T22:59:00Z")
        let warsawMidnight = try Date.ISO8601FormatStyle().parse("2026-01-02T23:00:00Z")
        let provider = TaskoidWidgetProvider(kind: .today, source: .init(databaseURL: fixture.store.databaseURL), now: { beforeMidnight })
        let entries = provider.timeline().entries
        #expect(entries.map(\.date) == [beforeMidnight, warsawMidnight])
        #expect(entries.map { $0.rows.map(\.title) } == [
            ["Triage inbox", "Today in Warsaw"],
            ["Triage inbox", "Today in Warsaw", "Tomorrow"],
        ])
        #expect(await fixture.transport.overviews == 1)
    }

    @Test func reloadGateDefersItsFirstReadUntilNotification() async {
        let reads = Mutex(0)
        let reloads = Mutex(0)
        let gate = TaskoidWidgetReloadGate(source: .init {
            reads.withLock { $0 += 1 }
            return nil
        }, reload: { _ in reloads.withLock { $0 += 1 } })
        #expect(reads.withLock { $0 } == 0)
        await gate.reloadIfChanged()
        await gate.reloadIfChanged()
        #expect(reads.withLock { $0 } == 2)
        #expect(reloads.withLock { $0 } == 0)
    }

    @Test func reloadIsChainedAndHashesPresentationNotCursorOrNonWidgetPayload() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        var snapshot = try await seed(fixture)
        let reloads = Mutex<[TaskoidWidgetKind]>([])
        let existingCalls = Mutex(0)
        let source = WidgetTimelineSource(databaseURL: fixture.store.databaseURL)
        let gate = TaskoidWidgetReloadGate(source: source, reload: { kind in reloads.withLock { $0.append(kind) } })
        let effects = SyncEffects(widgetsChanged: { existingCalls.withLock { $0 += 1 } })
            .followed(by: SyncEffects(widgetsChanged: { await gate.reloadIfChanged() }))
        let engine = try SyncEngine(store: fixture.store, transport: fixture.transport, clock: .init { WorkspaceFixture.now }, effects: effects)
        #expect(try await engine.refreshInBackground())
        #expect(reloads.withLock { $0 } == TaskoidWidgetKind.allCases && existingCalls.withLock { $0 } == 1)
        reloads.withLock { $0.removeAll() }

        snapshot.seq = "5"
        snapshot.snapshot.tasks[5].title = "Renamed sensitive task"
        await fixture.transport.setSnapshot(snapshot)
        #expect(try await engine.refreshInBackground())
        #expect(reloads.withLock { $0 }.isEmpty && existingCalls.withLock { $0 } == 1)

        let before = try await fixture.store.widgetSnapshot(.today).rows
        try await fixture.store.write { transaction in
            _ = try transaction.rewriteWidgets(.today, rows: before.map { row in
                .init(entityId: row.entityId, title: row.title, subtitle: row.subtitle, deepLink: row.deepLink, json: Data([1]))
            })
        }
        await gate.reloadIfChanged()
        #expect(reloads.withLock { $0 }.isEmpty)

        snapshot.seq = "6"
        snapshot.snapshot.tasks[0].title = "A visible title changed"
        await fixture.transport.setSnapshot(snapshot)
        #expect(try await engine.refreshInBackground())
        await gate.reloadIfChanged()
        #expect(reloads.withLock { $0 } == [.today, .nextTask, .project] && existingCalls.withLock { $0 } == 2)
        reloads.withLock { $0.removeAll() }

        await fixture.transport.setVerification(.problem(.forbidden))
        await #expect(throws: SyncError.accessLost) { try await engine.refreshInBackground() }
        #expect(reloads.withLock { $0 } == TaskoidWidgetKind.allCases)
        reloads.withLock { $0.removeAll() }

        await fixture.transport.setVerification(.network)
        #expect(try await !engine.refreshInBackground())
        #expect(reloads.withLock { $0 }.isEmpty)
    }

    private func seed(_ fixture: WorkspaceFixture) async throws -> SyncSnapshot {
        var snapshot = try WorkspaceFixture.snapshot()
        snapshot.snapshot.comments = []
        let projectIDs = ["inb": Self.inbox, "app": Self.app, "private": Self.sensitive]
        for index in snapshot.snapshot.projects.indices {
            let id = snapshot.snapshot.projects[index].id
            snapshot.snapshot.projects[index].id = projectIDs[id] ?? id
        }
        for index in snapshot.snapshot.tasks.indices {
            snapshot.snapshot.tasks[index].id = "tsk_0000000000000000000000000\(index)"
            snapshot.snapshot.tasks[index].ref = "APP-\(index + 1)"
            let id = snapshot.snapshot.tasks[index].projectId
            snapshot.snapshot.tasks[index].projectId = projectIDs[id] ?? id
        }
        let template = try WireJSON.decode(SyncSnapshot.SnapshotPayload.EpicsPayloadPayload.self, from: Data("""
            {"id":"epic","name":"Epic","description":"","workspaceId":"workspace","ref":"E-1","state":"active",
             "rank":"a","color":"gray","createdByActorId":"actor","updatedByActorId":"actor","createdAt":"2026-01-01T00:00:00Z",
             "updatedAt":"2026-01-01T00:00:00Z","version":1,
             "progress":{"total":0,"notStarted":0,"started":0,"completed":0,"cancelled":0,"percent":null,"points":null}}
            """.utf8))
        let fallback = try #require(snapshot.snapshot.tasks.first)
        let sourceTasks = snapshot.snapshot.tasks
        for index in [6, 7, 0, 1, 2, 3, 4, 5] {
            var epic = template
            epic.id = "epc_0000000000000000000000000\(index)"
            epic.rank = "a\(index)"
            epic.ref = "E-\(index + 1)"
            epic.name = index == 6 ? "Sensitive epic" : "Active epic \(index)"
            if index == 7 { epic.state = .completed }
            snapshot.snapshot.epics.append(epic)
            var task = index == 6 ? sourceTasks[5] : fallback
            task.id = "tsk_0000000000000000000000001\(index)"
            task.epicId = epic.id
            task.due = nil
            snapshot.snapshot.tasks.append(task)
        }
        var overview = try WorkspaceFixture.overview("Fixture")
        overview.needsDecision = [sourceTasks[1], sourceTasks[5]].map {
            .init(id: $0.id, ref: $0.ref, title: $0.title, projectId: $0.projectId, reasons: [.agentReview])
        }
        overview.activeWorkLogs = [Self.app, Self.sensitive].enumerated().map { index, project in
            .init(id: "wl_0000000000000000000000000\(index)", agentKind: index == 0 ? "Fixture agent" : "Sensitive agent",
                  projectId: project, taskIds: [sourceTasks[index == 0 ? 1 : 5].id], host: "Fixture host", lastActivityAt: WorkspaceFixture.now,
                  open: .case1(.init(kind: .url, url: "https://example.test/work")))
        }
        await fixture.transport.setOverview(overview)
        await fixture.transport.setSnapshot(snapshot)
        return snapshot
    }
}
