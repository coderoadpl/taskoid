import AppKit
import SwiftUI
import Testing
@testable import Taskoid

@MainActor
@Test func macShellMountsOnPortfolioAndPromptsForAnUnconfiguredWorkspace() throws {
    let suite = "TaskoidMacTests.\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let root = MacRootView(defaults: defaults)
    let host = NSHostingController(rootView: root)
    let window = NSWindow(contentViewController: host)
    window.setContentSize(NSSize(width: 1250, height: 760))
    window.contentView?.layoutSubtreeIfNeeded()
    defer { window.close() }

    #expect(host.rootView.initialDestination == .portfolio)
    #expect(host.rootView.requiresOnboarding)
    #expect(host.view.fittingSize.width >= 850)
}

@Test func macBundlesShipTheirPrivacyManifests() throws {
    let plugins = try #require(Bundle.main.builtInPlugInsURL)
    let expected = [Bundle.main.bundleURL: ["CA92.1", "1C8F.1"]].merging(
        ["TaskoidWidgets"].map { (plugins.appending(path: "\($0).appex"), ["1C8F.1"]) }, uniquingKeysWith: { first, _ in first })
    for (url, reasons) in expected {
        let bundle = try #require(Bundle(url: url))
        let manifest = try #require(bundle.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"), "\(url.lastPathComponent)")
        let contents = try #require(PropertyListSerialization.propertyList(from: Data(contentsOf: manifest), format: nil) as? [String: Any])
        #expect(contents["NSPrivacyTracking"] as? Bool == false)
        let accessed = try #require(contents["NSPrivacyAccessedAPITypes"] as? [[String: Any]])
        #expect(accessed.map { $0["NSPrivacyAccessedAPIType"] as? String } == ["NSPrivacyAccessedAPICategoryUserDefaults"])
        #expect(accessed.first?["NSPrivacyAccessedAPITypeReasons"] as? [String] == reasons)
    }
}

@Test func macAppDeclaresItsIcon() throws {
    #expect(Bundle.main.object(forInfoDictionaryKey: "CFBundleIconName") as? String == "AppIcon")
}
