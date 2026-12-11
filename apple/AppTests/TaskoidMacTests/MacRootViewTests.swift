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
