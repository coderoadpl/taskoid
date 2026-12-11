#if os(macOS)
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
    @Test func timelinesAndViewsUseOnlyVisibleRowsFromTheFixtureStore() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let snapshot = try await seed(fixture)
        try await fixture.repository.synchronize(poll: false)
        let source = WidgetTimelineSource(databaseURL: fixture.store.databaseURL)
        let expected = [
            TaskoidWidgetKind.today: ["Triage inbox", "Today in Warsaw"],
            .needsDecision: ["Today in Warsaw"],
            .epics: (0..<5).map { "Active epic \($0)" },
        ]
        for kind in TaskoidWidgetKind.allCases {
            let provider = TaskoidWidgetProvider(kind: kind, source: source, now: { WorkspaceFixture.now })
            let timeline = provider.timeline()
            let entry = try #require(timeline.entries.first)
            #expect(timeline.entries.count == (kind == .today ? 2 : 1))
            #expect(entry.date == WorkspaceFixture.now)
            #expect(entry.rows.map(\.title) == expected[kind])
            let projected = try await fixture.store.widgetSnapshot(kind.table).rows.map(\.title)
            #expect(projected == (kind == .today ? ["Triage inbox", "Today in Warsaw", "Tomorrow", "Too far"] : expected[kind]))
            #expect(!entry.rows.contains { $0.title.localizedCaseInsensitiveContains("sensitive") })
            for row in entry.rows {
                #expect(try DeepLinkParser.parse(row.url) == (kind == .epics ? .epic(row.id) : .task(row.id)))
            }
            #expect(timeline.policy == .after(entry.date.addingTimeInterval(900)))
            for (family, size, maximum) in [(WidgetFamily.systemSmall, CGSize(width: 140, height: 140), 2),
                                            (.systemMedium, CGSize(width: 290, height: 140), 3),
                                            (.systemLarge, CGSize(width: 290, height: 290), 5)] {
                #expect(entry.visibleRows(for: family).count == min(maximum, entry.rows.count))
                let expectedLink = family == .systemSmall ? try DeepLinkParser.parse(#require(entry.rows.first?.url)) : kind.destination
                #expect(try DeepLinkParser.parse(#require(entry.url(for: family))) == expectedLink)
                let rendered = ImageRenderer(content: WidgetRowsView(entry: entry, family: family).frame(width: size.width, height: size.height))
                let image = try #require(rendered.cgImage)
                #expect(image.width == Int(size.width) && image.height == Int(size.height))
            }
        }
        #expect(snapshot.snapshot.projects.contains { $0.sensitivity == .sensitive })
        try await fixture.store.write { try $0.setMeta(.accessRevoked, "true") }
        #expect(source.read() == nil)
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
        }, reload: { reloads.withLock { $0 += 1 } })
        #expect(reads.withLock { $0 } == 0)
        await gate.reloadIfChanged()
        await gate.reloadIfChanged()
        #expect(reads.withLock { $0 } == 2)
        #expect(reloads.withLock { $0 } == 1)
    }

    @Test func reloadIsChainedAndHashesPresentationNotCursorOrNonWidgetPayload() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        var snapshot = try await seed(fixture)
        let reloads = Mutex(0)
        let existingCalls = Mutex(0)
        let source = WidgetTimelineSource(databaseURL: fixture.store.databaseURL)
        let gate = TaskoidWidgetReloadGate(source: source, reload: { reloads.withLock { $0 += 1 } })
        let effects = SyncEffects(widgetsChanged: { existingCalls.withLock { $0 += 1 } })
            .followed(by: SyncEffects(widgetsChanged: { await gate.reloadIfChanged() }))
        let engine = try SyncEngine(store: fixture.store, transport: fixture.transport, clock: .init { WorkspaceFixture.now }, effects: effects)
        try await engine.sync()
        #expect(reloads.withLock { $0 } == 1 && existingCalls.withLock { $0 } == 1)

        snapshot.seq = "5"
        snapshot.snapshot.tasks[5].title = "Renamed sensitive task"
        await fixture.transport.setSnapshot(snapshot)
        try await engine.sync()
        #expect(reloads.withLock { $0 } == 1 && existingCalls.withLock { $0 } == 1)

        let before = try await fixture.store.widgetSnapshot(.today).rows
        try await fixture.store.write { transaction in
            _ = try transaction.rewriteWidgets(.today, rows: before.map { row in
                .init(entityId: row.entityId, title: row.title, subtitle: row.subtitle, deepLink: row.deepLink, json: Data([1]))
            })
        }
        await gate.reloadIfChanged()
        #expect(reloads.withLock { $0 } == 1)

        snapshot.seq = "6"
        snapshot.snapshot.tasks[0].title = "A visible title changed"
        await fixture.transport.setSnapshot(snapshot)
        try await engine.sync()
        #expect(reloads.withLock { $0 } == 2 && existingCalls.withLock { $0 } == 2)
        await gate.reloadIfChanged()
        #expect(reloads.withLock { $0 } == 2)
    }

    private func seed(_ fixture: WorkspaceFixture) async throws -> SyncSnapshot {
        var snapshot = try WorkspaceFixture.snapshot()
        snapshot.snapshot.comments = []
        for index in snapshot.snapshot.tasks.indices {
            snapshot.snapshot.tasks[index].id = "tsk_0000000000000000000000000\(index)"
            snapshot.snapshot.tasks[index].ref = "APP-\(index + 1)"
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
        await fixture.transport.setOverview(overview)
        await fixture.transport.setSnapshot(snapshot)
        return snapshot
    }
}
#endif
