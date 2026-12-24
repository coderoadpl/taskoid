import Foundation
import TaskoidAPI
import TaskoidStore

package struct WorkspaceComment: Identifiable, Sendable {
    package enum Delivery: Sendable { case confirmed, pending, notSent }

    package static let bodyLimit = 15_000

    package let id: String
    package let clientMutationID: String?
    package let taskID: String
    package private(set) var body: String
    package let createdAt: Date?
    package let isEdited: Bool
    package private(set) var delivery: Delivery
    package private(set) var write: WorkspacePending?
    let etag: String?
    private let authorID: String?
    private let isProtected: Bool
    private var isOwn: Bool

    package var isSent: Bool { etag != nil }

    package var revision: String { "\(id) \(etag ?? "") \(delivery) \(write?.canReplace == true) \(write?.isConflict == true) \(body.hashValue)" }

    package var canModify: Bool { isOwn && !isProtected && write?.canReplace != false }

    package var rejectedBody: String? {
        guard etag != nil, delivery == .notSent else { return nil }
        return write?.proposedCommentBody
    }

    package var isRejectedDeletion: Bool { delivery == .notSent && write?.kind == .deleteComment }

    init(_ record: CommentRecord, clientMutationID: String? = nil) throws {
        let fields = try WireJSON.decode(Fields.self, from: record.json)
        id = record.id
        self.clientMutationID = clientMutationID
        taskID = record.taskId
        body = fields.body
        createdAt = try? DateTranscoding().decode(record.createdAt)
        isEdited = fields.editedAt != nil
        delivery = .confirmed
        etag = "\"\(fields.version)\""
        authorID = fields.authorActorId
        isProtected = fields.kind == "system" || fields.body == WorkspaceTask.hiddenText
        isOwn = false
    }

    init?(_ record: OutboxRecord) {
        guard record.kind == .addComment, case .addComment(let taskID, let comment) = try? SyncCommand(record) else { return nil }
        id = record.clientMutationId
        clientMutationID = record.clientMutationId
        self.taskID = taskID
        body = comment.body
        createdAt = Date(storeMilliseconds: record.createdAt)
        isEdited = false
        delivery = record.isInFlight ? .pending : .notSent
        write = WorkspacePending(record: record)
        etag = nil
        authorID = nil
        isProtected = false
        isOwn = true
    }

    static func applying(_ outbox: [OutboxRecord], to confirmed: [WorkspaceComment], actorID: String?) -> [WorkspaceComment] {
        var writes: [String: OutboxRecord] = [:]
        for row in outbox where row.kind == .updateComment || row.kind == .deleteComment {
            guard let id = WorkspacePending(record: row).entityID else { continue }
            writes[id] = row
        }
        return confirmed.compactMap { comment in
            var comment = comment
            comment.isOwn = actorID != nil && comment.authorID == actorID
            guard let row = writes[comment.id] else { return comment }
            let write = WorkspacePending(record: row)
            comment.write = write
            comment.delivery = row.isInFlight ? .pending : .notSent
            guard row.isInFlight else { return comment }
            guard row.kind == .updateComment else { return nil }
            if write.ifMatch == comment.etag, let body = write.proposedCommentBody { comment.body = body }
            return comment
        }
    }

    private struct Fields: Decodable {
        let body: String
        let kind: String?
        let authorActorId: String?
        let editedAt: String?
        let version: Int
    }
}
