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

    private static let appGroup = (Bundle.main.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String).flatMap { $0.isEmpty ? nil : $0 }
    private static let reloadGate = TaskoidWidgetReloadGate(appGroup: appGroup)
    private static let storeActivity = IOSStoreActivity()
    private static let navigationForApp = makeNavigation()

    private static func makeNavigation() -> IOSWorkspaceNavigation {
        let gate = reloadGate
        return IOSWorkspaceNavigation(workspace: MacWorkspaceModel(
            appGroup: appGroup, localReminders: !isHostedTest(),
            backgroundRefreshInvalidated: { cancelPendingRefresh() },
            syncActivity: storeActivity.syncActivity,
            widgetsInvalidated: { await gate.forceReloadAll() },
            widgetsChanged: { await gate.reloadIfChanged() }
        ))
    }

    private static let backgroundRefresh = BackgroundRefreshCoordinator(
        scheduler: IOSBackgroundRefreshScheduler(activity: storeActivity),
        sync: IOSBackgroundRefreshRunner(connected: {
            try await navigationForApp.workspace.isConnectedForBackgroundRefresh()
        }, run: {
            try await navigationForApp.workspace.refreshIfConnected()
        })
    )

    private static func cancelPendingRefresh() { backgroundRefresh.cancelPending() }

    var navigation: IOSWorkspaceNavigation { Self.navigationForApp }

    static func receiveQuickCapture(_ url: URL) -> Task<Void, Never>? { navigationForApp.receive(url) }

    func sceneDidChange(inBackground: Bool, active: Bool) {
        let checkSchedule = inBackground && !Self.isHostedTest()
        if checkSchedule { Self.storeActivity.beginRefresh() }
        Self.storeActivity.updateScene(inBackground: inBackground)
        guard !Self.isHostedTest() else { return }
        navigation.workspace.setQuickAddForegroundActive(active)
        if inBackground { navigation.workspace.flushPendingChanges() }
        if checkSchedule {
            Task {
                defer { Self.storeActivity.endRefresh() }
                await Self.backgroundRefresh.didEnterBackground()
            }
        }
    }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        if !Self.isHostedTest() {
            Self.backgroundRefresh.register()
            if Self.appGroup != nil { Task { await Self.reloadGate.reloadIfChanged() } }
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
