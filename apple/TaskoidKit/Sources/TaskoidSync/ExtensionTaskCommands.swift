import Foundation
import TaskoidStore

package enum ExtensionTaskCommands {
    package enum Refusal: Error { case openSubtasks }

    @discardableResult
    package static func create(title: String, in store: ActiveExtensionStore, now: Date = .now) throws -> OutboxRecord {
        let entry = try SyncCommand.createTask(.init(title: title)).entry(createdAt: now, mutationID: UUID())
        return try store.write { try $0.enqueue(entry) }
    }

    @discardableResult
    package static func complete(id: String, storeKey: StoreKey, in store: ActiveExtensionStore,
                                 now: Date = .now) throws -> OutboxRecord {
        try store.write(expectedKey: storeKey) { transaction in
            guard let record = try transaction.normalTask(id: id) else { throw SyncError.invalidCommand }
            let task = try WorkspaceTask(record)
            guard ["backlog", "unstarted", "started"].contains(task.category) else { throw SyncError.invalidCommand }
            guard try !transaction.hasPendingConditionalWrite(id: id) else { throw SyncError.busy }
            guard try !transaction.hasOpenSubtasks(of: id) else { throw Refusal.openSubtasks }
            let entry = try SyncCommand.completeTask(id: id, ifMatch: task.etag, body: .init())
                .entry(createdAt: now, mutationID: UUID())
            let row = try transaction.enqueue(entry)
            try transaction.setMeta(.projectionRevision, UUID().uuidString)
            _ = try transaction.rebuildTaskWidgets()
            return row
        }
    }
}
