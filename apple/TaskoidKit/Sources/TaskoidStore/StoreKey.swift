import CryptoKit
import Foundation

package struct StoreIdentity: Hashable, Sendable {
    package let origin: String
    package let principalId: String
    package let workspaceId: String

    package init(origin: String, principalId: String, workspaceId: String) {
        self.origin = origin
        self.principalId = principalId
        self.workspaceId = workspaceId
    }

    package var key: StoreKey {
        StoreKey(identity: self)
    }
}

package struct StoreKey: Hashable, Sendable, RawRepresentable, CustomStringConvertible {
    package let rawValue: String

    package init?(rawValue: String) {
        let isHexDigest = rawValue.count == 64 && rawValue.allSatisfy { $0.isHexDigit && !$0.isUppercase }
        guard isHexDigest else { return nil }
        self.rawValue = rawValue
    }

    package init(identity: StoreIdentity) {
        let material = "\(identity.origin)|\(identity.principalId)|\(identity.workspaceId)"
        rawValue = SHA256.hash(data: Data(material.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    package var description: String { rawValue }
}

package struct ActiveStoreKey: Sendable {
    package static let defaultsKey = "activeStoreKey"

    private let suiteName: String

    package init(suiteName: String) {
        self.suiteName = suiteName
    }

    private var defaults: UserDefaults? {
        UserDefaults(suiteName: suiteName)
    }

    package var current: StoreKey? {
        defaults?.string(forKey: Self.defaultsKey).flatMap(StoreKey.init(rawValue:))
    }

    package func activate(_ key: StoreKey) {
        defaults?.set(key.rawValue, forKey: Self.defaultsKey)
    }

    package func clear() {
        defaults?.removeObject(forKey: Self.defaultsKey)
    }
}
