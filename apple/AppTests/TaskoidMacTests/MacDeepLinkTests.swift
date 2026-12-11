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
        #expect(widget.bundleIdentifier == Bundle.main.bundleIdentifier.map { "\($0).widgets" })
        #expect(widget.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String == Bundle.main.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String)
        #expect(widget.executableURL.map { FileManager.default.isExecutableFile(atPath: $0.path()) } == true)
    }

    @Test func rootURLHandlerDoesNotReplaceTheOpenConnectionForm() async throws {
        let suite = "TaskoidMacDeepLinkTests.\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let root = MacRootView(defaults: defaults)
        let add = try #require(URL(string: "taskoid://add?title=Draft%20from%20a%20link&project=APP&due=2026-12-11"))
        await root.receiveURL(add)?.value
        #expect(root.workspace.linkedCapture == nil)
        #expect(root.workspace.deepLinkRouter.notice?.message == "Finish or close the open form before opening another link.")
    }

    @Test func invalidURLDoesNotCancelActiveNavigation() async throws {
        let suite = "TaskoidMacDeepLinkTests.\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let root = MacRootView(defaults: defaults)
        let router = root.workspace.deepLinkRouter
        let valid = try #require(URL(string: "taskoid://task/APP-1"))
        let invalid = try #require(URL(string: "taskoid://task/APP-1?url=redacted"))
        let entered = AsyncStream<Void>.makeStream()
        let resume = AsyncStream<Void>.makeStream()
        defer { resume.continuation.finish() }
        var completed = false
        let active = try #require(router.receive(valid) { _ in
            entered.continuation.finish()
            for await _ in resume.stream { break }
            try Task.checkCancellation()
            completed = true
        })
        for await _ in entered.stream { }
        #expect(root.receiveURL(invalid) == nil)
        #expect(router.notice?.message == "This Taskoid link is invalid.")
        resume.continuation.finish()
        await active.value
        #expect(!active.isCancelled && completed)
    }
}
