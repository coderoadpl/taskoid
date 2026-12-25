import Foundation
import GRDB

package struct StoreTransaction {
    let db: Database

    package func meta(_ key: MetaKey) throws -> String? {
        try String.fetchOne(db, sql: "SELECT value FROM meta WHERE key = ?", arguments: [key.rawValue])
    }

    package func setMeta(_ key: MetaKey, _ value: String?) throws {
        try db.execute(
            sql: "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            arguments: [key.rawValue, value]
        )
    }

    package func project(id: String) throws -> ProjectRecord? {
        try ProjectRecord.fetchOne(db, key: id)
    }

    package func epic(id: String) throws -> EpicRecord? {
        try EpicRecord.fetchOne(db, key: id)
    }

    package func comment(id: String) throws -> CommentRecord? {
        try CommentRecord.fetchOne(db, key: id)
    }

    package func upsert(_ task: TaskRecord) throws {
        try task.upsert(db)
    }

    package func deleteTask(id: String) throws {
        _ = try TaskRecord.deleteOne(db, key: id)
    }

    package func task(id: String) throws -> TaskRecord? {
        try TaskRecord.fetchOne(db, key: id)
    }

    package func hasSubtasks(of id: String) throws -> Bool {
        try TaskRecord.filter(Column("parentId") == id).fetchCount(db) > 0
    }

    package func replaceLabels(ofTask id: String, with labels: [TaskLabelRecord]) throws {
        try db.execute(sql: "DELETE FROM task_label WHERE taskId = ?", arguments: [id])
        for label in labels { try label.insert(db) }
    }

    package func epics() throws -> [EpicRecord] {
        try EpicRecord.fetchAll(db)
    }

    package func upsert(_ epic: EpicRecord) throws {
        try epic.upsert(db)
    }

    package func replaceComments(ofTask id: String, with comments: [CommentRecord]) throws {
        try db.execute(sql: "DELETE FROM comment WHERE taskId = ?", arguments: [id])
        for comment in comments { try comment.insert(db) }
    }

    @discardableResult
    package func enqueue(_ entry: NewOutboxEntry) throws -> OutboxRecord {
        try OutboxRepository.insert(entry, in: db)
    }

    @discardableResult
    package func rewriteWidgets(_ kind: WidgetKind, rows: [WidgetRow]) throws -> Bool {
        try WidgetProjectionWriter.rewrite(kind, rows: rows, in: db)
    }

    package func readModel(kind: String, key: String) throws -> ReadModelRecord? {
        try ReadModelRecord.fetchOne(db, key: ["kind": kind, "key": key])
    }

    package func putReadModel(_ record: ReadModelRecord) throws {
        try record.upsert(db)
    }

    package func projects() throws -> [ProjectRecord] {
        try ProjectRecord.fetchAll(db)
    }

    package func statuses() throws -> [StatusRecord] {
        try StatusRecord.order(Column("rank"), Column("id")).fetchAll(db)
    }

    package func outbox() throws -> [OutboxRecord] {
        try OutboxRecord.order(Column("id")).fetchAll(db)
    }

    package func replayCandidates() throws -> [OutboxRecord] {
        try OutboxRecord.fetchAll(db, sql: "SELECT * FROM outbox WHERE state IN ('queued', 'attempted') ORDER BY createdAt, id")
    }

    package func tasks() throws -> [TaskRecord] {
        try TaskRecord.order(Column("projectId"), Column("rank"), Column("id")).fetchAll(db)
    }

    package func replaceProjection(
        _ projection: Projection, cursorSeq: String, snapshotAt: String, clearWidgets: Bool = true
    ) throws {
        try clearProjection()
        if clearWidgets { try WidgetProjectionWriter.clearAll(in: db) }
        for record in projection.projects { try record.insert(db) }
        for record in projection.statuses { try record.insert(db) }
        for record in projection.sections { try record.insert(db) }
        for record in projection.labels { try record.insert(db) }
        for record in projection.tasks { try record.insert(db) }
        for record in projection.epics { try record.insert(db) }
        for record in projection.comments { try record.insert(db) }
        for record in projection.taskRelations { try record.insert(db) }
        for record in projection.taskLabels { try record.insert(db) }
        try setMeta(.cursorSeq, cursorSeq)
        try setMeta(.snapshotAt, snapshotAt)
        try setMeta(.awaitingSnapshotAfterCursorExpiry, nil)
        try setMeta(.snapshotRequired, nil)
    }

    package func clearProjection() throws {
        for table in StoreSchema.projectionTables {
            try db.execute(sql: "DELETE FROM \(table)")
        }
    }

    package func removeAcknowledgedOutbox(ids: [Int64]) throws {
        for id in ids {
            try db.execute(sql: "DELETE FROM outbox WHERE state = 'acknowledged' AND id = ?", arguments: [id])
        }
    }

    package func removeAcknowledgedOutbox() throws {
        try db.execute(sql: "DELETE FROM outbox WHERE state = 'acknowledged'")
    }

    package func blockPendingOutbox(reason: String) throws {
        try db.execute(sql: """
            UPDATE outbox SET state = 'blocked', blockReason = ?, leaseOwner = NULL, leaseUntil = NULL
            WHERE state IN ('queued', 'attempted', 'needsReview')
            """, arguments: [reason])
    }

    package func startSession(epoch: String = UUID().uuidString) throws {
        try setMeta(.accessEpoch, epoch)
        try setMeta(.sessionEpoch, epoch)
    }

    package func purgeCachedContent(clearReminderSchedule: Bool = true) throws {
        try clearProjection()
        try db.execute(sql: "DELETE FROM read_model")
        if clearReminderSchedule { try db.execute(sql: "DELETE FROM reminder_schedule") }
        try WidgetProjectionWriter.clearAll(in: db)
        try setMeta(.cursorSeq, nil)
        try setMeta(.snapshotAt, nil)
        try setMeta(.awaitingSnapshotAfterCursorExpiry, nil)
        try setMeta(.snapshotRequired, nil)
    }
}
