import Foundation
import UserNotifications

package struct PendingNotification: Equatable, Sendable {
    package let identifier: String
    package let content: ReminderContent?

    package init(identifier: String, content: ReminderContent? = nil) {
        self.identifier = identifier
        self.content = content
    }
}

package protocol NotificationCenterClient: Sendable {
    func authorizationStatus() async -> UNAuthorizationStatus
    func requestAuthorization() async throws -> Bool
    func pendingNotificationRequests() async -> [PendingNotification]
    func add(_ reminder: ScheduledReminder) async throws
    func removePendingNotificationRequests(withIdentifiers identifiers: [String]) async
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

    nonisolated static func request(for reminder: ScheduledReminder) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = reminder.content.title
        content.sound = .default
        content.userInfo = ["url": reminder.content.url]
        let trigger = UNCalendarNotificationTrigger(dateMatching: reminder.content.dateComponents, repeats: false)
        return UNNotificationRequest(identifier: reminder.identifier, content: content, trigger: trigger)
    }

    nonisolated static func pendingNotification(_ request: UNNotificationRequest) -> PendingNotification {
        guard let trigger = request.trigger as? UNCalendarNotificationTrigger, !trigger.repeats,
              let url = request.content.userInfo["url"] as? String else { return .init(identifier: request.identifier) }
        return .init(identifier: request.identifier,
                     content: .init(title: request.content.title, dateComponents: trigger.dateComponents, url: url))
    }
}

package actor InMemoryNotificationCenterClient: NotificationCenterClient {
    private var status: UNAuthorizationStatus
    private let grantsAuthorization: Bool
    private var pending: [String: PendingNotification]
    package private(set) var authorizationRequests = 0
    package private(set) var additions: [ScheduledReminder] = []
    package private(set) var removals: [[String]] = []

    package init(status: UNAuthorizationStatus = .notDetermined, grantsAuthorization: Bool = true,
                 pending: [PendingNotification] = []) {
        self.status = status
        self.grantsAuthorization = grantsAuthorization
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

    package func add(_ reminder: ScheduledReminder) {
        additions.append(reminder)
        pending[reminder.identifier] = .init(identifier: reminder.identifier, content: reminder.content)
    }

    package func removePendingNotificationRequests(withIdentifiers identifiers: [String]) {
        removals.append(identifiers)
        for identifier in identifiers { pending.removeValue(forKey: identifier) }
    }
}
