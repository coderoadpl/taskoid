import CryptoKit
import Foundation
import UserNotifications

package struct ReminderMetadata: Equatable, Sendable {
    package let fireAtEpoch: Double
    package let contentHash: String
    package let url: String
}

extension ScheduledReminder {
    package var metadata: ReminderMetadata {
        let titleHash = SHA256.hash(data: Data(content.title.utf8)).map { String(format: "%02x", $0) }.joined()
        return .init(fireAtEpoch: fireAt.timeIntervalSince1970.rounded(.up), contentHash: titleHash, url: content.url)
    }
}

package struct PendingNotification: Equatable, Sendable {
    package let identifier: String
    package let metadata: ReminderMetadata?

    package init(identifier: String, metadata: ReminderMetadata? = nil) {
        self.identifier = identifier
        self.metadata = metadata
    }
}

package protocol NotificationCenterClient: Sendable {
    func authorizationStatus() async -> UNAuthorizationStatus
    func requestAuthorization() async throws -> Bool
    func pendingNotificationRequests() async -> [PendingNotification]
    func add(_ reminder: ScheduledReminder) async throws
    func removePendingNotificationRequests(withIdentifiers identifiers: [String]) async
    func removeDeliveredReminders(withPrefixes prefixes: [String]) async
}

extension NotificationCenterClient {
    package func removeReminders(withPrefixes prefixes: [String]) async {
        let identifiers = await pendingNotificationRequests().map(\.identifier)
        await removePending(identifiers.filter { identifier in prefixes.contains(where: identifier.hasPrefix) })
        await removeDeliveredReminders(withPrefixes: prefixes)
    }

    func removePending(_ identifiers: [String]) async {
        guard !identifiers.isEmpty else { return }
        await removePendingNotificationRequests(withIdentifiers: identifiers.sorted())
    }
}

@MainActor
package struct UserNotificationCenterClient: NotificationCenterClient {
    private let center: UNUserNotificationCenter

    package init(center: UNUserNotificationCenter = .current()) {
        self.center = center
    }

    package func authorizationStatus() async -> UNAuthorizationStatus {
        await withCheckedContinuation { continuation in
            center.getNotificationSettings { @Sendable settings in
                continuation.resume(returning: settings.authorizationStatus)
            }
        }
    }

    package func requestAuthorization() async throws -> Bool {
        try await withCheckedThrowingContinuation { continuation in
            center.requestAuthorization(options: [.alert, .sound]) { @Sendable granted, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: granted) }
            }
        }
    }

    package func pendingNotificationRequests() async -> [PendingNotification] {
        await withCheckedContinuation { continuation in
            center.getPendingNotificationRequests { @Sendable requests in
                continuation.resume(returning: requests.map(Self.pendingNotification))
            }
        }
    }

    package func add(_ reminder: ScheduledReminder) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            center.add(Self.request(for: reminder)) { @Sendable error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
        }
    }

    package func removePendingNotificationRequests(withIdentifiers identifiers: [String]) async {
        center.removePendingNotificationRequests(withIdentifiers: identifiers)
    }

    package func removeDeliveredReminders(withPrefixes prefixes: [String]) async {
        let identifiers: [String] = await withCheckedContinuation { continuation in
            center.getDeliveredNotifications { @Sendable notifications in
                continuation.resume(returning: notifications.map(\.request.identifier).filter { identifier in
                    prefixes.contains(where: identifier.hasPrefix)
                })
            }
        }
        if !identifiers.isEmpty { center.removeDeliveredNotifications(withIdentifiers: identifiers) }
    }

    nonisolated static func request(for reminder: ScheduledReminder) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = reminder.content.title
        content.sound = .default
        let metadata = reminder.metadata
        content.categoryIdentifier = ReminderNotificationCategory.identifier
        var info = reminder.payload.userInfo
        info["url"] = metadata.url
        info["fireAtEpoch"] = metadata.fireAtEpoch
        info["contentHash"] = metadata.contentHash
        content.userInfo = info
        let trigger = UNCalendarNotificationTrigger(dateMatching: reminder.content.dateComponents, repeats: false)
        return UNNotificationRequest(identifier: reminder.identifier, content: content, trigger: trigger)
    }

    nonisolated static func pendingNotification(_ request: UNNotificationRequest) -> PendingNotification {
        let userInfo = request.content.userInfo
        guard ReminderNotificationPayload(request) != nil,
              let trigger = request.trigger as? UNCalendarNotificationTrigger, !trigger.repeats,
              let url = userInfo["url"] as? String, let fireAtEpoch = userInfo["fireAtEpoch"] as? Double,
              let contentHash = userInfo["contentHash"] as? String else { return .init(identifier: request.identifier) }
        return .init(identifier: request.identifier, metadata: .init(fireAtEpoch: fireAtEpoch, contentHash: contentHash, url: url))
    }
}

package actor InMemoryNotificationCenterClient: NotificationCenterClient {
    private struct AddFailure: Error {}

    private var status: UNAuthorizationStatus
    private let grantsAuthorization: Bool
    private let failingIdentifiers: Set<String>
    private var pending: [String: PendingNotification]
    package private(set) var authorizationRequests = 0
    package private(set) var additions: [ScheduledReminder] = []
    package private(set) var removals: [[String]] = []
    package private(set) var delivered: [String] = []
    package private(set) var deliveredPurges = 0

    package init(status: UNAuthorizationStatus = .notDetermined, grantsAuthorization: Bool = true,
                 pending: [PendingNotification] = [], failingIdentifiers: Set<String> = []) {
        self.status = status
        self.grantsAuthorization = grantsAuthorization
        self.failingIdentifiers = failingIdentifiers
        self.pending = Dictionary(pending.map { ($0.identifier, $0) }, uniquingKeysWith: { _, latest in latest })
    }

    package func authorizationStatus() -> UNAuthorizationStatus { status }

    package func requestAuthorization() -> Bool {
        authorizationRequests += 1
        status = grantsAuthorization ? .authorized : .denied
        return grantsAuthorization
    }

    package func pendingNotificationRequests() -> [PendingNotification] {
        pending.values.sorted { $0.identifier < $1.identifier }
    }

    package func add(_ reminder: ScheduledReminder) throws {
        guard !failingIdentifiers.contains(reminder.identifier) else { throw AddFailure() }
        additions.append(reminder)
        pending[reminder.identifier] = .init(identifier: reminder.identifier, metadata: reminder.metadata)
    }

    package func deliver(_ reminder: ScheduledReminder) {
        pending.removeValue(forKey: reminder.identifier)
        delivered.append(reminder.identifier)
    }

    package func removeDeliveredReminders(withPrefixes prefixes: [String]) {
        deliveredPurges += 1
        delivered.removeAll { identifier in prefixes.contains(where: identifier.hasPrefix) }
    }

    package func removePendingNotificationRequests(withIdentifiers identifiers: [String]) {
        removals.append(identifiers)
        for identifier in identifiers { pending.removeValue(forKey: identifier) }
    }
}
