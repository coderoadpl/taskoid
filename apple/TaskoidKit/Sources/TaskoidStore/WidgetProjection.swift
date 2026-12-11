import Foundation
import GRDB

package enum WidgetKind: String, CaseIterable, Sendable {
    case today
    case needsDecision = "needs_decision"
    case nextTask = "next_task"
    case agents
    case epics
    case project

    package var tableName: String { "widget_\(rawValue)" }

    package var rowLimit: Int { self == .epics ? 5 : 10 }
}

package struct WidgetDay: Sendable {
    private var calendar: Calendar

    package init(timezone: String) {
        calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: timezone) ?? .gmt
    }

    package func key(for date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    package func end(of date: Date) -> Date? { calendar.dateInterval(of: .day, for: date)?.end }
}

package struct WidgetRow: Codable, Hashable, Sendable, FetchableRecord {
    package var entityId: String
    package var title: String
    package var subtitle: String?
    package var deepLink: String?
    package var json: Data?

    package init(entityId: String, title: String, subtitle: String? = nil, deepLink: String? = nil, json: Data? = nil) {
        self.entityId = entityId
        self.title = title
        self.subtitle = subtitle
        self.deepLink = deepLink
        self.json = json
    }
}

package struct WidgetSnapshot: Hashable, Sendable {
    package var kind: WidgetKind
    package var rows: [WidgetRow]
    package var cursorSeq: String?
    package var snapshotAt: String?
}

package enum WidgetProjectionWriter {
    @discardableResult
    package static func rewrite(_ kind: WidgetKind, rows: [WidgetRow], in db: Database) throws -> Bool {
        let limited = Array(rows.prefix(kind.rowLimit))
        guard try fetchRows(kind, in: db) != limited else { return false }
        try db.execute(sql: "DELETE FROM \(kind.tableName)")
        for (position, row) in limited.enumerated() {
            try db.execute(
                sql: "INSERT INTO \(kind.tableName) (position, entityId, title, subtitle, deepLink, json) VALUES (?, ?, ?, ?, ?, ?)",
                arguments: [position, row.entityId, row.title, row.subtitle, row.deepLink, row.json]
            )
        }
        return true
    }

    package static func clearAll(in db: Database) throws {
        for kind in WidgetKind.allCases {
            try db.execute(sql: "DELETE FROM \(kind.tableName)")
        }
        try db.execute(sql: "DELETE FROM widget_project_tasks")
        try db.execute(sql: "DELETE FROM widget_project_catalog")
        try StoreTransaction(db: db).setMeta(.widgetProjectsRevision, nil)
    }

    static func fetchRows(_ kind: WidgetKind, in db: Database) throws -> [WidgetRow] {
        try WidgetRow.fetchAll(
            db,
            sql: "SELECT entityId, title, subtitle, deepLink, json FROM \(kind.tableName) ORDER BY position LIMIT ?",
            arguments: [kind.rowLimit]
        )
    }
}

package final class WidgetProjectionReader: Sendable {
    private let pool: DatabasePool

    private init(pool: DatabasePool) {
        self.pool = pool
    }

    package static func open(at databaseURL: URL) throws -> WidgetProjectionReader? {
        guard FileManager.default.fileExists(atPath: databaseURL.path(percentEncoded: false)) else { return nil }
        let pool = try FileCoordination.read(databaseURL) { url -> DatabasePool? in
            var configuration = StoreConfiguration.make(readonly: true)
            configuration.label = "TaskoidStore.widgets"
            let pool = try DatabasePool(path: url.path(percentEncoded: false), configuration: configuration)
            let migrated = try pool.read { db in
                try !StoreSchema.migrator.hasBeenSuperseded(db) && StoreSchema.migrator.hasCompletedMigrations(db)
            }
            return migrated ? pool : nil
        }
        return pool.map(WidgetProjectionReader.init(pool:))
    }

    package func snapshot(_ kind: WidgetKind) throws -> WidgetSnapshot {
        try pool.read { db in
            let meta = try Dictionary(
                uniqueKeysWithValues: Row.fetchAll(
                    db,
                    sql: "SELECT key, value FROM meta WHERE key IN (?, ?)",
                    arguments: [MetaKey.cursorSeq.rawValue, MetaKey.snapshotAt.rawValue]
                ).map { row -> (String, String?) in (row["key"], row["value"]) }
            )
            return WidgetSnapshot(
                kind: kind,
                rows: try WidgetProjectionWriter.fetchRows(kind, in: db),
                cursorSeq: meta[MetaKey.cursorSeq.rawValue] ?? nil,
                snapshotAt: meta[MetaKey.snapshotAt.rawValue] ?? nil
            )
        }
    }

    package func visibleRows(for kinds: [WidgetKind]) throws -> (timezone: String, rows: [WidgetKind: [WidgetRow]])? {
        try visiblePresentation(for: kinds, projectID: nil, includeProject: false).map { ($0.timezone, $0.rows) }
    }

    package func visiblePresentation(for kinds: [WidgetKind], projectID: String?,
                                     includeProject: Bool) throws -> WidgetPresentation? {
        try pool.read { db in
            let transaction = StoreTransaction(db: db)
            guard try transaction.meta(.accessRevoked) == nil else { return nil }
            let timezone = try transaction.meta(.workspaceTimezone) ?? "UTC"
            let rows = try Dictionary(uniqueKeysWithValues: kinds.map { ($0, try WidgetProjectionWriter.fetchRows($0, in: db)) })
            let project = try includeProject ? transaction.projectWidgetSummary(id: projectID) : nil
            let projectRows = try project.map { project in try transaction.widgetProjectTasks(id: project.id) } ?? []
            return WidgetPresentation(timezone: timezone, rows: rows, project: project, projectRows: projectRows,
                                      projectRevision: try transaction.meta(.widgetProjectsRevision))
        }
    }

    package func close() throws {
        try pool.close()
    }
}
