import Foundation
import GRDB

package struct WidgetProjectSummary: Codable, Equatable, Sendable, FetchableRecord, PersistableRecord {
    package static let databaseTableName = "widget_project_catalog"
    package let id: String
    package let name: String
    package let isInbox: Bool

    package init(_ project: ProjectRecord) {
        id = project.id
        name = project.name
        isInbox = project.isInbox
    }
}

package struct WidgetPresentation: Sendable {
    package let timezone: String
    package let rows: [WidgetKind: [WidgetRow]]
    package let project: WidgetProjectSummary?
    package let projectRows: [WidgetRow]
    package let projectRevision: String?
}

extension StoreTransaction {
    private static let normalProject = """
        project.archivedAt IS NULL AND CASE WHEN json_valid(CAST(project.json AS TEXT))
        THEN json_extract(CAST(project.json AS TEXT), '$.sensitivity') = 'normal' ELSE 0 END
        """

    package func searchTasks(matching text: String, limit: Int = 50, normalProjectsOnly: Bool = false) throws -> [TaskRecord] {
        guard let pattern = FTS5Pattern(matchingAllPrefixesIn: text) else { return [] }
        let join = normalProjectsOnly ? "JOIN project ON project.id = task.projectId" : ""
        let visibility = normalProjectsOnly ? "AND \(Self.normalProject)" : ""
        return try TaskRecord.fetchAll(db, sql: """
            SELECT task.* FROM task JOIN task_fts ON task_fts.rowid = task.rowid \(join)
            WHERE task_fts MATCH ? \(visibility) ORDER BY bm25(task_fts), task.rank, task.id LIMIT ?
            """, arguments: [pattern, limit])
    }

    package func normalTask(id: String) throws -> TaskRecord? {
        try TaskRecord.fetchOne(db, sql: """
            SELECT task.* FROM task JOIN project ON project.id = task.projectId
            WHERE task.id = ? AND \(Self.normalProject)
            """, arguments: [id])
    }

    package func normalProjects(matching text: String = "", limit: Int = 50) throws -> [ProjectRecord] {
        try ProjectRecord.fetchAll(db, sql: """
            SELECT * FROM project WHERE \(Self.normalProject) AND (? = '' OR instr(lower(name), lower(?)) > 0)
            ORDER BY isInbox DESC, name, id LIMIT ?
            """, arguments: [text, text, limit])
    }

    package func widgetProject(id: String?) throws -> ProjectRecord? {
        if let id {
            return try ProjectRecord.fetchOne(db, sql: "SELECT * FROM project WHERE id = ? AND \(Self.normalProject)", arguments: [id])
        }
        return try normalProjects(limit: 1).first
    }

    func projectWidgetSummary(id: String?) throws -> WidgetProjectSummary? {
        if let id { return try WidgetProjectSummary.fetchOne(db, key: id) }
        return try WidgetProjectSummary.fetchOne(db, sql: "SELECT * FROM widget_project_catalog ORDER BY isInbox DESC, name, id LIMIT 1")
    }

    @discardableResult
    package func rewriteProjectCatalog(_ projects: [WidgetProjectSummary]) throws -> Bool {
        let sorted = projects.sorted { $0.id < $1.id }
        guard try WidgetProjectSummary.order(Column("id")).fetchAll(db) != sorted else { return false }
        try db.execute(sql: "DELETE FROM widget_project_catalog")
        for project in sorted { try project.insert(db) }
        try setMeta(.widgetProjectsRevision, UUID().uuidString)
        return true
    }

    func widgetProjectTasks(id: String) throws -> [WidgetRow] {
        try WidgetRow.fetchAll(db, sql: """
            SELECT entityId, title, subtitle, deepLink, json FROM widget_project_tasks
            WHERE projectId = ? ORDER BY position LIMIT ?
            """, arguments: [id, WidgetKind.project.rowLimit])
    }

    @discardableResult
    package func rewriteProjectWidgets(_ projects: [String: [WidgetRow]]) throws -> Bool {
        let oldIDs = try String.fetchAll(db, sql: "SELECT DISTINCT projectId FROM widget_project_tasks")
        var changed = false
        for id in Set(oldIDs).union(projects.keys) {
            let rows = Array((projects[id] ?? []).prefix(WidgetKind.project.rowLimit))
            guard try widgetProjectTasks(id: id) != rows else { continue }
            changed = true
            try db.execute(sql: "DELETE FROM widget_project_tasks WHERE projectId = ?", arguments: [id])
            for (position, row) in rows.enumerated() {
                try db.execute(sql: """
                    INSERT INTO widget_project_tasks (projectId, position, entityId, title, subtitle, deepLink, json)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """, arguments: [id, position, row.entityId, row.title, row.subtitle, row.deepLink, row.json])
            }
        }
        if changed { try setMeta(.widgetProjectsRevision, UUID().uuidString) }
        return changed
    }

    package func hasPendingConditionalTaskWrite(id: String) throws -> Bool {
        try Bool.fetchOne(db, sql: """
            SELECT EXISTS (SELECT 1 FROM outbox WHERE state IN ('queued', 'attempted')
            AND kind IN ('updateTask', 'completeTask', 'reopenTask')
            AND json_extract(CAST(payload AS TEXT), '$.id') = ?)
            """, arguments: [id]) == true
    }

    package func pendingCompletionIDs() throws -> Set<String> {
        try Set(String.fetchAll(db, sql: """
            SELECT DISTINCT json_extract(CAST(payload AS TEXT), '$.id') FROM outbox WHERE kind = 'completeTask'
            AND state IN ('queued', 'attempted', 'acknowledged') AND json_type(CAST(payload AS TEXT), '$.id') = 'text'
            """))
    }

    package func removeTaskFromWidgets(id: String) throws {
        for kind in [WidgetKind.today, .needsDecision, .nextTask] {
            try db.execute(sql: "DELETE FROM \(kind.tableName) WHERE entityId = ?", arguments: [id])
        }
        try db.execute(sql: "DELETE FROM widget_project_tasks WHERE entityId = ?", arguments: [id])
        if db.changesCount != 0 { try setMeta(.widgetProjectsRevision, UUID().uuidString) }
    }
}
