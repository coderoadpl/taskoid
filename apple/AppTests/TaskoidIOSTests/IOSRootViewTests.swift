import Foundation
import TaskoidFeatures
import Testing
@testable import Taskoid

@MainActor
struct IOSRootViewTests {
    @Test func appRegistersTaskoidURLScheme() throws {
        let types = try #require(Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]])
        #expect(types.contains { ($0["CFBundleURLSchemes"] as? [String]) == ["taskoid"] })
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
