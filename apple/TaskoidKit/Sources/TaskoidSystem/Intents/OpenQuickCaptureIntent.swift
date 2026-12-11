import AppIntents
import Foundation

public enum QuickCaptureTarget: String, AppEnum {
    case quickCapture

    public static let typeDisplayRepresentation: TypeDisplayRepresentation = "Taskoid Capture"
    public static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [.quickCapture: "Quick Capture"]
}

public struct QuickCaptureOpener: Sendable {
    let open: @MainActor @Sendable (URL) async -> Bool

    public init(_ open: @escaping @MainActor @Sendable (URL) async -> Bool) { self.open = open }
}

public struct OpenQuickCaptureIntent: OpenIntent {
    public static let title: LocalizedStringResource = "Open Quick Capture"
    public static let supportedModes: IntentModes = .foreground(.immediate)
    public static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    @available(iOS 27.0, macOS 27.0, *)
    public static let allowedExecutionTargets: IntentExecutionTargets = .main

    @Parameter(title: "Destination", default: .quickCapture) public var target: QuickCaptureTarget
    @Dependency(default: QuickCaptureOpener { _ in false }) private var opener: QuickCaptureOpener

    public init() {}

    init(opener: QuickCaptureOpener) { self.opener = opener }

    public func perform() async throws -> some IntentResult {
        guard let url = DeepLink.add(.init()).url, await opener.open(url) else { throw DeepLinkError.route }
        return .result()
    }
}
