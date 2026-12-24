import Foundation
import TaskoidAPI
import TaskoidStore

extension WorkspaceRepository {
    package func save(_ draft: ProjectDraft, over project: WorkspaceProject?, replacing item: WorkspacePending? = nil) async throws {
        guard let project else {
            let body = try draft.createRequest()
            try requireKind(.createProject, of: item)
            return try await engine.submit(replacing: item?.record) { _ in .createProject(body) }
        }
        try requireKind(.updateProject, of: item)
        try await engine.submit(for: project.id, replacing: item?.record) { transaction in
            guard let record = try transaction.project(id: project.id) else { throw SyncError.superseded }
            let current = try WorkspaceProject(record)
            guard current.etag == project.etag else { throw SyncError.superseded }
            return try draft.updateRequest(for: current).map { .updateProject(id: current.id, ifMatch: current.etag, body: $0) }
        }
    }

    package func save(_ draft: EpicDraft, over epic: WorkspaceEpic?, replacing item: WorkspacePending? = nil) async throws {
        guard let epic else {
            let body = try draft.createRequest()
            try requireKind(.createEpic, of: item)
            return try await engine.submit(replacing: item?.record) { _ in .createEpic(body) }
        }
        try requireKind(.updateEpic, of: item)
        try await engine.submit(for: epic.id, replacing: item?.record) { transaction in
            let current = try currentEpic(epic, in: transaction)
            return try draft.updateRequest(for: current).map { .updateEpic(id: current.id, ifMatch: current.etag, body: $0) }
        }
    }

    package func move(_ epic: WorkspaceEpic, by transition: EpicTransition, replacing item: WorkspacePending? = nil) async throws {
        try requireKind(.transitionEpic, of: item)
        try await engine.submit(for: epic.id, replacing: item?.record) { transaction in
            let current = try currentEpic(epic, in: transaction)
            guard current.actions.contains(transition.action) else { throw SyncError.superseded }
            return .transitionEpic(id: current.id, ifMatch: current.etag, transition)
        }
    }

    package func edit(_ comment: WorkspaceComment, body: String) async throws {
        let body = try validatedText(body, maximum: WorkspaceComment.bodyLimit)
        guard comment.canModify, !body.contains("\0") else { throw SyncError.invalidCommand }
        guard comment.etag != nil else {
            return try await engine.submit(replacing: comment.write?.record) { _ in
                .addComment(id: comment.taskID, body: .init(body: body))
            }
        }
        try await engine.submit(for: comment.id, replacing: comment.write?.record) { transaction in
            let current = try currentComment(comment, in: transaction)
            return current.body == body ? nil : .updateComment(id: comment.id, ifMatch: current.etag, body: .init(body: body))
        }
    }

    package func delete(_ comment: WorkspaceComment) async throws {
        guard comment.canModify else { throw SyncError.invalidCommand }
        guard comment.etag != nil else {
            return try await engine.submit(replacing: comment.write?.record) { _ in nil }
        }
        try await engine.submit(for: comment.id, replacing: comment.write?.record) { transaction in
            .deleteComment(id: comment.id, ifMatch: try currentComment(comment, in: transaction).etag)
        }
    }

    private func requireKind(_ kind: OutboxKind, of item: WorkspacePending?) throws {
        guard let item else { return }
        guard item.kind == kind else { throw SyncError.invalidCommand }
    }
}

private func currentEpic(_ epic: WorkspaceEpic, in transaction: StoreTransaction) throws -> WorkspaceEpic {
    guard let record = try transaction.epic(id: epic.id) else { throw SyncError.superseded }
    let current = try WorkspaceEpic(record)
    guard current.etag == epic.etag else { throw SyncError.superseded }
    return current
}

private func currentComment(_ comment: WorkspaceComment, in transaction: StoreTransaction) throws -> (body: String, etag: String) {
    guard let record = try transaction.comment(id: comment.id) else { throw SyncError.superseded }
    let current = try WorkspaceComment(record)
    guard let etag = current.etag, etag == comment.etag else { throw SyncError.superseded }
    return (current.body, etag)
}
