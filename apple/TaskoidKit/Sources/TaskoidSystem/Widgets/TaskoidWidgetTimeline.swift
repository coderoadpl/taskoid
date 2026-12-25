import CryptoKit
import Darwin
import Foundation
import TaskoidStore
import WidgetKit
import os

public enum TaskoidWidgetKind: String, CaseIterable, Sendable {
    case today, needsDecision, nextTask, agents, project, epics

    public var identifier: String { "pl.coderoad.taskoid.\(rawValue)" }

    public var title: String {
        switch self {
        case .today: String(localized: "Today")
        case .needsDecision: String(localized: "Needs decision")
        case .nextTask: String(localized: "Next task")
        case .agents: String(localized: "Agents working")
        case .project: String(localized: "Project")
        case .epics: String(localized: "Epics in progress")
        }
    }

    public var description: String {
        switch self {
        case .today: String(localized: "Overdue tasks and tasks due today.")
        case .needsDecision: String(localized: "Tasks waiting for a decision.")
        case .nextTask: String(localized: "The next open task.")
        case .agents: String(localized: "Active agent work logs.")
        case .project: String(localized: "Open tasks in a project you choose.")
        case .epics: String(localized: "Up to five active epics.")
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
        case .today: String(localized: "No tasks due")
        case .needsDecision: String(localized: "No decisions pending")
        case .nextTask: String(localized: "No next task")
        case .agents: String(localized: "No agents working")
        case .project: String(localized: "No project tasks")
        case .epics: String(localized: "No active epics")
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
    var refusal: WidgetCompletionRefusal?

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

    func refusalMessage(for row: Row) -> String? {
        guard kind.supportsCompletion, let storeKey, let refusal,
              refusal.isShown(for: ScopedEntityID(key: storeKey, resource: row.id), at: date) else { return nil }
        return TaskIntentFailure.openSubtasks.errorDescription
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
        var refusal: WidgetCompletionRefusal?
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
            var content = Self.read(at: store.location.databaseURL(for: key), key: key, kind: kind, project: project)
            content?.refusal = WidgetCompletionRefusal.read(in: store.location.storesDirectory)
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
        var dates = [date]
        if let expiry = content?.refusal?.expiresAt, expiry > date { dates.append(expiry) }
        if kind == .today, let content, let midnight = WidgetDay(timezone: content.timezone).end(of: date) { dates.append(midnight) }
        let entries = dates.sorted().map { entry(at: $0, content: content) }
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
                     projectName: content?.projectName, projectURL: content?.projectURL, refusal: content?.refusal)
    }
}

struct WidgetReloadHistory: Sendable {
    private let directory: URL
    private let lockTimeout: Duration

    init(directory: URL, lockTimeout: Duration = .seconds(2)) {
        self.directory = directory
        self.lockTimeout = lockTimeout
    }

    private var file: URL { directory.appending(path: "widget-reload-hashes.json") }

    func withLock<T>(isolation: isolated (any Actor)? = #isolation, _ body: () throws -> T) async throws -> T {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let lockFile = directory.appending(path: "widget-reload-hashes.lock")
        let fd = open(lockFile.path(percentEncoded: false), O_CREAT | O_RDWR, S_IRUSR | S_IWUSR)
        guard fd >= 0 else { throw POSIXError(.EIO) }
        defer { close(fd) }
        let deadline = ContinuousClock.now.advanced(by: lockTimeout)
        while flock(fd, LOCK_EX | LOCK_NB) != 0 {
            let failure = errno
            guard failure == EWOULDBLOCK || failure == EINTR else { throw POSIXError(.EIO) }
            guard ContinuousClock.now < deadline else { throw POSIXError(.ETIMEDOUT) }
            try await Task.sleep(for: .milliseconds(10))
        }
        return try body()
    }

    func read() throws -> [String: Data] {
        do {
            let data = try Data(contentsOf: file)
            return (try? JSONDecoder().decode([String: Data].self, from: data)) ?? [:]
        } catch CocoaError.fileReadNoSuchFile {
            return [:]
        }
    }

    func write(_ hashes: [String: Data]) throws {
        try JSONEncoder().encode(hashes).write(to: file, options: .atomic)
    }

    func invalidate(_ kinds: [TaskoidWidgetKind]) throws {
        var hashes = try read()
        for kind in kinds { hashes.removeValue(forKey: kind.rawValue) }
        try write(hashes)
    }
}

public actor TaskoidWidgetReloadGate {
    private static let logger = Logger(subsystem: "pl.coderoad.taskoid", category: "widgets")
    private let source: WidgetTimelineSource
    private let reload: @Sendable (TaskoidWidgetKind) -> Void
    private let history: WidgetReloadHistory?
    private var lastReloadedHashes = Dictionary(uniqueKeysWithValues: TaskoidWidgetKind.allCases.map { ($0.rawValue, Data()) })

    public init(appGroup: String?) {
        let shared = appGroup.flatMap { StoreLocation.shared(appGroup: $0) }
        self.init(source: .init(appGroup: appGroup), history: shared.map { .init(directory: $0.storesDirectory) }, reload: { kind in
            WidgetCenter.shared.reloadTimelines(ofKind: kind.identifier)
            Self.logger.info("Requested widget timeline reload (kind: \(kind.rawValue, privacy: .public))")
        })
    }

    init(source: WidgetTimelineSource, history: WidgetReloadHistory? = nil, reload: @escaping @Sendable (TaskoidWidgetKind) -> Void) {
        self.source = source
        self.history = history
        self.reload = reload
    }

    public func reloadIfChanged() async {
        guard let history else {
            lastReloadedHashes = requestChanges(since: lastReloadedHashes)
            return
        }
        do {
            try await history.withLock {
                let previous = try history.read()
                let updated = requestChanges(since: previous)
                if previous != updated { try history.write(updated) }
            }
        } catch {
            Self.logger.error("Could not reconcile shared widget reload hashes")
            for kind in TaskoidWidgetKind.allCases { reload(kind) }
        }
    }

    public func forceReloadAll() async {
        if let history {
            do {
                try await history.withLock {
                    try? history.write([:])
                    for kind in TaskoidWidgetKind.allCases { reload(kind) }
                }
                return
            } catch {
                Self.logger.error("Could not lock shared widget reload hashes for invalidation")
            }
        }
        lastReloadedHashes = [:]
        for kind in TaskoidWidgetKind.allCases { reload(kind) }
    }

    private func requestChanges(since previous: [String: Data]) -> [String: Data] {
        let hashes = Self.hashes(for: source.read())
        var requested = previous
        for kind in TaskoidWidgetKind.allCases {
            let hash = hashes[kind] ?? Data()
            if previous[kind.rawValue] != hash {
                reload(kind)
                requested[kind.rawValue] = hash
            }
        }
        return requested
    }

    private struct Presentation: Encodable {
        let timezone: String?
        let rows: [TaskoidWidgetEntry.Row]
        let key: String?
        let projectName: String?
        let projectURL: URL?
        let projectRevision: String?
    }

    private static func hashes(for content: WidgetTimelineSource.Content?) -> [TaskoidWidgetKind: Data] {
        guard let content else { return [:] }
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return Dictionary(uniqueKeysWithValues: TaskoidWidgetKind.allCases.compactMap { kind in
            let rows = content.rows[kind] ?? []
            let isProject = kind == .project
            guard !rows.isEmpty || (isProject && content.projectURL != nil) else { return nil }
            let presentation = Presentation(timezone: kind == .today ? content.timezone : nil, rows: rows,
                                            key: kind.supportsCompletion ? content.key?.rawValue : nil,
                                            projectName: isProject ? content.projectName : nil,
                                            projectURL: isProject ? content.projectURL : nil,
                                            projectRevision: isProject ? content.projectRevision : nil)
            return (try? encoder.encode(presentation)).map { (kind, Data(SHA256.hash(data: $0))) }
        })
    }
}
