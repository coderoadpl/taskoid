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
    let read: @Sendable () -> [TaskoidWidgetKind: [TaskoidWidgetEntry.Row]]

    init(appGroup: String?) {
        read = {
            guard let appGroup, let location = StoreLocation.shared(appGroup: appGroup) else { return [:] }
            let selection = ActiveStoreKey(suiteName: appGroup)
            guard let key = selection.current else { return [:] }
            let content = Self.read(at: location.databaseURL(for: key))
            return selection.current == key ? content : [:]
        }
    }

    init(databaseURL: URL) {
        read = { Self.read(at: databaseURL) }
    }

    private static func read(at url: URL) -> [TaskoidWidgetKind: [TaskoidWidgetEntry.Row]] {
        let kinds = TaskoidWidgetKind.allCases
        do {
            guard let reader = try WidgetProjectionReader.open(at: url) else { return [:] }
            defer { try? reader.close() }
            let rows = try reader.visibleRows(for: kinds.map(\.table))
            guard !rows.isEmpty else { return [:] }
            return Dictionary(uniqueKeysWithValues: kinds.map { kind in
                var seen = Set<String>()
                let links = (rows[kind.table] ?? []).prefix(kind.table.rowLimit).compactMap { row -> TaskoidWidgetEntry.Row? in
                    let expected: DeepLink = kind == .epics ? .epic(row.entityId) : .task(row.entityId)
                    guard let link = row.deepLink, (try? DeepLinkParser.parse(link)) == expected, let url = expected.url,
                          seen.insert(row.entityId).inserted else { return nil }
                    return .init(id: row.entityId, title: row.title, subtitle: row.subtitle, url: url)
                }
                return (kind, links)
            })
        } catch { return [:] }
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
        completion(context.isPreview ? placeholder() : entry(at: now()))
    }

    public func getTimeline(in context: Context, completion: @escaping (Timeline<TaskoidWidgetEntry>) -> Void) {
        completion(timeline())
    }

    func timeline() -> Timeline<TaskoidWidgetEntry> {
        let date = now()
        return Timeline(entries: [entry(at: date)], policy: .after(date.addingTimeInterval(15 * 60)))
    }

    private func placeholder() -> TaskoidWidgetEntry { .init(date: now(), kind: kind, rows: []) }

    private func entry(at date: Date) -> TaskoidWidgetEntry {
        .init(date: date, kind: kind, rows: source.read()[kind] ?? [])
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
        lastContent = Self.contentHash(source.read())
    }

    public func reloadIfChanged() {
        guard let hash = Self.contentHash(source.read()), hash != lastContent else { return }
        lastContent = hash
        reload()
    }

    private static func contentHash(_ content: [TaskoidWidgetKind: [TaskoidWidgetEntry.Row]]) -> SHA256.Digest? {
        let rows = TaskoidWidgetKind.allCases.map { content[$0] ?? [] }
        return (try? JSONEncoder.sorted.encode(rows)).map { SHA256.hash(data: $0) }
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
