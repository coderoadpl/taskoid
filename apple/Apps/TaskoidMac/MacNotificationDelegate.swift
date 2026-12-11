import Foundation
import TaskoidSystem
import UserNotifications

@MainActor
final class MacNotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    private let handler: @MainActor (ReminderNotificationResponse) async -> Void

    init(handler: @escaping @MainActor (ReminderNotificationResponse) async -> Void) {
        self.handler = handler
    }

    func install(isHostedTest: Bool, register: (Set<UNNotificationCategory>, MacNotificationDelegate) -> Void = { categories, delegate in
        let center = UNUserNotificationCenter.current()
        center.setNotificationCategories(categories)
        center.delegate = delegate
    }) {
        guard !isHostedTest else { return }
        register([ReminderNotificationCategory.make()], self)
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            didReceive response: UNNotificationResponse) async {
        let event = ReminderNotificationResponse(actionIdentifier: response.actionIdentifier, request: response.notification.request)
        await receive(event)
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    func receive(_ response: ReminderNotificationResponse) async {
        await handler(response)
    }
}
