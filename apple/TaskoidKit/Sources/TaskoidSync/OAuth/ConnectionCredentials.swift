import Foundation
import os
import Synchronization
import TaskoidAPI

package final class ConnectionCredentials: OAuthTokenStore {
    private enum State {
        case staged(OAuthGrant?), live, ended
    }

    private static let logger = Logger(subsystem: "pl.coderoad.taskoid", category: "oauth")

    package let grantID: UUID?
    private let state: Mutex<State>
    private let session = Mutex<OAuthSession?>(nil)
    private let keychain: any OAuthTokenStore
    private let http: OAuthHTTP

    private init(_ state: State, grantID: UUID? = nil, keychain: any OAuthTokenStore, http: OAuthHTTP) {
        self.state = Mutex(state)
        self.grantID = grantID
        self.keychain = keychain
        self.http = http
    }

    package static func staged(keychain: any OAuthTokenStore = KeychainOAuthTokenStore(), http: OAuthHTTP = .live()) -> ConnectionCredentials {
        ConnectionCredentials(.staged(nil), grantID: UUID(), keychain: keychain, http: http)
    }

    package static func live(keychain: any OAuthTokenStore = KeychainOAuthTokenStore(), http: OAuthHTTP = .live()) -> ConnectionCredentials {
        ConnectionCredentials(.live, keychain: keychain, http: http)
    }

    package static func ended() -> ConnectionCredentials {
        ConnectionCredentials(.ended, keychain: KeychainOAuthTokenStore(), http: .live())
    }

    package func load(issuer: URL) throws -> OAuthGrant? {
        try state.withLock { state in
            switch state {
            case .staged(let grant): grant?.endpoints.issuer == issuer ? grant : nil
            case .live: try keychain.load(issuer: issuer)
            case .ended: nil
            }
        }
    }

    package func save(_ grant: OAuthGrant) throws {
        try state.withLock { state in
            switch state {
            case .staged:
                var stamped = grant
                stamped.id = grantID
                state = .staged(stamped)
            case .live: try keychain.save(grant)
            case .ended: throw OAuthFailure.signInRequired
            }
        }
    }

    package func delete(issuer: URL) throws {
        try state.withLock { state in
            switch state {
            case .staged: state = .staged(nil)
            case .live: try keychain.delete(issuer: issuer)
            case .ended: break
            }
        }
    }

    package func authorizer(for connection: WorkspaceConnection) -> (any TaskoidBearerAuthorizer)? {
        guard connection.authorization == .oauth else { return nil }
        return session.withLock { session in
            if let session { return session }
            do {
                session = try OAuthSession.restore(origin: connection.origin, grantID: connection.grantID, store: self, http: http)
            } catch {
                Self.logger.error("OAuth grant could not be read from the Keychain")
            }
            return session ?? MissingOAuthGrant()
        }
    }

    package func commit(replacing outgoing: ConnectionCredentials? = nil) throws -> OAuthGrant? {
        guard let outgoing else { return try commitStaged() }
        let replaced = try outgoing.state.withLock { state in
            let replaced = try commitStaged()
            state = .ended
            return replaced
        }
        outgoing.end()
        return replaced
    }

    private func commitStaged() throws -> OAuthGrant? {
        try state.withLock { state in
            guard case .staged(let staged) = state else { return nil }
            guard let staged else { throw OAuthFailure.signInRequired }
            let replaced = try keychain.load(issuer: staged.endpoints.issuer)
            try keychain.save(staged)
            state = .live
            return replaced
        }
    }

    package func end() {
        state.withLock { $0 = .ended }
        session.withLock { $0 = nil }
    }

    package func discard() async {
        let staged = state.withLock { state -> OAuthGrant? in
            guard case .staged(let staged) = state else { return nil }
            state = .ended
            return staged
        }
        session.withLock { $0 = nil }
        if let staged { await revoke(staged) }
    }

    package func revoke(_ grant: OAuthGrant) async {
        do {
            try await OAuthTokenClient(endpoints: grant.endpoints, http: http).revoke(grant.refreshToken)
        } catch {
            Self.logger.notice("OAuth revocation did not reach the server")
        }
    }
}
