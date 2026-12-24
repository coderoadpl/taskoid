import Foundation
import TaskoidStore
import UserNotifications

public enum ReminderNotificationCategory {
    public static let identifier = "taskoid.reminder"
    public static let openThread = "taskoid.action.openThread"
    public static let snooze = "taskoid.action.snooze15m"

    public static func make() -> UNNotificationCategory {
        UNNotificationCategory(identifier: identifier, actions: [
            UNNotificationAction(identifier: openThread, title: String(localized: "Open thread"), options: [.foreground]),
            UNNotificationAction(identifier: snooze, title: String(localized: "Snooze 15 min"), options: []),
        ], intentIdentifiers: [])
    }
}

public struct ReminderNotificationResponse: Sendable {
    public let actionIdentifier: String
    let payload: ReminderNotificationPayload?

    public init(actionIdentifier: String, request: UNNotificationRequest) {
        self.actionIdentifier = actionIdentifier
        payload = ReminderNotificationPayload(request)
    }
}

package struct ReminderNotificationPayload: Equatable, Sendable {
    package let taskID: String
    package let storeKey: StoreKey
    package let isRedacted: Bool

    package init(taskID: String, storeKey: StoreKey, isRedacted: Bool) {
        self.taskID = taskID
        self.storeKey = storeKey
        self.isRedacted = isRedacted
    }

    var userInfo: [String: Any] {
        ["taskId": taskID, "storeKeyHash": storeKey.rawValue, "isSensitive": isRedacted]
    }

    init?(_ request: UNNotificationRequest) {
        let info = request.content.userInfo
        guard request.content.categoryIdentifier == ReminderNotificationCategory.identifier,
              let taskID = info["taskId"] as? String,
              let hash = info["storeKeyHash"] as? String, let key = StoreKey(rawValue: hash),
              let isRedacted = info["isSensitive"] as? Bool else { return nil }
        let namespace = ReminderNamespace(storeKey: key)
        guard request.identifier == namespace.reminderPrefix + taskID ||
              request.identifier == namespace.snoozePrefix + taskID else { return nil }
        self.init(taskID: taskID, storeKey: key, isRedacted: isRedacted)
    }
}
