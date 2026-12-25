import Foundation
import os
import Synchronization

package final class ConnectionCredentials: OAuthTokenStore {
    private enum State {
        case staged(OAuthGrant?), live, ended
    }

    private static let logger = Logger(subsystem: "pl.coderoad.taskoid", category: "oauth")

    private let state: Mutex<State>
    private let keychain: any OAuthTokenStore
    private let http: OAuthHTTP

    private init(_ state: State, keychain: any OAuthTokenStore, http: OAuthHTTP) {
        self.state = Mutex(state)
        self.keychain = keychain
        self.http = http
    }

    package static func staged(keychain: any OAuthTokenStore = KeychainOAuthTokenStore(), http: OAuthHTTP = .live()) -> ConnectionCredentials {
        ConnectionCredentials(.staged(nil), keychain: keychain, http: http)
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
            case .staged: state = .staged(grant)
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

    package func commit() throws -> OAuthGrant? {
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
    }

    package func discard() async {
        let staged = state.withLock { state -> OAuthGrant? in
            guard case .staged(let staged) = state else { return nil }
            state = .ended
            return staged
        }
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
