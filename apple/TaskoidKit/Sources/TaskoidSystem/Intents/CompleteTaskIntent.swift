import AppIntents
import Foundation
import TaskoidStore
import TaskoidSync
import WidgetKit

public struct CompleteTaskIntent: AppIntent {
    public static let title: LocalizedStringResource = "Complete Task"
    public static let openAppWhenRun = false
    public static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    public static var parameterSummary: some ParameterSummary { Summary("Complete \(\.$task)") }

    @Parameter(title: "Task") public var task: TaskEntity

    public init() {}

    init(task: TaskEntity) { self.task = task }

    public func perform() async throws -> some IntentResult {
        try await complete(in: .taskoidAppGroup) { kind in
            WidgetCenter.shared.reloadTimelines(ofKind: kind.identifier)
        }
        return .result()
    }

    func complete(in store: ActiveExtensionStore?, reload: @escaping @Sendable (TaskoidWidgetKind) -> Void) async throws {
        guard let store else { throw TaskIntentFailure.unavailable }
        guard let id = ScopedEntityID(task.id), DeepLink.task(id.resource).url != nil else { throw TaskIntentFailure.invalidTask }
        try await Task.detached(priority: .userInitiated) {
            let history = WidgetReloadHistory(directory: store.location.storesDirectory)
            try await history.withLock {
                let kinds = TaskoidWidgetKind.taskCompletionKinds
                try history.invalidate(kinds)
                _ = try ExtensionTaskCommands.complete(id: id.resource, storeKey: id.key, in: store)
                for kind in kinds { reload(kind) }
            }
        }.value
    }
}
