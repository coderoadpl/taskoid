import Foundation
@testable import TaskoidFeatures
import Testing
import UIKit
@testable import Taskoid
@testable import TaskoidSystem

@MainActor
struct IOSRootViewTests {
    private static let appDataTypes = ["UserID", "DeviceID", "OtherUserContent"].map { "NSPrivacyCollectedDataType\($0)" }

    @Test func appRegistersTaskoidURLScheme() throws {
        let types = try #require(Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]])
        #expect(types.contains { ($0["CFBundleURLSchemes"] as? [String]) == ["taskoid"] })
    }

    @Test func appDeclaresBackgroundRefreshTask() {
        #expect(Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String] == ["pl.coderoad.taskoid.refresh"])
        #expect(Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String] == ["fetch"])
    }

    @Test func appEmbedsWidgetKitExtensionWithSameAppGroup() throws {
        let plugins = try #require(Bundle.main.builtInPlugInsURL)
        let widget = try #require(Bundle(url: plugins.appending(path: "TaskoidIOSWidgets.appex")))
        let declaration = try #require(widget.object(forInfoDictionaryKey: "NSExtension") as? [String: String])
        #expect(declaration["NSExtensionPointIdentifier"] == "com.apple.widgetkit-extension")
        #expect(widget.bundleIdentifier == Bundle.main.bundleIdentifier.map { "\($0).widgets" })
        #expect(widget.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String == Bundle.main.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String)
        #expect(widget.executableURL.map { FileManager.default.isExecutableFile(atPath: $0.path()) } == true)
    }

    @Test func appEmbedsShareExtensionWithScopedActivationRules() throws {
        let plugins = try #require(Bundle.main.builtInPlugInsURL)
        let share = try #require(Bundle(url: plugins.appending(path: "TaskoidShare.appex")))
        let extensionInfo = try #require(share.object(forInfoDictionaryKey: "NSExtension") as? [String: Any])
        #expect(extensionInfo["NSExtensionPointIdentifier"] as? String == "com.apple.share-services")
        #expect(extensionInfo["NSExtensionPrincipalClass"] as? String == "TaskoidShare.ShareViewController")
        let attributes = try #require(extensionInfo["NSExtensionAttributes"] as? [String: Any])
        let rules = try #require(attributes["NSExtensionActivationRule"] as? [String: Any])
        #expect(rules["NSExtensionActivationSupportsWebURLWithMaxCount"] as? Int == 1)
        #expect(rules["NSExtensionActivationSupportsText"] as? Bool == true)
        #expect(rules.count == 2)
        #expect(share.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String == Bundle.main.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String)
    }

    @Test func everyBundleShipsItsPrivacyManifest() throws {
        let plugins = try #require(Bundle.main.builtInPlugInsURL)
        let expected = [Bundle.main.bundleURL: ["CA92.1", "1C8F.1"]].merging(
            ["TaskoidIOSWidgets", "TaskoidShare"].map { (plugins.appending(path: "\($0).appex"), ["1C8F.1"]) }, uniquingKeysWith: { first, _ in first })
        for (url, reasons) in expected {
            let bundle = try #require(Bundle(url: url))
            let manifest = try #require(bundle.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"), "\(url.lastPathComponent)")
            let contents = try #require(PropertyListSerialization.propertyList(from: Data(contentsOf: manifest), format: nil) as? [String: Any])
            #expect(contents["NSPrivacyTracking"] as? Bool == false)
            let collected = try #require(contents["NSPrivacyCollectedDataTypes"] as? [[String: Any]])
            #expect(collected.compactMap { $0["NSPrivacyCollectedDataType"] as? String } == (url == Bundle.main.bundleURL ? Self.appDataTypes : []))
            for type in collected {
                #expect(type["NSPrivacyCollectedDataTypeLinked"] as? Bool == true)
                #expect(type["NSPrivacyCollectedDataTypeTracking"] as? Bool == false)
                #expect(type["NSPrivacyCollectedDataTypePurposes"] as? [String] == ["NSPrivacyCollectedDataTypePurposeAppFunctionality"])
            }
            let version = try #require(bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String)
            #expect(version == Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String && !version.contains("$"))
            let accessed = try #require(contents["NSPrivacyAccessedAPITypes"] as? [[String: Any]])
            #expect(accessed.map { $0["NSPrivacyAccessedAPIType"] as? String } == ["NSPrivacyAccessedAPICategoryUserDefaults"])
            #expect(accessed.first?["NSPrivacyAccessedAPITypeReasons"] as? [String] == reasons)
        }
    }

    @Test func appDeclaresOnlyExemptEncryption() {
        #expect(Bundle.main.object(forInfoDictionaryKey: "ITSAppUsesNonExemptEncryption") as? Bool == false)
    }

    @Test func appDeclaresItsIcon() throws {
        let icons = try #require(Bundle.main.object(forInfoDictionaryKey: "CFBundleIcons") as? [String: Any])
        let primary = try #require(icons["CFBundlePrimaryIcon"] as? [String: Any])
        #expect(primary["CFBundleIconName"] as? String == "AppIcon")
    }

    @Test func hostedAndFixtureLaunchesDisableTheNotificationDelegate() {
        #expect(!IOSNotificationDelegate.isHostedTest(environment: [:]))
        #expect(IOSNotificationDelegate.isHostedTest(environment: ["TASKOID_IOS_TEST_HOST": "1"]))
        #expect(IOSNotificationDelegate.isHostedTest(environment: ["TASKOID_IOS_PORTFOLIO_FIXTURE": "online"]))
        #expect(IOSNotificationDelegate.isHostedTest(environment: ["TASKOID_IOS_WORKSPACE_FIXTURE": "offline"]))
        #expect(IOSNotificationDelegate.isHostedTest(environment: ["XCTestConfigurationFilePath": "fixture"]))
    }

    @Test func firstLaunchSelectsPortfolioAndShowsOnboarding() throws {
        let suite = "taskoid-ios-root-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let root = IOSRootView(workspace: MacWorkspaceModel(defaults: defaults))
        #expect(root.selectedTab == .portfolio)
        #expect(root.showsOnboarding)
    }

    @Test func signedOutWorkspaceSkipsBackgroundSync() async throws {
        let suite = "taskoid-ios-refresh-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = MacWorkspaceModel(defaults: defaults)
        #expect(try await !workspace.refreshIfConnected())
    }

    @Test func refusedBackgroundTimeExpiresTheSyncAtOnceAndReleasesTheStore() {
        var released: [UIBackgroundTaskIdentifier] = []
        let activity = IOSStoreActivity(backgroundTime: .init(begin: { _ in .invalid }, end: { released.append($0) }))
        var expirations = 0
        let end = activity.syncActivity.begin { expirations += 1 }
        #expect(expirations == 1)
        #expect(activity.refreshCount == 0)
        end()
        #expect(activity.refreshCount == 0)
        #expect(released.isEmpty)
    }

    @Test func grantedBackgroundTimeHoldsTheStoreUntilTheSyncEndsOrExpires() {
        let granted = UIBackgroundTaskIdentifier(rawValue: 7)
        var released: [UIBackgroundTaskIdentifier] = []
        var expire: SyncActivity.End?
        let activity = IOSStoreActivity(backgroundTime: .init(begin: { expire = $0; return granted }, end: { released.append($0) }))
        var expirations = 0
        let finish = activity.syncActivity.begin { expirations += 1 }
        #expect(activity.refreshCount == 1 && expirations == 0)
        finish()
        #expect(activity.refreshCount == 0 && released == [granted])
        let finishExpired = activity.syncActivity.begin { expirations += 1 }
        expire?()
        #expect(expirations == 1 && activity.refreshCount == 0)
        finishExpired()
        #expect(activity.refreshCount == 0)
        #expect(released == [granted, granted])
    }

    @Test func quickCaptureIntentRoutesDirectlyToTheAppDraft() async throws {
        let suite = "taskoid-ios-intent-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = MacWorkspaceModel(defaults: defaults)
        let navigation = IOSWorkspaceNavigation(workspace: workspace)
        let opener = quickCaptureOpener { url in
            #expect(url.absoluteString == "taskoid://add")
            return navigation.receive(url)
        }
        _ = try await OpenQuickCaptureIntent(opener: opener).perform()
        #expect(workspace.linkedCapture?.fields == .init())
        #expect(workspace.tasks == nil)
        #expect(defaults.persistentDomain(forName: suite)?.isEmpty != false)
    }

    @Test func addLinkOnFirstLaunchKeepsAnUnsavedDraft() async throws {
        let suite = "taskoid-ios-root-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let workspace = MacWorkspaceModel(defaults: defaults)
        let root = IOSRootView(workspace: workspace)
        #expect(root.showsOnboarding)
        await root.receiveURL(try #require(URL(string: "taskoid://add?title=Test")))?.value
        let draft = try #require(workspace.linkedCapture)
        #expect(draft.fields.title == "Test")
        #expect(workspace.tasks == nil)
        await root.receiveURL(try #require(URL(string: "taskoid://add?title=Other")))?.value
        #expect(workspace.linkedCapture?.id == draft.id)
    }

    @Test func connectedRootRoutesTabsAndEpicAndInvalidLinkDoesNotDismissIt() async throws {
        let workspace = try await MacWorkspaceModel.iosPortfolioTestFixture(offline: false)
        let root = IOSRootView(workspace: workspace)
        #expect(!root.showsOnboarding)
        await root.receiveURL(try #require(URL(string: "taskoid://view/overview")))?.value
        #expect(root.selectedTab == .overview)
        await root.receiveURL(try #require(URL(string: "taskoid://epic/\(MacWorkspaceModel.portfolioFixtureEpicID)")))?.value
        #expect(root.selectedTab == .portfolio)
        #expect(workspace.portfolio?.showsInspector == true)
        #expect(try root.receiveURL(#require(URL(string: "taskoid://epic/invalid"))) == nil)
        #expect(workspace.deepLinkRouter.notice?.message == "This Taskoid link is invalid.")
        #expect(workspace.portfolio?.showsInspector == true)
        await root.receiveURL(try #require(URL(string: "taskoid://view/inbox")))?.value
        #expect(root.selectedTab == .inbox)
        #expect(workspace.portfolio?.showsInspector == false)
    }
}
