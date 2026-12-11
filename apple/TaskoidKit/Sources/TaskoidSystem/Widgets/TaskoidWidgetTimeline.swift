import CryptoKit
import Foundation
import TaskoidStore
import WidgetKit

public enum TaskoidWidgetKind: String, CaseIterable, Sendable {
    case today, needsDecision, nextTask, agents, project, epics

    public var identifier: String { "pl.coderoad.taskoid.\(rawValue)" }

    public var title: String {
        switch self {
        case .today: "Today"
        case .needsDecision: "Needs decision"
        case .nextTask: "Next task"
        case .agents: "Agents working"
        case .project: "Project"
        case .epics: "Epiki w toku"
        }
    }

    public var description: String {
        switch self {
        case .today: "Overdue tasks and tasks due today."
        case .needsDecision: "Tasks waiting for a decision."
        case .nextTask: "The next open task."
        case .agents: "Active agent work logs."
        case .project: "Open tasks in a project you choose."
        case .epics: "Do pięciu aktywnych epik."
        }
    }

    public var families: [WidgetFamily] {
        switch self {
        case .today: [.systemSmall, .systemMedium, .systemLarge, .systemExtraLarge]
        #if os(iOS)
        case .needsDecision: [.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline]
        case .nextTask: [.systemSmall, .accessoryCircular, .accessoryRectangular]
        #else
        case .needsDecision: [.systemSmall, .systemMedium]
        case .nextTask: [.systemSmall]
        #endif
        case .agents: [.systemMedium]
        case .project: [.systemMedium, .systemLarge]
        case .epics: [.systemSmall, .systemMedium, .systemLarge]
        }
    }

    var symbol: String {
        switch self {
        case .today: "calendar"
        case .needsDecision: "exclamationmark.bubble"
        case .nextTask: "arrow.right.circle"
        case .agents: "bolt.horizontal.circle"
        case .project: "folder"
        case .epics: "chart.bar.xaxis"
        }
    }

    var emptyMessage: String {
        switch self {
        case .today: "No tasks due"
        case .needsDecision: "No decisions pending"
        case .nextTask: "No next task"
        case .agents: "No agents working"
        case .project: "No project tasks"
        case .epics: "Brak aktywnych epik"
        }
    }

    static let taskCompletionKinds: [Self] = [.today, .nextTask, .project, .needsDecision]

    var supportsCompletion: Bool { self == .today || self == .nextTask || self == .project }

    var table: WidgetKind {
        switch self {
        case .today: .today
        case .needsDecision: .needsDecision
        case .nextTask: .nextTask
        case .agents: .agents
        case .project: .project
        case .epics: .epics
        }
    }

    var destination: DeepLink {
        switch self {
        case .today: .view(.today)
        case .needsDecision, .agents: .view(.overview)
        case .nextTask: .view(.upcoming)
        case .project, .epics: .view(.portfolio)
        }
    }

    func rowDestination(id: String) -> DeepLink? {
        switch self {
        case .epics: .epic(id)
        case .agents: (try? DeepLinkParser.canonicalWorkLogID(id)).map(DeepLink.workLog)
        default: .task(id)
        }
    }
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
    var rows: [Row] = []
    var storeKey: StoreKey?
    var projectName: String?
    var projectURL: URL?

    func visibleRows(for family: WidgetFamily) -> ArraySlice<Row> {
        switch family {
        case .systemSmall: rows.prefix(2)
        case .systemMedium: rows.prefix(3)
        case .systemExtraLarge: rows.prefix(8)
        #if os(iOS)
        case .accessoryCircular, .accessoryRectangular, .accessoryInline: rows.prefix(1)
        #endif
        default: rows.prefix(5)
        }
    }

    func url(for family: WidgetFamily) -> URL? {
        switch family {
        case .systemSmall: rows.first?.url ?? kind.destination.url
        #if os(iOS)
        case .accessoryCircular, .accessoryRectangular, .accessoryInline: rows.first?.url ?? kind.destination.url
        #endif
        default: projectURL ?? kind.destination.url
        }
    }

    func completion(for row: Row) -> CompleteTaskIntent? {
        guard kind.supportsCompletion, let storeKey else { return nil }
        return CompleteTaskIntent(task: TaskEntity(key: storeKey, taskID: row.id, title: row.title))
    }
}

struct WidgetTimelineSource: Sendable {
    struct Content: Sendable {
        let timezone: String
        let rows: [TaskoidWidgetKind: [TaskoidWidgetEntry.Row]]
        let key: StoreKey?
        let projectName: String?
        let projectURL: URL?
        let projectRevision: String?
    }

    private let load: @Sendable (TaskoidWidgetKind?, ScopedEntityID?) -> Content?

    init(read: @escaping @Sendable () -> Content?) {
        load = { _, _ in read() }
    }

    init(appGroup: String?) { self.init(store: ActiveExtensionStore(appGroup: appGroup)) }

    init(store: ActiveExtensionStore?) {
        load = { kind, project in
            guard let store, store.location.widgetsAvailable, let key = store.activeStore.current,
                  project.map({ $0.key == key }) ?? true else { return nil }
            let content = Self.read(at: store.location.databaseURL(for: key), key: key, kind: kind, project: project)
            return store.activeStore.current == key ? content : nil
        }
    }

    init(databaseURL: URL, key: StoreKey? = nil) {
        load = { Self.read(at: databaseURL, key: key, kind: $0, project: $1) }
    }

    func read(kind: TaskoidWidgetKind? = nil, project: ScopedEntityID? = nil) -> Content? { load(kind, project) }

    private static func read(at url: URL, key: StoreKey?, kind: TaskoidWidgetKind?, project: ScopedEntityID?) -> Content? {
        let kinds = kind.map { [$0] } ?? TaskoidWidgetKind.allCases
        let tables = kinds.filter { $0 != .project }.map(\.table)
        do {
            guard let reader = try WidgetProjectionReader.open(at: url) else { return nil }
            defer { try? reader.close() }
            guard let projection = try reader.visiblePresentation(for: tables, projectID: project?.resource,
                                                                  includeProject: kinds.contains(.project)) else { return nil }
            let rows = Dictionary(uniqueKeysWithValues: kinds.map { kind in
                let records = kind == .project ? projection.projectRows : projection.rows[kind.table] ?? []
                var seen = Set<String>()
                let links = records.compactMap { row -> TaskoidWidgetEntry.Row? in
                    guard let expected = kind.rowDestination(id: row.entityId), let link = row.deepLink,
                          (try? DeepLinkParser.parse(link)) == expected, let url = expected.url,
                          seen.insert(row.entityId).inserted else { return nil }
                    return .init(id: row.entityId, title: row.title, subtitle: row.subtitle, url: url)
                }
                return (kind, links)
            })
            return Content(timezone: projection.timezone, rows: rows, key: key, projectName: projection.project?.name,
                           projectURL: projection.project.flatMap { DeepLink.project($0.id).url }, projectRevision: projection.projectRevision)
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
        completion(context.isPreview ? placeholder() : snapshot())
    }

    public func getTimeline(in context: Context, completion: @escaping (Timeline<TaskoidWidgetEntry>) -> Void) {
        completion(timeline())
    }

    func placeholder() -> TaskoidWidgetEntry { .init(date: now(), kind: kind) }

    func snapshot(project: String? = nil) -> TaskoidWidgetEntry { entry(at: now(), content: content(project: project)) }

    func timeline(project: String? = nil) -> Timeline<TaskoidWidgetEntry> {
        let date = now()
        let content = content(project: project)
        var entries = [entry(at: date, content: content)]
        if kind == .today, let content, let midnight = WidgetDay(timezone: content.timezone).end(of: date) {
            entries.append(entry(at: midnight, content: content))
        }
        return Timeline(entries: entries, policy: .after(date.addingTimeInterval(15 * 60)))
    }

    private func content(project: String?) -> WidgetTimelineSource.Content? {
        guard let project else { return source.read(kind: kind) }
        guard let id = ScopedEntityID(project) else { return nil }
        return source.read(kind: kind, project: id)
    }

    private func entry(at date: Date, content: WidgetTimelineSource.Content?) -> TaskoidWidgetEntry {
        var rows = content?.rows[kind] ?? []
        if kind == .today, let content {
            let day = WidgetDay(timezone: content.timezone).key(for: date)
            rows = rows.filter { row in row.subtitle.map { $0 <= day } ?? false }
        }
        return .init(date: date, kind: kind, rows: rows, storeKey: content?.key,
                     projectName: content?.projectName, projectURL: content?.projectURL)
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
        let key: String?
        let projectName: String?
        let projectRevision: String?
    }

    private static func contentHash(_ content: WidgetTimelineSource.Content?) -> SHA256.Digest? {
        let rows = TaskoidWidgetKind.allCases.map { content?.rows[$0] ?? [] }
        let presentation = Presentation(timezone: content?.timezone, rows: rows, key: content?.key?.rawValue,
                                        projectName: content?.projectName, projectRevision: content?.projectRevision)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return (try? encoder.encode(presentation)).map { SHA256.hash(data: $0) }
    }
}
