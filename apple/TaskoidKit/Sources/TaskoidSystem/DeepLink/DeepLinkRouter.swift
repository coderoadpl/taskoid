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
        case connectWorkspace, unavailable, formOpen
    }

    public private(set) var notice: Notice?
    @ObservationIgnored private var navigation: Task<Void, Never>?

    public init() {}

    @discardableResult
    public func receive(_ url: URL, navigate: @escaping @MainActor (DeepLink) async throws -> Void) -> Task<Void, Never>? {
        guard let link = try? DeepLinkParser.parse(url) else {
            notice = Notice(message: String(localized: "This Taskoid link is invalid."))
            return nil
        }
        cancelNavigation()
        notice = nil
        let task = Task { [weak self] in
            do {
                try Task.checkCancellation()
                try await navigate(link)
            } catch is CancellationError {
            } catch {
                guard !Task.isCancelled else { return }
                let message = switch error {
                case NavigationError.connectWorkspace: String(localized: "Connect to a workspace to open this Taskoid link.")
                case NavigationError.formOpen: String(localized: "Finish or close the open form before opening another link.")
                default: String(localized: "This item is not available in the active workspace.")
                }
                self?.notice = Notice(message: message)
            }
        }
        navigation = task
        return task
    }

    public func cancelNavigation() {
        navigation?.cancel()
        navigation = nil
    }

    package func showNotice(_ message: String) {
        notice = Notice(message: message)
    }

    public func dismiss(_ notice: Notice) {
        if self.notice?.id == notice.id { self.notice = nil }
    }
}
