import Foundation
import os
import TaskoidAPI

package actor OAuthSession: TaskoidBearerAuthorizer {
    static let refreshLeeway: TimeInterval = 30
    private static let logger = Logger(subsystem: "pl.coderoad.taskoid", category: "oauth")

    package nonisolated let issuer: URL
    nonisolated let grantID: UUID?
    private let store: any OAuthTokenStore
    private let client: OAuthTokenClient
    private let now: @Sendable () -> Date
    private var grant: OAuthGrant?
    private var needsSave = false
    private var refreshing: Task<OAuthGrant, any Error>?

    package init(grant: OAuthGrant, store: any OAuthTokenStore, http: OAuthHTTP = .live(), now: @escaping @Sendable () -> Date = { .now }) {
        issuer = grant.endpoints.issuer
        grantID = grant.id
        self.grant = grant
        self.store = store
        self.now = now
        client = OAuthTokenClient(endpoints: grant.endpoints, http: http, now: now)
    }

    package static func restore(
        origin: URL, grantID: UUID? = nil, store: any OAuthTokenStore = KeychainOAuthTokenStore(), http: OAuthHTTP = .live(),
        now: @escaping @Sendable () -> Date = { .now }
    ) throws -> OAuthSession? {
        let issuer = try HTTPSyncTransport.origin(origin.absoluteString)
        guard let grant = try store.load(issuer: issuer) else { return nil }
        guard grant.id == grantID else {
            logger.error("The stored OAuth grant belongs to another sign-in")
            return nil
        }
        return OAuthSession(grant: grant, store: store, http: http, now: now)
    }

    package static func signIn(
        endpoints: OAuthEndpoints,
        authenticate: @Sendable (URL) async throws -> URL,
        store: any OAuthTokenStore = KeychainOAuthTokenStore(),
        http: OAuthHTTP = .live(),
        now: @escaping @Sendable () -> Date = { .now }
    ) async throws -> OAuthSession {
        let request = try OAuthAuthorizationRequest(endpoints: endpoints)
        let callback = try await authenticate(request.url)
        let code = try request.code(fromCallback: callback)
        let client = OAuthTokenClient(endpoints: endpoints, http: http, now: now)
        let grant = try await client.exchange(code: code, pkce: request.pkce)
        do {
            try store.save(grant)
        } catch {
            try? await client.revoke(grant.refreshToken)
            throw error
        }
        return OAuthSession(grant: grant, store: store, http: http, now: now)
    }

    package static func signOut(origin: URL, grantID: UUID? = nil, store: any OAuthTokenStore = KeychainOAuthTokenStore(),
                                http: OAuthHTTP = .live()) async {
        do {
            guard let session = try restore(origin: origin, grantID: grantID, store: store, http: http) else { return }
            await session.signOut()
        } catch {
            if let issuer = try? HTTPSyncTransport.origin(origin.absoluteString) { try? store.delete(issuer: issuer) }
            logger.error("OAuth sign-out could not read the stored grant")
        }
    }

    package var isSignedIn: Bool { grant != nil }

    package func accessToken() async throws -> String {
        guard let grant else { throw OAuthFailure.signInRequired }
        if grant.expiresAt.timeIntervalSince(now()) > Self.refreshLeeway {
            persistIfNeeded()
            return grant.accessToken
        }
        return try await refresh(rejected: grant.accessToken).accessToken
    }

    package func refreshAccessToken(rejected: String) async throws -> String {
        try await refresh(rejected: rejected).accessToken
    }

    package func signOut() async {
        refreshing?.cancel()
        refreshing = nil
        let revoked = grant
        grant = nil
        needsSave = false
        wipe()
        if let revoked {
            do {
                try await client.revoke(revoked.refreshToken)
            } catch {
                Self.logger.notice("OAuth revocation did not reach the server; the local grant is removed")
            }
        }
    }

    private func refresh(rejected: String) async throws -> OAuthGrant {
        if let refreshing { return try await refreshing.value }
        guard let current = grant else { throw OAuthFailure.signInRequired }
        persistIfNeeded()
        guard current.accessToken == rejected else { return current }
        let task = Task { try await self.rotate(current) }
        refreshing = task
        defer { if refreshing == task { refreshing = nil } }
        return try await task.value
    }

    private func rotate(_ current: OAuthGrant) async throws -> OAuthGrant {
        let rotated: OAuthGrant
        do {
            rotated = try await client.refresh(current)
        } catch OAuthFailure.signInRequired {
            if grant == current {
                grant = nil
                needsSave = false
                wipe()
            }
            throw OAuthFailure.signInRequired
        }
        guard grant == current else { throw OAuthFailure.signInRequired }
        grant = rotated
        needsSave = true
        persistIfNeeded()
        return rotated
    }

    private func persistIfNeeded() {
        guard needsSave, let grant else { return }
        do {
            try store.updateExisting(grant)
            needsSave = false
        } catch OAuthFailure.signInRequired {
            needsSave = false
            Self.logger.error("OAuth refresh save was refused; the rotated grant stays in memory")
        } catch {
            Self.logger.error("OAuth refresh could not update the Keychain; the rotated grant stays in memory")
        }
    }

    private func wipe() {
        do {
            try store.delete(issuer: issuer)
        } catch {
            Self.logger.error("OAuth sign-out could not remove the Keychain grant")
        }
    }
}
