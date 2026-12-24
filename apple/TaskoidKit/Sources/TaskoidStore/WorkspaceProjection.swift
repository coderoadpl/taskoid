import Foundation
import GRDB

package struct WorkspaceProjection: Sendable {
    package let projects: [ProjectRecord]
    package let statuses: [StatusRecord]
    package let sections: [SectionRecord]
    package let labels: [LabelRecord]
    package let epics: [EpicRecord]
    package let tasks: [TaskRecord]
    package let comments: [CommentRecord]
    package let outbox: [OutboxRecord]
    package let actorID: String?
    package let accessEpoch: String?
    package let accessRevoked: Bool
    package let hasSnapshot: Bool
}

extension GRDBTaskoidStore {
    package func workspaceProjection() async throws -> WorkspaceProjection {
        try await pool.read { db in try StoreTransaction(db: db).workspaceProjection() }
    }
}

extension StoreTransaction {
    package func workspaceProjection() throws -> WorkspaceProjection {
        let revoked = try meta(.accessRevoked) != nil
        return try WorkspaceProjection(
            projects: revoked ? [] : ProjectRecord.order(Column("name"), Column("id")).fetchAll(db),
            statuses: revoked ? [] : StatusRecord.order(Column("rank"), Column("id")).fetchAll(db),
            sections: revoked ? [] : SectionRecord.order(Column("rank"), Column("id")).fetchAll(db),
            labels: revoked ? [] : LabelRecord.order(Column("name"), Column("id")).fetchAll(db),
            epics: revoked ? [] : EpicRecord.order(Column("rank"), Column("id")).fetchAll(db),
            tasks: revoked ? [] : tasks(),
            comments: revoked ? [] : CommentRecord.order(Column("createdAt"), Column("id")).fetchAll(db),
            outbox: OutboxRecord.order(Column("id")).fetchAll(db),
            actorID: meta(.actorId), accessEpoch: meta(.accessEpoch), accessRevoked: revoked,
            hasSnapshot: meta(.cursorSeq) != nil
        )
    }

    package func discardUnsynced(_ expected: OutboxRecord) throws -> Bool {
        guard let id = expected.id, let current = try OutboxRecord.fetchOne(db, key: id),
              current.clientMutationId == expected.clientMutationId, current.state == expected.state,
              current.attempts == expected.attempts, current.leaseOwner == nil,
              current.state == .blocked || current.state == .needsReview || current.state == .queued else { return false }
        return try OutboxRecord.deleteOne(db, key: id)
    }
}
