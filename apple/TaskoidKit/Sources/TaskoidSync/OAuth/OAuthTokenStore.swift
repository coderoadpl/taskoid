import Foundation
import os
import Security
import Synchronization

package protocol OAuthTokenStore: Sendable {
    func load(issuer: URL) throws -> OAuthGrant?
    @discardableResult func save(_ grant: OAuthGrant) throws -> OAuthGrant?
    func updateExisting(_ grant: OAuthGrant) throws
    func delete(issuer: URL) throws
    func delete(issuer: URL, grantID: UUID?) throws
}

package struct KeychainBackend: Sendable {
    package let copy: @Sendable ([String: Any]) -> (OSStatus, Data?)
    package let add: @Sendable ([String: Any]) -> OSStatus
    package let update: @Sendable ([String: Any], [String: Any]) -> OSStatus
    package let delete: @Sendable ([String: Any]) -> OSStatus

    package init(
        copy: @escaping @Sendable ([String: Any]) -> (OSStatus, Data?),
        add: @escaping @Sendable ([String: Any]) -> OSStatus,
        update: @escaping @Sendable ([String: Any], [String: Any]) -> OSStatus,
        delete: @escaping @Sendable ([String: Any]) -> OSStatus
    ) {
        self.copy = copy
        self.add = add
        self.update = update
        self.delete = delete
    }

    package static let system = Self(
        copy: { query in
            var result: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &result)
            return (status, result as? Data)
        },
        add: { SecItemAdd($0 as CFDictionary, nil) },
        update: { SecItemUpdate($0 as CFDictionary, $1 as CFDictionary) },
        delete: { SecItemDelete($0 as CFDictionary) }
    )
}

package struct KeychainOAuthTokenStore: OAuthTokenStore {
    package static let service = "pl.coderoad.taskoid.oauth"
    static let access = Mutex(())
    private static let logger = Logger(subsystem: "pl.coderoad.taskoid", category: "oauth")

    enum AccessEvent { case waiting, acquired, released }

    private let backend: KeychainBackend
    private let observeAccess: (@Sendable (AccessEvent) -> Void)?

    package init(backend: KeychainBackend = .system) {
        self.backend = backend
        observeAccess = nil
    }

    init(backend: KeychainBackend, observeAccess: @escaping @Sendable (AccessEvent) -> Void) {
        self.backend = backend
        self.observeAccess = observeAccess
    }

    private func withAccess<T>(_ body: () throws -> T) rethrows -> T {
        observeAccess?(.waiting)
        defer { observeAccess?(.released) }
        return try Self.access.withLock { _ in
            observeAccess?(.acquired)
            return try body()
        }
    }

    package func load(issuer: URL) throws -> OAuthGrant? {
        try withAccess { try loadGrant(issuer: issuer) }
    }

    @discardableResult
    package func save(_ grant: OAuthGrant) throws -> OAuthGrant? {
        try withAccess {
            let previous = try loadGrant(issuer: grant.endpoints.issuer)
            try write(grant, allowingInsert: true)
            return previous
        }
    }

    package func updateExisting(_ grant: OAuthGrant) throws {
        try withAccess {
            guard let saved = try loadGrant(issuer: grant.endpoints.issuer), saved.id == grant.id else {
                throw OAuthFailure.signInRequired
            }
            try write(grant, allowingInsert: false)
        }
    }

    package func delete(issuer: URL) throws {
        try withAccess { try remove(issuer: issuer) }
    }

    package func delete(issuer: URL, grantID: UUID?) throws {
        try withAccess {
            guard let saved = try loadGrant(issuer: issuer), saved.id == grantID else { return }
            try remove(issuer: issuer)
        }
    }

    private func loadGrant(issuer: URL) throws -> OAuthGrant? {
        var query = Self.item(issuer)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        let (status, data) = backend.copy(query)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data else { throw OAuthFailure.keychain(status) }
        guard let grant = try? JSONDecoder().decode(OAuthGrant.self, from: data), grant.endpoints.issuer == issuer else {
            do { try remove(issuer: issuer) }
            catch { Self.logger.error("The unreadable OAuth Keychain item could not be removed") }
            return nil
        }
        return grant
    }

    private func write(_ grant: OAuthGrant, allowingInsert: Bool) throws {
        let query = Self.item(grant.endpoints.issuer)
        let attributes: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(grant),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = backend.update(query, attributes)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw OAuthFailure.keychain(status) }
        guard allowingInsert else { throw OAuthFailure.signInRequired }
        let added = backend.add(query.merging(attributes) { _, new in new })
        guard added == errSecSuccess else { throw OAuthFailure.keychain(added) }
    }

    private func remove(issuer: URL) throws {
        let status = backend.delete(Self.item(issuer))
        guard status == errSecSuccess || status == errSecItemNotFound else { throw OAuthFailure.keychain(status) }
    }

    static func item(_ issuer: URL) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: issuer.absoluteString,
            kSecAttrSynchronizable as String: false,
        ]
        #if os(iOS)
        query[kSecUseDataProtectionKeychain as String] = true
        #endif
        return query
    }
}
