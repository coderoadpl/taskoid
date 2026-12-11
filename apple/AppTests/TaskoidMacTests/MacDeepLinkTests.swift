import Foundation
import Testing
@testable import Taskoid

@MainActor
struct MacDeepLinkTests {
    @Test func appRegistersTaskoidURLSchemeAndEmbedsWidgetExtension() throws {
        let schemes = try #require(Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]])
        #expect(schemes.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] } == ["taskoid"])
        let plugIns = try #require(Bundle.main.builtInPlugInsURL)
        let widget = try #require(Bundle(url: plugIns.appending(path: "TaskoidWidgets.appex")))
        let declaration = try #require(widget.object(forInfoDictionaryKey: "NSExtension") as? [String: String])
        #expect(declaration["NSExtensionPointIdentifier"] == "com.apple.widgetkit-extension")
    }

    @Test func rootURLHandlerPrefillsTheComposerAndRejectsForbiddenQueries() async throws {
        let suite = "TaskoidMacDeepLinkTests.\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let root = MacRootView(defaults: defaults)
        let add = try #require(URL(string: "taskoid://add?title=Draft%20from%20a%20link&project=APP&due=2026-12-11"))
        await root.receiveURL(add)
        let capture = try #require(root.workspace.linkedCapture)
        #expect(capture.fields.title == "Draft from a link")
        #expect(capture.fields.project == "APP")
        #expect(capture.fields.due == "2026-12-11")
        #expect(root.workspace.deepLinkRouter.notice == nil)

        let invalid = try #require(URL(string: "taskoid://task/APP-1?url=redacted"))
        await root.receiveURL(invalid)
        #expect(root.workspace.deepLinkRouter.notice?.message == "This Taskoid link is invalid.")
        #expect(root.workspace.linkedCapture?.id == capture.id)
    }
}
