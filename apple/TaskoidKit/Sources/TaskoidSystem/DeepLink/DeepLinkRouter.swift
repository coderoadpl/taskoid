import Foundation
import Observation

@MainActor
@Observable
public final class DeepLinkRouter {
    public struct Notice: Identifiable, Equatable, Sendable {
        public let id = UUID()
        public let message: String
    }

    public enum NavigationError: Error {
        case connectWorkspace, unavailable
    }

    public private(set) var notice: Notice?

    public init() {}

    public func open(_ url: URL, navigate: @MainActor (DeepLink) async throws -> Void) async {
        guard !Task.isCancelled else { return }
        do {
            let link = try DeepLinkParser.parse(url)
            notice = nil
            try await navigate(link)
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled else { return }
            let message = switch error {
            case is DeepLinkError: "This Taskoid link is invalid."
            case NavigationError.connectWorkspace: "Connect to a workspace to open this Taskoid link."
            default: "This item is not available in the active workspace."
            }
            notice = Notice(message: message)
        }
    }

    public func dismiss(_ notice: Notice) {
        if self.notice?.id == notice.id { self.notice = nil }
    }
}
