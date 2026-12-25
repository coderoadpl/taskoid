import AppIntents
import Foundation
import TaskoidStore

public struct TaskQuery: EntityStringQuery {
    private let store: ActiveExtensionStore?

    public init() { self.init(store: .taskoidAppGroup) }

    init(store: ActiveExtensionStore?) { self.store = store }

    public func entities(for identifiers: [String]) async throws -> [TaskEntity] {
        try await read { key, transaction in
            let completed = try transaction.pendingCompletionIDs()
            return try identifiers.compactMap { id in
                guard let scoped = ScopedEntityID(id), scoped.key == key, !completed.contains(scoped.resource),
                      DeepLink.task(scoped.resource).url != nil,
                      let task = try transaction.normalTask(id: scoped.resource) else { return nil }
                return TaskEntity(key: key, taskID: task.id, title: task.title)
            }
        }
    }

    public func entities(matching string: String) async throws -> [TaskEntity] {
        guard string.utf16.prefix(501).count <= 500 else { return [] }
        return try await read { key, transaction in
            let completed = try transaction.pendingCompletionIDs()
            let matches = try transaction.searchTasks(matching: string, limit: 50 + completed.count, normalProjectsOnly: true)
            return Array(matches.lazy.compactMap { task -> TaskEntity? in
                guard !completed.contains(task.id), DeepLink.task(task.id).url != nil else { return nil }
                return TaskEntity(key: key, taskID: task.id, title: task.title)
            }.prefix(50))
        }
    }

    public func url(for entity: TaskEntity) async throws -> URL? {
        guard let store, let id = ScopedEntityID(entity.id) else { return nil }
        let visible: Bool
        do {
            visible = try await read { key, transaction in
                guard key == id.key else { return false }
                return try transaction.normalTask(id: id.resource) != nil
            }
        } catch TaskIntentFailure.unavailable {
            return nil
        }
        guard visible, store.activeStore.current == id.key else { return nil }
        return DeepLink.scopedTask(id.resource, storeKey: id.key.rawValue).url
    }

    private func read<T: Sendable>(_ body: @escaping @Sendable (StoreKey, StoreTransaction) throws -> T) async throws -> T {
        guard let store else { throw TaskIntentFailure.unavailable }
        do {
            return try await Task.detached { try store.read(body) }.value
        } catch ExtensionCaptureWriter.Failure.workspaceUnavailable {
            throw TaskIntentFailure.unavailable
        } catch {
            throw TaskIntentFailure.storeUnreadable
        }
    }
}

extension ActiveExtensionStore {
    static var taskoidAppGroup: Self? {
        Self(appGroup: Bundle.main.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String)
    }
}

enum TaskIntentFailure: LocalizedError, CustomLocalizedStringResourceConvertible {
    case unavailable, storeUnreadable, invalidTitle, invalidTask, openSubtasks

    var localizedStringResource: LocalizedStringResource {
        switch self {
        case .unavailable: "Open Taskoid and connect a workspace first."
        case .storeUnreadable: "Taskoid could not read its tasks. Open Taskoid and try again."
        case .invalidTitle: "Enter a task title up to 500 characters long."
        case .invalidTask: "This task is not available in the active workspace."
        case .openSubtasks: "Finish the open subtasks before completing this task."
        }
    }

    var errorDescription: String? { String(localized: localizedStringResource) }
}
