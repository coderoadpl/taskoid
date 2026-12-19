import Foundation
import TaskoidAPI

package struct SignInOptions: Equatable, Sendable {
    package enum Policy: Equatable, Sendable {
        case open, togetherOnly
    }

    package static let dormant = Self(policy: .open, together: false)

    package let policy: Policy
    package let together: Bool

    package init(policy: Policy, together: Bool) {
        self.policy = policy
        self.together = together
    }

    init(_ config: TaskoidSignInConfig) {
        self.init(policy: config.policy == .open ? .open : .togetherOnly, together: config.together)
    }

    package func browserSignInURL(origin: URL) throws -> URL? {
        guard together else { return nil }
        let pinned = try HTTPSyncTransport.origin(origin.absoluteString)
        guard var parts = URLComponents(url: pinned, resolvingAgainstBaseURL: false) else { throw SyncError.invalidOrigin }
        parts.path = "/login"
        guard let url = parts.url, url.scheme == pinned.scheme, url.host() == pinned.host(), url.port == pinned.port,
              url.query == nil, url.fragment == nil, url.user == nil, url.password == nil else { throw SyncError.invalidOrigin }
        return url
    }

    package static func discover(_ origin: URL, session: URLSession? = nil) async throws -> Self {
        let pinned = try HTTPSyncTransport.origin(origin.absoluteString)
        let config = try await HTTPSyncTransport.normalized {
            try await TaskoidAuthConfig.fetch(origin: pinned, session: session ?? HTTPSyncTransport.session())
        }
        return .init(config.signIn)
    }
}
