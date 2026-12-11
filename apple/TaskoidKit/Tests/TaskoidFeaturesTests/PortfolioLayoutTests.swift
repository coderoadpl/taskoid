import Foundation
import TaskoidSync
import Testing
@testable import TaskoidFeatures

struct PortfolioLayoutTests {
    @Test(arguments: [PortfolioZoom.week, .month, .quarter])
    func zoomIsCalendarAlignedAndPrefetchesNeighboringScreens(_ zoom: PortfolioZoom) throws {
        let today = try day("2026-12-10")
        let window = PortfolioWindow(zoom: zoom, anchor: today, weekStart: 1)
        let layout = PortfolioLayout(window: window, width: 900, today: today, data: nil)
        switch zoom {
        case .week:
            #expect(window.visible == .init(from: "2026-12-07", through: "2026-12-13"))
            #expect(window.expanded == .init(from: "2026-11-30", through: "2026-12-20"))
            #expect(layout.grid.count == 7)
        case .month:
            #expect(window.visible == .init(from: "2026-12-01", through: "2026-12-31"))
            #expect(window.expanded == .init(from: "2026-11-01", through: "2027-01-31"))
            #expect(layout.grid.map(\.day.iso) == ["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22", "2026-12-29"])
        case .quarter:
            #expect(window.visible == .init(from: "2026-10-01", through: "2026-12-31"))
            #expect(window.expanded == .init(from: "2026-07-01", through: "2027-03-31"))
            #expect(layout.grid.map(\.day.iso) == ["2026-10-01", "2026-11-01", "2026-12-01"])
        }
        let expected = 900 * (CGFloat(window.start.distance(to: today)) + 0.5) / CGFloat(window.start.distance(to: window.end))
        #expect(abs(try #require(layout.todayX) - expected) < 0.0001)
        #expect(PortfolioLayout(window: window, width: 900, today: window.end, data: nil).todayX == nil)
    }

    @Test func compactRowsKeepFullNamesIndependentOfScheduleGeometry() throws {
        let today = try day("2026-12-10")
        let window = PortfolioWindow(zoom: .week, anchor: today, weekStart: 1)
        let project = String(repeating: "International release programme ", count: 8)
        let epic = String(repeating: "Weryfikacja nowej funkcji na iPhonie 👩🏽‍💻 ", count: 10)
        let payload = PortfolioData(timezone: "UTC", groups: [.init(id: "p", key: "P", name: project, bars: [
            .init(epicID: "epic", ref: "E-1", name: epic, start: "2026-12-08", end: "2026-12-11",
                  endSource: "projected", percent: 50, blocked: true, ticks: []),
            bar(nil, start: "2026-12-08", end: "2026-12-11"),
        ])])
        let layout = PortfolioLayout(window: window, width: 1, today: today, data: payload)
        let section = try #require(CompactPortfolioSection.sections(in: layout).first)
        let row = try #require(section.bars.first)
        let rect = try #require(row.rect)
        #expect(section.project.name == project && row.source.name == epic)
        #expect(row.source.blocked && row.dashedEnd)
        #expect(rect.minX >= 0 && rect.maxX <= 1)
        #expect(abs(row.progress - rect.width / 2) < 0.0001)
        #expect(section.bars.last?.source.epicID == nil)
    }

    @Test func weekRespectsWorkspaceWeekStart() throws {
        let date = try day("2026-12-07")
        let window = PortfolioWindow(zoom: .week, anchor: date, weekStart: 7)
        #expect(window.start.iso == "2026-12-06")
        #expect(window.end.iso == "2026-12-13")
    }

    @Test(arguments: ["targetOn", "completedAt", "cancelledAt", "projected", "clampedToStart", "future-ending"])
    func derivedAndUnknownEndsAreDashed(_ source: String) throws {
        let today = try day("2026-12-10")
        let window = PortfolioWindow(zoom: .week, anchor: today, weekStart: 1)
        let layout = PortfolioLayout(window: window, width: 700, today: today, data: data([bar("epic", endSource: source)]))
        #expect(try chartBar(layout, row: 1).dashedEnd == !["targetOn", "completedAt", "cancelledAt"].contains(source))
    }

    @Test func findsPreciseHitsForOneDayAndClippedSpansButNotHeadersOrInvalidRows() throws {
        let today = try day("2026-12-10")
        let window = PortfolioWindow(zoom: .week, anchor: today, weekStart: 1)
        let layout = PortfolioLayout(window: window, width: 700, today: today, data: data([
            bar("outside", start: "2026-11-10", end: "2026-11-11"),
            bar("inverted", start: "2026-12-10", end: "2026-12-07"),
            bar("invalid", start: "2026-02-31"),
            bar("oneDay", start: "2026-12-10", end: "2026-12-10"),
            bar("clipped", start: "2026-11-24", end: "2026-12-13"),
            bar(nil, start: "2026-12-07", end: "2026-12-13"),
        ]))
        #expect(layout.rows.count == 4)
        #expect(try chartBar(layout, row: 1).rect == CGRect(x: 300, y: 42, width: 100, height: 18))
        let clipped = try chartBar(layout, row: 2)
        #expect(clipped.continuesLeft && !clipped.continuesRight)
        #expect(clipped.progress == 0)
        #expect(layout.hitTest(point: .init(x: 300, y: 51))?.epicID == "oneDay")
        #expect(layout.hitTest(point: .init(x: 399.9, y: 51))?.epicID == "oneDay")
        #expect(layout.hitTest(point: .init(x: 400, y: 51)) == nil)
        #expect(layout.hitTest(point: .init(x: 699, y: 84))?.epicID == "clipped")
        for point in [CGPoint(x: 350, y: 16), .init(x: 350, y: 103), .init(x: 350, y: 117), .init(x: -1, y: 84), .init(x: 100, y: CGFloat.nan)] {
            #expect(layout.hitTest(point: point) == nil)
        }
        let empty = PortfolioLayout(window: window, width: 700, today: today, data: nil)
        #expect(empty.rows.isEmpty && empty.hitTest(point: .zero) == nil)
    }

    @Test func workLogTicksUseWorkspaceLocalDaysAcrossDST() throws {
        let today = try day("2026-03-29")
        let tick = try Date.ISO8601FormatStyle().parse("2026-03-29T10:30:00Z")
        let window = PortfolioWindow(zoom: .week, anchor: today, weekStart: 1)
        let layout = PortfolioLayout(window: window, width: 700, today: today, data: data([
            bar("epic", start: "2026-03-29", end: "2026-03-29", ticks: [tick]),
        ], timezone: "Europe/Warsaw"))
        #expect(try chartBar(layout, row: 1).ticks == [650])
    }

    @Test func positionsAndHitTestsSixHundredEpicsWithinOneSecond() throws {
        let today = try day("2026-12-10")
        let window = PortfolioWindow(zoom: .quarter, anchor: today, weekStart: 1)
        let tick = try Date.ISO8601FormatStyle().parse("2026-12-10T18:00:00Z")
        let sample = PortfolioData(timezone: "Europe/Warsaw", groups: (0..<30).map { project in
            .init(id: "project-\(project)", key: "P\(project)", name: "Project \(project)", bars: (0..<20).map { epic in
                bar("epic-\(project)-\(epic)", ticks: Array(repeating: tick, count: epic.isMultiple(of: 3) ? 4 : 3))
            })
        })
        let start = ContinuousClock.now
        let layout = PortfolioLayout(window: window, width: 920, today: today, data: sample)
        #expect(layout.rows.count == 630)
        for index in layout.rows.indices {
            if case let .bar(bar) = layout.rows[index], let rect = bar.rect {
                #expect(layout.hitTest(point: .init(x: rect.midX, y: rect.midY))?.epicID == bar.source.epicID)
            }
        }
        #expect(ContinuousClock.now - start < .seconds(1))
    }

    private func day(_ value: String) throws -> TimelineDay { try #require(TimelineDay(iso: value)) }

    private func data(_ bars: [PortfolioData.Bar], timezone: String = "UTC") -> PortfolioData {
        .init(timezone: timezone, groups: [.init(id: "p", key: "P", name: "Project", bars: bars)])
    }

    private func bar(_ id: String?, start: String = "2026-12-07", end: String = "2026-12-13",
                     endSource: String = "targetOn", ticks: [Date] = []) -> PortfolioData.Bar {
        .init(epicID: id, ref: "E-1", name: "Release", start: start, end: end, endSource: endSource, percent: 45, blocked: false, ticks: ticks)
    }

    private func chartBar(_ layout: PortfolioLayout, row: Int) throws -> PortfolioLayout.Bar {
        try #require(layout.rows.indices.contains(row))
        guard case let .bar(bar) = layout.rows[row] else { throw LayoutTestError.notABar }
        return bar
    }
}

private enum LayoutTestError: Error { case notABar }
