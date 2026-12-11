#if os(macOS)
import CryptoKit
import Foundation
import TaskoidStore
import WidgetKit

public enum TaskoidWidgetKind: String, CaseIterable, Sendable {
    case today, needsDecision, epics

    public var title: String {
        switch self {
        case .today: "Today"
        case .needsDecision: "Needs decision"
        case .epics: "Epiki w toku"
        }
    }

    var symbol: String {
        switch self {
        case .today: "calendar"
        case .needsDecision: "exclamationmark.bubble"
        case .epics: "chart.bar.xaxis"
        }
    }

    var emptyMessage: String {
        switch self {
        case .today: "No tasks due"
        case .needsDecision: "No decisions pending"
        case .epics: "Brak aktywnych epik"
        }
    }

    var table: WidgetKind {
        switch self {
        case .today: .today
        case .needsDecision: .needsDecision
        case .epics: .epics
        }
    }

    var destination: DeepLink { .view(self == .today ? .today : .portfolio) }
}

public struct TaskoidWidgetEntry: TimelineEntry, Sendable {
    struct Row: Identifiable, Codable, Equatable, Sendable {
        let id: String
        let title: String
        let subtitle: String?
        let url: URL
    }

    public let date: Date
    let kind: TaskoidWidgetKind
    let rows: [Row]

    func visibleRows(for family: WidgetFamily) -> ArraySlice<Row> {
        rows.prefix(family == .systemSmall ? 2 : family == .systemMedium ? 3 : 5)
    }

    func url(for family: WidgetFamily) -> URL? {
        family == .systemSmall ? rows.first?.url ?? kind.destination.url : kind.destination.url
    }
}

struct WidgetTimelineSource: Sendable {
    struct Content: Sendable {
        let timezone: String
        let rows: [TaskoidWidgetKind: [TaskoidWidgetEntry.Row]]
    }

    let read: @Sendable () -> Content?

    init(read: @escaping @Sendable () -> Content?) {
        self.read = read
    }

    init(appGroup: String?) {
        self.init {
            guard let appGroup, let location = StoreLocation.shared(appGroup: appGroup) else { return nil }
            let selection = ActiveStoreKey(suiteName: appGroup)
            guard let key = selection.current else { return nil }
            let content = Self.read(at: location.databaseURL(for: key))
            return selection.current == key ? content : nil
        }
    }

    init(databaseURL: URL) {
        self.init { Self.read(at: databaseURL) }
    }

    private static func read(at url: URL) -> Content? {
        let kinds = TaskoidWidgetKind.allCases
        do {
            guard let reader = try WidgetProjectionReader.open(at: url) else { return nil }
            defer { try? reader.close() }
            guard let projection = try reader.visibleRows(for: kinds.map(\.table)) else { return nil }
            let rows = Dictionary(uniqueKeysWithValues: kinds.map { kind in
                var seen = Set<String>()
                let links = (projection.rows[kind.table] ?? []).prefix(kind.table.rowLimit).compactMap { row -> TaskoidWidgetEntry.Row? in
                    let expected: DeepLink = kind == .epics ? .epic(row.entityId) : .task(row.entityId)
                    guard let link = row.deepLink, (try? DeepLinkParser.parse(link)) == expected, let url = expected.url,
                          seen.insert(row.entityId).inserted else { return nil }
                    return .init(id: row.entityId, title: row.title, subtitle: row.subtitle, url: url)
                }
                return (kind, links)
            })
            return Content(timezone: projection.timezone, rows: rows)
        } catch { return nil }
    }
}

public struct TaskoidWidgetProvider: TimelineProvider {
    private let kind: TaskoidWidgetKind
    private let source: WidgetTimelineSource
    private let now: @Sendable () -> Date

    public init(kind: TaskoidWidgetKind, appGroup: String?) {
        self.init(kind: kind, source: .init(appGroup: appGroup))
    }

    init(kind: TaskoidWidgetKind, source: WidgetTimelineSource, now: @escaping @Sendable () -> Date = { .now }) {
        self.kind = kind
        self.source = source
        self.now = now
    }

    public func placeholder(in context: Context) -> TaskoidWidgetEntry { placeholder() }

    public func getSnapshot(in context: Context, completion: @escaping (TaskoidWidgetEntry) -> Void) {
        completion(context.isPreview ? placeholder() : entry(at: now(), content: source.read()))
    }

    public func getTimeline(in context: Context, completion: @escaping (Timeline<TaskoidWidgetEntry>) -> Void) {
        completion(timeline())
    }

    func timeline() -> Timeline<TaskoidWidgetEntry> {
        let date = now()
        let content = source.read()
        var entries = [entry(at: date, content: content)]
        if kind == .today, let content, let midnight = WidgetDay(timezone: content.timezone).end(of: date) {
            entries.append(entry(at: midnight, content: content))
        }
        return Timeline(entries: entries, policy: .after(date.addingTimeInterval(15 * 60)))
    }

    private func placeholder() -> TaskoidWidgetEntry { .init(date: now(), kind: kind, rows: []) }

    private func entry(at date: Date, content: WidgetTimelineSource.Content?) -> TaskoidWidgetEntry {
        var rows = content?.rows[kind] ?? []
        if kind == .today, let content {
            let day = WidgetDay(timezone: content.timezone).key(for: date)
            rows = rows.filter { row in row.subtitle.map { $0 <= day } ?? false }
        }
        return .init(date: date, kind: kind, rows: rows)
    }
}

public actor TaskoidWidgetReloadGate {
    private let source: WidgetTimelineSource
    private let reload: @Sendable () -> Void
    private var lastContent: SHA256.Digest?

    public init(appGroup: String?) {
        self.init(source: .init(appGroup: appGroup), reload: { WidgetCenter.shared.reloadAllTimelines() })
    }

    init(source: WidgetTimelineSource, reload: @escaping @Sendable () -> Void) {
        self.source = source
        self.reload = reload
    }

    public func reloadIfChanged() {
        guard let hash = Self.contentHash(source.read()), hash != lastContent else { return }
        lastContent = hash
        reload()
    }

    private struct Presentation: Encodable {
        let timezone: String?
        let rows: [[TaskoidWidgetEntry.Row]]
    }

    private static func contentHash(_ content: WidgetTimelineSource.Content?) -> SHA256.Digest? {
        let rows = TaskoidWidgetKind.allCases.map { content?.rows[$0] ?? [] }
        let presentation = Presentation(timezone: content?.timezone, rows: rows)
        return (try? JSONEncoder.sorted.encode(presentation)).map { SHA256.hash(data: $0) }
    }
}

private extension JSONEncoder {
    static var sorted: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return encoder
    }
}
#endif
