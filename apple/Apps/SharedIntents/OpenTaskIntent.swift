import AppIntents
import Foundation
import TaskoidSystem
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

struct OpenTaskIntent: OpenIntent {
    static let title: LocalizedStringResource = "Open Task"
    static let supportedModes: IntentModes = .foreground(.immediate)
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    static var parameterSummary: some ParameterSummary { Summary("Open \(\.$target)") }

    @Parameter(title: "Task") var target: TaskEntity

    @MainActor func perform() async throws -> some IntentResult {
        guard let url = try await TaskQuery().url(for: target) else { throw DeepLinkError.identifier }
        #if os(iOS)
        let opened = await UIApplication.shared.open(url)
        #elseif os(macOS)
        let opened = NSWorkspace.shared.open(url)
        #endif
        guard opened else { throw DeepLinkError.route }
        return .result()
    }
}
