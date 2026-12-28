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

    @discardableResult
    package func save(_ grant: OAuthGrant) throws -> OAuthGrant? {
        try save(grant, requiringExisting: false)
    }

    package func updateExisting(_ grant: OAuthGrant) throws {
        _ = try save(grant, requiringExisting: true)
    }

    private func save(_ grant: OAuthGrant, requiringExisting: Bool) throws -> OAuthGrant? {
        try state.withLock { state in
            switch state {
            case .staged(let saved):
                if requiringExisting, saved == nil { throw OAuthFailure.signInRequired }
                var stamped = grant
                stamped.id = grantID
                state = .staged(stamped)
                return saved
            case .live:
                try keychain.updateExisting(grant)
                return nil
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

    package func delete(issuer: URL, grantID: UUID?) throws {
        try state.withLock { state in
            switch state {
            case .staged(let saved):
                // The staging handle stamps the grant before it is committed.
                guard let saved, saved.endpoints.issuer == issuer, saved.id == (grantID ?? self.grantID) else { return }
                state = .staged(nil)
            case .live: try keychain.delete(issuer: issuer, grantID: grantID)
            case .ended: break
            }
        }
    }

    package func authorizer(for connection: WorkspaceConnection) -> (any TaskoidBearerAuthorizer)? {
        guard connection.authorization == .oauth else { return nil }
        return ConnectionAuthorizer(credentials: self, connection: connection)
    }

    fileprivate func restoredSession(for connection: WorkspaceConnection) throws -> OAuthSession {
        let issuer = try HTTPSyncTransport.origin(connection.origin.absoluteString)
        return try session.withLock { session in
            guard state.withLock({ if case .ended = $0 { false } else { true } }) else { throw OAuthFailure.signInRequired }
            if let session {
                guard session.issuer == issuer, session.grantID == connection.grantID else { throw OAuthFailure.signInRequired }
                return session
            }
            let restored: OAuthSession?
            do {
                restored = try OAuthSession.restore(origin: issuer, grantID: connection.grantID, store: self, http: http)
            } catch {
                Self.logger.error("OAuth grant could not be read from the Keychain")
                throw SyncError.credentialsUnavailable
            }
            guard let restored else { throw OAuthFailure.signInRequired }
            session = restored
            return restored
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
            let replaced = try keychain.save(staged)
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
            defer { state = .ended }
            guard case .staged(let staged) = state else { return nil }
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

private struct ConnectionAuthorizer: TaskoidBearerAuthorizer {
    let credentials: ConnectionCredentials
    let connection: WorkspaceConnection

    func accessToken() async throws -> String {
        try await credentials.restoredSession(for: connection).accessToken()
    }

    func refreshAccessToken(rejected: String) async throws -> String {
        try await credentials.restoredSession(for: connection).refreshAccessToken(rejected: rejected)
    }
}
