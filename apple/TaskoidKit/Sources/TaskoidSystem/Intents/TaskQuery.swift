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
                try identifiers.compactMap { id in
                    guard let scoped = ScopedEntityID(id), scoped.key == key,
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
                try transaction.searchTasks(matching: string, normalProjectsOnly: true).compactMap { task in
                    guard DeepLink.task(task.id).url != nil else { return nil }
                    return TaskEntity(key: key, taskID: task.id, title: task.title)
                }
            }) ?? []
        }.value
    }

    public func url(for entity: TaskEntity) async throws -> URL? {
        guard let id = ScopedEntityID(entity.id),
              try await entities(for: [entity.id]).first != nil else { return nil }
        return DeepLink.task(id.resource).url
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
