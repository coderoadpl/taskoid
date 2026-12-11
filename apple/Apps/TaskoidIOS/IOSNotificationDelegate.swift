import TaskoidFeatures
import TaskoidSystem
import UIKit
import UserNotifications

@MainActor
final class IOSNotificationDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    static func isHostedTest(environment: [String: String] = ProcessInfo.processInfo.environment) -> Bool {
        environment["TASKOID_IOS_TEST_HOST"] == "1" || environment["XCTestConfigurationFilePath"] != nil ||
            environment["TASKOID_IOS_PORTFOLIO_FIXTURE"] != nil || environment["TASKOID_IOS_WORKSPACE_FIXTURE"] != nil
    }

    lazy var navigation = Self.makeNavigation()
    private let storeActivity = IOSStoreActivity()
    private lazy var backgroundRefresh = BackgroundRefreshCoordinator(
        scheduler: IOSBackgroundRefreshScheduler(activity: storeActivity),
        sync: IOSBackgroundRefreshRunner { [weak self] in
            try await self?.navigation.workspace.refreshIfConnected() ?? false
        }
    )

    func sceneDidChange(inBackground: Bool) {
        storeActivity.updateScene(inBackground: inBackground)
        if inBackground, !Self.isHostedTest() { backgroundRefresh.didEnterBackground() }
    }

    private static func makeNavigation() -> IOSWorkspaceNavigation {
        let group = Bundle.main.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String
        let appGroup = group.flatMap { $0.isEmpty ? nil : $0 }
        let reloadGate = TaskoidWidgetReloadGate(appGroup: appGroup)
        return IOSWorkspaceNavigation(workspace: MacWorkspaceModel(appGroup: appGroup, localReminders: !isHostedTest(),
                                                                   widgetsChanged: { await reloadGate.reloadIfChanged() }))
    }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        if !Self.isHostedTest() {
            registerQuickCaptureIntent()
            backgroundRefresh.register()
            let center = UNUserNotificationCenter.current()
            center.setNotificationCategories([ReminderNotificationCategory.make()])
            center.delegate = self
        }
        return true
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

    private func receive(_ response: ReminderNotificationResponse) async {
        let navigation = navigation
        await navigation.workspace.receiveReminderResponse(response, route: { url in
            await navigation.receive(url)?.value
        }, openLink: { url in
            UIApplication.shared.open(url) { success in
                if !success { navigation.showReminderLinkError() }
            }
            return true
        })
    }
}
