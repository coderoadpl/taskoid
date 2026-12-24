import Foundation
import TaskoidSync

public enum PortfolioZoom: String, CaseIterable, Identifiable, Sendable {
    case week, month, quarter

    public var id: Self { self }
    public var title: String {
        switch self {
        case .week: String(localized: "Week")
        case .month: String(localized: "Month")
        case .quarter: String(localized: "Quarter")
        }
    }

    var cacheSlot: PortfolioCacheSlot {
        switch self {
        case .week: .week
        case .month: .month
        case .quarter: .quarter
        }
    }
}

struct TimelineDay: Equatable, Comparable, Sendable {
    static let calendar = Calendar(identifier: .iso8601).withTimeZone(.gmt)
    static let iso = Date.ISO8601FormatStyle(timeZone: .gmt).year().month().day().dateSeparator(.dash)
    let date: Date

    init(_ date: Date) { self.date = Self.calendar.startOfDay(for: date) }

    init?(iso: String) {
        guard let date = try? Self.iso.parse(iso), Self.iso.format(date) == iso else { return nil }
        self.init(date)
    }

    init(local instant: Date, zone: TimeZone) {
        let local = Self.calendar.withTimeZone(zone).dateComponents([.year, .month, .day], from: instant)
        self.init(Self.calendar.date(from: local) ?? instant)
    }

    static func < (lhs: Self, rhs: Self) -> Bool { lhs.date < rhs.date }

    var iso: String { Self.iso.format(date) }

    func heading(locale: Locale = .autoupdatingCurrent) -> String {
        date.formatted(Date.FormatStyle(locale: locale, timeZone: .gmt).weekday(.wide).month(.wide).day())
    }

    func abbreviated(locale: Locale = .autoupdatingCurrent) -> String {
        date.formatted(Date.FormatStyle(date: .abbreviated, time: .omitted, locale: locale, timeZone: .gmt))
    }

    func adding(_ component: Calendar.Component = .day, _ count: Int) -> Self {
        Self(Self.calendar.date(byAdding: component, value: count, to: date) ?? date)
    }

    func distance(to other: Self) -> Int {
        Self.calendar.dateComponents([.day], from: date, to: other.date).day ?? 0
    }
}

private extension Calendar {
    func withTimeZone(_ zone: TimeZone) -> Self {
        var copy = self
        copy.timeZone = zone
        return copy
    }
}

struct PortfolioWindow: Equatable, Sendable {
    let zoom: PortfolioZoom
    let start: TimelineDay
    let end: TimelineDay

    init(zoom: PortfolioZoom, anchor: TimelineDay, weekStart: Int) {
        self.zoom = zoom
        let calendar = TimelineDay.calendar
        switch zoom {
        case .week:
            let day = (calendar.component(.weekday, from: anchor.date) + 5) % 7 + 1
            let startDay = (1...7).contains(weekStart) ? weekStart : 1
            start = anchor.adding(.day, -((day - startDay + 7) % 7))
        case .month:
            start = anchor.adding(.day, 1 - calendar.component(.day, from: anchor.date))
        case .quarter:
            let firstOfMonth = anchor.adding(.day, 1 - calendar.component(.day, from: anchor.date))
            start = firstOfMonth.adding(.month, -((calendar.component(.month, from: anchor.date) - 1) % 3))
        }
        end = Self.offset(start, zoom: zoom, by: 1)
    }

    var visible: PortfolioDays { .init(from: start.iso, through: end.adding(.day, -1).iso) }

    var expanded: PortfolioDays {
        .init(from: Self.offset(start, zoom: zoom, by: -1).iso,
              through: Self.offset(end, zoom: zoom, by: 1).adding(.day, -1).iso)
    }

    func neighboringAnchor(_ movement: Int) -> TimelineDay { Self.offset(start, zoom: zoom, by: movement) }

    private static func offset(_ day: TimelineDay, zoom: PortfolioZoom, by screens: Int) -> TimelineDay {
        switch zoom {
        case .week: day.adding(.day, screens * 7)
        case .month: day.adding(.month, screens)
        case .quarter: day.adding(.month, screens * 3)
        }
    }
}

struct EpicBarHit: Equatable, Sendable {
    let epicID: String
    let rect: CGRect
}

struct PortfolioLayout: Sendable {
    static let rowHeight: CGFloat = 34

    struct GridMark: Sendable {
        let x: CGFloat
        let day: TimelineDay
    }

    struct Bar: Sendable {
        let source: PortfolioData.Bar
        let sourceIndex: Int
        let dates: ClosedRange<Date>
        let rect: CGRect?
        let progress: CGFloat
        let dashedEnd: Bool
        let continuesLeft: Bool
        let continuesRight: Bool
        let ticks: [CGFloat]
    }

    enum Row: Sendable {
        case group(PortfolioData.Group)
        case bar(Bar)
    }

    let window: PortfolioWindow
    let width: CGFloat
    let rows: [Row]
    let grid: [GridMark]
    let todayX: CGFloat?
    private let hits: [Int: EpicBarHit]

    init(window: PortfolioWindow, width: CGFloat, today: TimelineDay, data: PortfolioData?) {
        self.window = window
        self.width = width
        let days = max(window.start.distance(to: window.end), 1)
        let scale = max(width, 0) / CGFloat(days)
        func x(_ day: TimelineDay) -> CGFloat { CGFloat(window.start.distance(to: day)) * scale }
        let chartDays = 0..<days
        grid = chartDays.compactMap { offset in
            let day = window.start.adding(.day, offset)
            let isMajor = switch window.zoom {
            case .week: true
            case .month: offset.isMultiple(of: 7)
            case .quarter: TimelineDay.calendar.component(.day, from: day.date) == 1
            }
            return isMajor ? GridMark(x: x(day), day: day) : nil
        }
        todayX = (window.start..<window.end).contains(today) ? x(today) + scale / 2 : nil

        var rows: [Row] = []
        var hits: [Int: EpicBarHit] = [:]
        let zone = data.flatMap { TimeZone(identifier: $0.timezone) } ?? .gmt
        let localCalendar = TimelineDay.calendar.withTimeZone(zone)
        for group in data?.groups ?? [] {
            var bars: [Bar] = []
            for (sourceIndex, source) in group.bars.enumerated() {
                guard let start = TimelineDay(iso: source.start), let inclusiveEnd = TimelineDay(iso: source.end),
                      start <= inclusiveEnd else { continue }
                let end = inclusiveEnd.adding(.day, 1)
                let ticks = source.ticks.compactMap { instant -> CGFloat? in
                    let day = TimelineDay(local: instant, zone: zone)
                    guard (window.start..<window.end).contains(day), let interval = localCalendar.dateInterval(of: .day, for: instant)
                    else { return nil }
                    return x(day) + scale * instant.timeIntervalSince(interval.start) / interval.duration
                }
                let left = max(0, x(start))
                let right = min(width, x(end))
                guard right > left || !ticks.isEmpty else { continue }
                let rect = right > left ? CGRect(x: left, y: y(for: rows.count + 1 + bars.count) + 8, width: right - left, height: 18) : nil
                let percent = CGFloat(min(1, max(0, (source.percent ?? 0) / 100)))
                let progressEnd = x(start) + (x(end) - x(start)) * percent
                let progress = rect == nil ? 0 : max(0, min(right, progressEnd) - left)
                bars.append(.init(source: source, sourceIndex: sourceIndex, dates: start.date...inclusiveEnd.date, rect: rect, progress: progress,
                                  dashedEnd: !["targetOn", "completedAt", "cancelledAt"].contains(source.endSource),
                                  continuesLeft: start < window.start, continuesRight: end > window.end, ticks: ticks))
            }
            guard !bars.isEmpty else { continue }
            rows.append(.group(group))
            for bar in bars {
                if let id = bar.source.epicID, let rect = bar.rect {
                    hits[rows.count] = .init(epicID: id, rect: rect.insetBy(dx: 0, dy: -4))
                }
                rows.append(.bar(bar))
            }
        }
        self.rows = rows
        self.hits = hits
    }

    func hitTest(point: CGPoint) -> EpicBarHit? {
        guard point.x.isFinite, point.y.isFinite, point.x >= 0, point.x <= width, point.y >= 0,
              point.y < Self.rowHeight * CGFloat(rows.count),
              let hit = hits[Int(point.y / Self.rowHeight)], hit.rect.contains(point) else { return nil }
        return hit
    }
}

private func y(for row: Int) -> CGFloat { CGFloat(row) * PortfolioLayout.rowHeight }
