import Foundation
import Testing
import UserNotifications
@testable import Taskoid

@MainActor
struct MacNotificationTests {
    @Test func startupRegistersTheCategoryAndDelegateOnlyOutsideTestHosts() async throws {
        var received: [String] = []
        let delegate = MacNotificationDelegate { received.append($0.actionIdentifier) }
        #expect(MacQuickAddShortcut.isHostedTest)
        delegate.install(isHostedTest: MacQuickAddShortcut.isHostedTest) { _, _ in
            Issue.record("Hosted tests must not register with the OS notification center")
        }

        var categories: Set<UNNotificationCategory> = []
        var installed: MacNotificationDelegate?
        delegate.install(isHostedTest: false) { categories = $0; installed = $1 }
        let category = try #require(categories.first)
        #expect(categories.count == 1 && category.identifier == "taskoid.reminder")
        #expect(category.actions.map(\.identifier) == ["taskoid.action.openThread", "taskoid.action.snooze15m"])
        #expect(category.actions.map(\.title) == ["Open thread", "Snooze 15 min"])
        #expect(installed === delegate)

        let content = UNMutableNotificationContent()
        content.categoryIdentifier = category.identifier
        let request = UNNotificationRequest(identifier: "reminder", content: content, trigger: nil)
        let actions = [UNNotificationDefaultActionIdentifier] + category.actions.map(\.identifier)
        for action in actions { await installed?.receive(.init(actionIdentifier: action, request: request)) }
        #expect(received == actions)
    }
}
