import Foundation
import GRDB

package enum OutboxKind: String, Codable, CaseIterable, Sendable {
    case quickCapture
    case createTask
    case updateTask
    case completeTask
    case reopenTask
    case addComment
}

package enum OutboxState: String, Codable, CaseIterable, Sendable {
    case queued
    case attempted
    case acknowledged
    case blocked
    case needsReview
}

package struct NewOutboxEntry: Hashable, Sendable {
    package var clientMutationId: UUID
    package var kind: OutboxKind
    package var payload: Data
    package var rawText: String?
    package var createdAt: Date

    package init(clientMutationId: UUID = UUID(), kind: OutboxKind, payload: Data, rawText: String? = nil, createdAt: Date) {
        self.clientMutationId = clientMutationId
        self.kind = kind
        self.payload = payload
        self.rawText = rawText
        self.createdAt = createdAt
    }
}

package struct OutboxRecord: Codable, Hashable, Sendable, FetchableRecord, MutablePersistableRecord {
    package static let databaseTableName = "outbox"
    package var id: Int64?
    package var clientMutationId: String
    package var kind: OutboxKind
    package var payload: Data
    package var rawText: String?
    package var state: OutboxState
    package var blockReason: String?
    package var attempts: Int
    package var firstAttemptAt: Int64?
    package var leaseOwner: String?
    package var leaseUntil: Int64?
    package var lastErrorCode: String?
    package var createdAt: Int64
    package var ackResult: Data?

    package init(_ entry: NewOutboxEntry) {
        clientMutationId = entry.clientMutationId.uuidString.lowercased()
        kind = entry.kind
        payload = entry.payload
        rawText = entry.rawText
        state = .queued
        attempts = 0
        createdAt = entry.createdAt.storeMilliseconds
    }

    package mutating func didInsert(_ inserted: InsertionSuccess) {
        id = inserted.rowID
    }
}

package struct OutboxLease: Hashable, Sendable {
    package var owner: String
    package var duration: TimeInterval

    package init(owner: String, duration: TimeInterval) {
        self.owner = owner
        self.duration = duration
    }
}

package struct OutboxRepository: Sendable {
    private let writer: any DatabaseWriter

    init(writer: any DatabaseWriter) {
        self.writer = writer
    }

    package func enqueue(_ entry: NewOutboxEntry) async throws -> OutboxRecord {
        try await writer.write { db in try Self.insert(entry, in: db) }
    }

    package func claim(id: Int64, lease: OutboxLease, now: Date) async throws -> Bool {
        try await writer.write { db in try Self.claim(id: id, lease: lease, now: now, in: db) }
    }

    package func claimable(now: Date) async throws -> [OutboxRecord] {
        try await writer.read { db in
            try OutboxRecord.fetchAll(
                db,
                sql: """
                    SELECT * FROM outbox
                    WHERE state = 'queued' OR (state = 'attempted' AND leaseUntil < ?)
                    ORDER BY id
                    """,
                arguments: [now.storeMilliseconds]
            )
        }
    }

    package func acknowledge(id: Int64, owner: String, result: Data) async throws -> Bool {
        try await updateLeased(
            id: id,
            owner: owner,
            sql: "UPDATE outbox SET state = 'acknowledged', ackResult = ?, leaseOwner = NULL, leaseUntil = NULL",
            arguments: [result]
        )
    }

    package func release(id: Int64, owner: String, lastErrorCode: String?) async throws -> Bool {
        try await updateLeased(
            id: id,
            owner: owner,
            sql: "UPDATE outbox SET state = 'queued', lastErrorCode = ?, leaseOwner = NULL, leaseUntil = NULL",
            arguments: [lastErrorCode]
        )
    }

    package func block(id: Int64, owner: String, reason: String) async throws -> Bool {
        try await updateLeased(
            id: id,
            owner: owner,
            sql: "UPDATE outbox SET state = 'blocked', blockReason = ?, leaseOwner = NULL, leaseUntil = NULL",
            arguments: [reason]
        )
    }

    package func entries() async throws -> [OutboxRecord] {
        try await writer.read { db in try OutboxRecord.order(Column("id")).fetchAll(db) }
    }

    package func entry(id: Int64) async throws -> OutboxRecord? {
        try await writer.read { db in try OutboxRecord.fetchOne(db, key: id) }
    }

    private func updateLeased(id: Int64, owner: String, sql: String, arguments: StatementArguments) async throws -> Bool {
        try await writer.write { db in
            try db.execute(
                sql: sql + " WHERE id = ? AND state = 'attempted' AND leaseOwner = ?",
                arguments: arguments + [id, owner]
            )
            return db.changesCount == 1
        }
    }

    static func insert(_ entry: NewOutboxEntry, in db: Database) throws -> OutboxRecord {
        var record = OutboxRecord(entry)
        try record.insert(db)
        return record
    }

    static func claim(id: Int64, lease: OutboxLease, now: Date, in db: Database) throws -> Bool {
        let nowMilliseconds = now.storeMilliseconds
        try db.execute(
            sql: """
                UPDATE outbox SET state = 'attempted', leaseOwner = ?, leaseUntil = ?, firstAttemptAt = COALESCE(firstAttemptAt, ?), attempts = attempts + 1
                WHERE id = ? AND (state = 'queued' OR (state = 'attempted' AND leaseUntil < ?))
                """,
            arguments: [
                lease.owner,
                now.addingTimeInterval(lease.duration).storeMilliseconds,
                nowMilliseconds,
                id,
                nowMilliseconds,
            ]
        )
        return db.changesCount == 1
    }
}
