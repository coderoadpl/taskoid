import Foundation
import TaskoidStore
import TaskoidSync
import UserNotifications

@MainActor
package struct NotificationResponder {
    private let storeKey: StoreKey
    private let isCurrent: @MainActor @Sendable () -> Bool
    private let route: @MainActor (URL) async -> Void
    private let loadWorkLogAction: @MainActor (String) async throws -> EpicWorkLog.Action?
    private let actions: WorkLogActions
    private let scheduler: ReminderScheduler
    private let showNotice: @MainActor (String) -> Void

    package init(storeKey: StoreKey, isCurrent: @escaping @MainActor @Sendable () -> Bool,
                 route: @escaping @MainActor (URL) async -> Void,
                 loadWorkLogAction: @escaping @MainActor (String) async throws -> EpicWorkLog.Action?,
                 actions: WorkLogActions, scheduler: ReminderScheduler, showNotice: @escaping @MainActor (String) -> Void) {
        self.storeKey = storeKey
        self.isCurrent = isCurrent
        self.route = route
        self.loadWorkLogAction = loadWorkLogAction
        self.actions = actions
        self.scheduler = scheduler
        self.showNotice = showNotice
    }

    package func respond(to response: ReminderNotificationResponse) async {
        guard isCurrent(), let payload = response.payload, payload.storeKey == storeKey,
              let url = DeepLink.task(payload.taskID).url else { return }
        switch response.actionIdentifier {
        case UNNotificationDefaultActionIdentifier:
            await route(url)
        case ReminderNotificationCategory.openThread:
            await openThread(taskID: payload.taskID)
        case ReminderNotificationCategory.snooze:
            do { try await scheduler.snooze(payload, isCurrent: isCurrent) }
            catch {
                if isCurrent() { showNotice(String(localized: "This reminder could not be snoozed. Check that the task is still available.")) }
            }
        default:
            break
        }
    }

    private func openThread(taskID: String) async {
        do {
            let action = try await loadWorkLogAction(taskID)
            guard isCurrent(), !Task.isCancelled else { return }
            if let action {
                if !actions.perform(action) { showNotice(String(localized: "The WorkLog thread could not be opened or copied.")) }
            } else {
                showNotice(String(localized: "This task has no WorkLog thread to open."))
            }
        } catch is CancellationError {
        } catch {
            guard isCurrent(), !Task.isCancelled else { return }
            switch error as? SyncError {
            case .network, .problem(.unavailable):
                showNotice(String(localized: "No WorkLog is cached for this task. Connect to the workspace to open its thread."))
            default:
                showNotice(String(localized: "This task’s WorkLog is not available in the active workspace."))
            }
        }
    }
}
