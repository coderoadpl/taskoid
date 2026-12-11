import AppIntents
import Foundation
import TaskoidStore

public struct TaskQuery: EntityStringQuery {
    private let store: ActiveExtensionStore?

    public init() { self.init(store: .taskoidAppGroup) }

    init(store: ActiveExtensionStore?) { self.store = store }

    public func entities(for identifiers: [String]) async throws -> [TaskEntity] {
        guard let store else { return [] }
        return await Task.detached {
            (try? store.read { key, transaction in
                let completed = try transaction.pendingCompletionIDs()
                return try identifiers.compactMap { id in
                    guard let scoped = ScopedEntityID(id), scoped.key == key, !completed.contains(scoped.resource),
                          DeepLink.task(scoped.resource).url != nil,
                          let task = try transaction.normalTask(id: scoped.resource) else { return nil }
                    return TaskEntity(key: key, taskID: task.id, title: task.title)
                }
            }) ?? []
        }.value
    }

    public func entities(matching string: String) async throws -> [TaskEntity] {
        guard let store, string.utf16.prefix(501).count <= 500 else { return [] }
        return await Task.detached {
            (try? store.read { key, transaction in
                let completed = try transaction.pendingCompletionIDs()
                let matches = try transaction.searchTasks(matching: string, limit: 50 + completed.count, normalProjectsOnly: true)
                return Array(matches.lazy.compactMap { task -> TaskEntity? in
                    guard !completed.contains(task.id), DeepLink.task(task.id).url != nil else { return nil }
                    return TaskEntity(key: key, taskID: task.id, title: task.title)
                }.prefix(50))
            }) ?? []
        }.value
    }

    public func url(for entity: TaskEntity) async throws -> URL? {
        guard let store, let id = ScopedEntityID(entity.id) else { return nil }
        let visible = await Task.detached {
            (try? store.read { key, transaction in
                guard key == id.key else { return false }
                return try transaction.normalTask(id: id.resource) != nil
            }) == true
        }.value
        guard visible, store.activeStore.current == id.key else { return nil }
        return DeepLink.scopedTask(id.resource, storeKey: id.key.rawValue).url
    }
}

extension ActiveExtensionStore {
    static var taskoidAppGroup: Self? {
        Self(appGroup: Bundle.main.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String)
    }
}

enum TaskIntentFailure: LocalizedError {
    case unavailable, invalidTitle, invalidTask

    var errorDescription: String? {
        switch self {
        case .unavailable: "Open Taskoid and connect a workspace first."
        case .invalidTitle: "Enter a task title up to 500 characters long."
        case .invalidTask: "This task is not available in the active workspace."
        }
    }
}
