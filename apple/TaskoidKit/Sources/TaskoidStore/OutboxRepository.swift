import Foundation
import GRDB

package enum OutboxKind: String, Codable, CaseIterable, Sendable {
    case quickCapture
    case createTask
    case updateTask
    case completeTask
    case reopenTask
    case addComment
    case updateComment
    case deleteComment
    case createProject
    case updateProject
    case createEpic
    case updateEpic
    case transitionEpic

    package var isConditionalTaskWrite: Bool {
        switch self {
        case .updateTask, .completeTask, .reopenTask: true
        case .quickCapture, .createTask, .addComment, .updateComment, .deleteComment,
             .createProject, .updateProject, .createEpic, .updateEpic, .transitionEpic: false
        }
    }

    package var isConditionalWrite: Bool {
        switch self {
        case .updateTask, .completeTask, .reopenTask, .updateComment, .deleteComment, .updateProject, .updateEpic, .transitionEpic: true
        case .quickCapture, .createTask, .addComment, .createProject, .createEpic: false
        }
    }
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
    package var receiptBinding: String?
    package var quickCreatePrepared = false
    package var leaseOwner: String?
    package var leaseUntil: Int64?
    package var lastErrorCode: String?
    package var createdAt: Int64
    package var ackResult: Data?
    package var retryAt: Int64?
    package var serverFailures = 0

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

package struct OutboxLeaseClaim: Sendable {
    struct Fence: Sendable {
        let receiptBinding: String
        let checkOpen: @Sendable () throws -> Void

        func allows(_ db: Database) throws -> Bool {
            try checkOpen()
            return try StoreTransaction(db: db).meta(.receiptBinding) == receiptBinding
        }
    }

    package let owner: String
    package let attempt: Int
    fileprivate let fence: Fence?

    package init(owner: String, attempt: Int) {
        self.init(owner: owner, attempt: attempt, fence: nil)
    }

    fileprivate init(owner: String, attempt: Int, fence: Fence?) {
        self.owner = owner
        self.attempt = attempt
        self.fence = fence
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

    package func claim(id: Int64, lease: OutboxLease, now: Date) async throws -> OutboxLeaseClaim? {
        try await writer.write { db in try Self.claim(id: id, lease: lease, now: now, binding: nil, in: db) }
    }

    package func claim(
        id: Int64, lease: OutboxLease, now: Date, receiptBinding: String,
        checkOpen: @escaping @Sendable () throws -> Void
    ) async throws -> OutboxLeaseClaim? {
        let fence = OutboxLeaseClaim.Fence(receiptBinding: receiptBinding, checkOpen: checkOpen)
        return try await writer.write { db in
            guard try fence.allows(db) else { return nil }
            return try Self.claim(id: id, lease: lease, now: now, binding: nil, fence: fence, in: db)
        }
    }

    package func entry(id: Int64, claimedBy claim: OutboxLeaseClaim) async throws -> OutboxRecord? {
        try await writer.read { db in
            guard try claim.fence?.allows(db) != false,
                  let entry = try OutboxRecord.fetchOne(db, key: id), entry.state == .attempted,
                  entry.leaseOwner == claim.owner, entry.attempts == claim.attempt else { return nil }
            return entry
        }
    }

    package func replayCandidates() async throws -> [OutboxRecord] {
        try await writer.read { try StoreTransaction(db: $0).replayCandidates() }
    }

    package func hasAcknowledgedEntries() async throws -> Bool {
        try await writer.read { db in
            try Bool.fetchOne(db, sql: "SELECT EXISTS (SELECT 1 FROM outbox WHERE state = 'acknowledged')") ?? false
        }
    }

    package func claimable(now: Date) async throws -> [OutboxRecord] {
        try await writer.read { db in
            try OutboxRecord.fetchAll(
                db,
                sql: """
                    SELECT * FROM outbox
                    WHERE (retryAt IS NULL OR retryAt <= ?) AND (state = 'queued' OR (state = 'attempted' AND leaseUntil < ?))
                    ORDER BY id
                    """,
                arguments: [now.storeMilliseconds, now.storeMilliseconds]
            )
        }
    }

    package func acknowledge(id: Int64, claim: OutboxLeaseClaim, result: Data) async throws -> Bool {
        try await updateLeased(
            id: id,
            claim: claim,
            sql: "UPDATE outbox SET state = 'acknowledged', ackResult = ?, leaseOwner = NULL, leaseUntil = NULL",
            arguments: [result]
        )
    }

    package func release(id: Int64, claim: OutboxLeaseClaim, lastErrorCode: String?) async throws -> Bool {
        try await updateLeased(
            id: id,
            claim: claim,
            sql: "UPDATE outbox SET state = 'queued', lastErrorCode = ?, leaseOwner = NULL, leaseUntil = NULL",
            arguments: [lastErrorCode]
        )
    }

    package func postpone(id: Int64, claim: OutboxLeaseClaim, lastErrorCode: String, until retryAt: Date) async throws -> Bool {
        try await updateLeased(
            id: id,
            claim: claim,
            sql: """
                UPDATE outbox SET state = 'queued', lastErrorCode = ?, retryAt = ?, serverFailures = serverFailures + 1,
                    leaseOwner = NULL, leaseUntil = NULL
                """,
            arguments: [lastErrorCode, retryAt.storeMilliseconds]
        )
    }

    package func block(id: Int64, claim: OutboxLeaseClaim, reason: String) async throws -> Bool {
        try await updateLeased(
            id: id,
            claim: claim,
            sql: "UPDATE outbox SET state = 'blocked', blockReason = ?, leaseOwner = NULL, leaseUntil = NULL",
            arguments: [reason]
        )
    }

    package func needsReview(id: Int64, claim: OutboxLeaseClaim) async throws -> Bool {
        try await updateLeased(
            id: id, claim: claim,
            sql: "UPDATE outbox SET state = 'needsReview', leaseOwner = NULL, leaseUntil = NULL",
            arguments: []
        )
    }

    package func prepareQuickCreate(id: Int64, claim: OutboxLeaseClaim) async throws -> Bool {
        try await updateLeased(
            id: id, claim: claim, sql: "UPDATE outbox SET quickCreatePrepared = 1", arguments: []
        )
    }

    package func markSending(id: Int64, claim: OutboxLeaseClaim, now: Date, receiptBinding: String) async throws -> Bool {
        try await updateLeased(
            id: id, claim: claim,
            sql: """
                UPDATE outbox SET firstAttemptAt = CASE WHEN receiptBinding IS NULL THEN ? ELSE firstAttemptAt END,
                    receiptBinding = COALESCE(receiptBinding, ?)
                """,
            arguments: [now.storeMilliseconds, receiptBinding]
        )
    }

    package func entries() async throws -> [OutboxRecord] {
        try await writer.read { db in try OutboxRecord.order(Column("id")).fetchAll(db) }
    }

    package func entry(id: Int64) async throws -> OutboxRecord? {
        try await writer.read { db in try OutboxRecord.fetchOne(db, key: id) }
    }

    private func updateLeased(id: Int64, claim: OutboxLeaseClaim, sql: String, arguments: StatementArguments) async throws -> Bool {
        try await writer.write { db in
            guard try claim.fence?.allows(db) != false else { return false }
            try db.execute(
                sql: sql + " WHERE id = ? AND state = 'attempted' AND leaseOwner = ? AND attempts = ?",
                arguments: arguments + [id, claim.owner, claim.attempt]
            )
            return db.changesCount == 1
        }
    }

    static func insert(_ entry: NewOutboxEntry, in db: Database) throws -> OutboxRecord {
        var record = OutboxRecord(entry)
        try record.insert(db)
        return record
    }

    private static func claim(id: Int64, lease: OutboxLease, now: Date, binding: String?,
                              fence: OutboxLeaseClaim.Fence? = nil, in db: Database) throws -> OutboxLeaseClaim? {
        let nowMilliseconds = now.storeMilliseconds
        let attempt = try Int.fetchOne(
            db,
            sql: """
                UPDATE outbox SET state = 'attempted', leaseOwner = ?, leaseUntil = ?,
                    receiptBinding = CASE WHEN firstAttemptAt IS NULL THEN ? ELSE receiptBinding END,
                    firstAttemptAt = COALESCE(firstAttemptAt, ?), attempts = attempts + 1
                WHERE id = ? AND (retryAt IS NULL OR retryAt <= ?)
                    AND (state = 'queued' OR (state = 'attempted' AND leaseUntil < ?))
                RETURNING attempts
                """,
            arguments: [
                lease.owner,
                now.addingTimeInterval(lease.duration).storeMilliseconds,
                binding,
                nowMilliseconds,
                id,
                nowMilliseconds,
                nowMilliseconds,
            ]
        )
        return attempt.map { OutboxLeaseClaim(owner: lease.owner, attempt: $0, fence: fence) }
    }
}
