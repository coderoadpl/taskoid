import Foundation
import os
import TaskoidStore
import TaskoidSync
import UserNotifications

package struct ReminderSchedulingError: Error {
    package let failures: [String: any Error]
}

package actor ReminderScheduler {
    private enum Change: Sendable {
        case reconcile, snapshotCommitted, purge
        case snooze(ReminderNotificationPayload, @MainActor @Sendable () -> Bool, fireAt: Date)
    }

    private struct SnoozeUnavailable: Error {}

    private let store: any TaskoidStore
    private let namespace: ReminderNamespace
    private let center: any NotificationCenterClient
    private let now: @Sendable () -> Date
    private let logger = Logger(subsystem: "pl.coderoad.taskoid", category: "reminders")
    private var tail: Task<Void, Never>?
    private var authorization: Task<Bool, any Error>?
    private var suspended = false

    package init(store: any TaskoidStore, center: any NotificationCenterClient, now: @escaping @Sendable () -> Date = { .now }) {
        self.store = store
        namespace = ReminderNamespace(storeKey: store.identity.key)
        self.center = center
        self.now = now
    }

    package nonisolated func syncEffects(chaining existing: SyncEffects = .init()) -> SyncEffects {
        SyncEffects(snapshotCommitted: { await self.applyWithLogging(.snapshotCommitted) },
                    accessRevoked: { await self.purgeCachedContent() },
                    projectionChanged: { await self.applyWithLogging(.reconcile) }).followed(by: existing)
    }

    package func ensureAuthorizedForDueEdit() async throws -> Bool {
        if let authorization { return try await authorization.value }
        let request = Task {
            let status = await center.authorizationStatus()
            let allowed = status == .notDetermined ? try await center.requestAuthorization() : Self.permitsScheduling(status)
            if allowed { await applyWithLogging(.reconcile) }
            return allowed
        }
        authorization = request
        defer { authorization = nil }
        return try await request.value
    }

    package func reconcile() async throws {
        try await apply(.reconcile)
    }

    package func purgeCachedContent() async {
        try? await apply(.purge)
    }

    package func snooze(_ payload: ReminderNotificationPayload, isCurrent: @escaping @MainActor @Sendable () -> Bool) async throws {
        try await apply(.snooze(payload, isCurrent, fireAt: now().addingTimeInterval(15 * 60)))
    }

    private func applyWithLogging(_ change: Change) async {
        do {
            try await apply(change)
        } catch {
            logger.error("Could not reconcile local reminders")
        }
    }

    private func apply(_ change: Change) async throws {
        let previous = tail
        let work = Task {
            await previous?.value
            switch change {
            case .reconcile:
                try await reconcilePending()
            case .snapshotCommitted:
                suspended = false
                try await reconcilePending()
            case .purge:
                suspended = true
                let identifiers = await center.pendingNotificationRequests().map(\.identifier)
                await remove(identifiers.filter { $0.hasPrefix(namespace.reminderPrefix) || $0.hasPrefix(namespace.snoozePrefix) })
                await center.removeDeliveredReminders(in: namespace)
            case let .snooze(payload, isCurrent, fireAt):
                try await scheduleSnooze(payload, isCurrent: isCurrent, fireAt: fireAt)
            }
        }
        tail = Task { _ = await work.result }
        try await work.value
    }

    private func reconcilePending() async throws {
        let requests = await center.pendingNotificationRequests()
        let pending = requests.filter { $0.identifier.hasPrefix(namespace.reminderPrefix) }
        let snoozes = requests.map(\.identifier).filter { $0.hasPrefix(namespace.snoozePrefix) }
        let canSchedule = !suspended ? Self.permitsScheduling(await center.authorizationStatus()) : false
        if !canSchedule { await remove(pending.map(\.identifier)) }
        guard canSchedule || !snoozes.isEmpty, let projection = try await store.reminderProjection() else { return }
        let tasks = try projection.applyingPendingWrites()
        if !snoozes.isEmpty {
            let openIDs = Set(tasks.filter(ReminderPlanner.isOpen).map(\.id))
            await remove(snoozes.filter { !openIDs.contains(String($0.dropFirst(namespace.snoozePrefix.count))) })
        }
        guard canSchedule else { return }
        let desired = ReminderPlanner.plan(tasks: tasks, normalProjectIDs: projection.normalProjectIDs,
                                           namespace: namespace, now: now())
        let desiredIDs = Set(desired.map(\.identifier))
        await remove(pending.map(\.identifier).filter { !desiredIDs.contains($0) })
        let existing = Dictionary(pending.map { ($0.identifier, $0) }, uniquingKeysWith: { _, latest in latest })
        var failures: [String: any Error] = [:]
        for reminder in desired where existing[reminder.identifier]?.metadata != reminder.metadata {
            do {
                try await center.add(reminder)
            } catch {
                failures[reminder.identifier] = error
                if existing[reminder.identifier] != nil { await remove([reminder.identifier]) }
            }
        }
        if !failures.isEmpty { throw ReminderSchedulingError(failures: failures) }
    }

    private func scheduleSnooze(_ payload: ReminderNotificationPayload, isCurrent: @MainActor @Sendable () -> Bool,
                                fireAt: Date) async throws {
        guard payload.storeKey == namespace.storeKey, !suspended,
              Self.permitsScheduling(await center.authorizationStatus()),
              let projection = try await store.reminderProjection(),
              let task = try projection.applyingPendingWrites().first(where: { $0.id == payload.taskID }),
              await isCurrent() else { throw SnoozeUnavailable() }
        let redact = payload.isRedacted || !projection.normalProjectIDs.contains(task.projectId)
        guard let reminder = ReminderPlanner.notification(for: task, redact: redact, namespace: namespace,
                                                          fireAt: fireAt, zone: .gmt, snoozed: true) else { throw SnoozeUnavailable() }
        try await center.add(reminder)
        if !(await isCurrent()) { await remove([reminder.identifier]) }
    }

    private func remove(_ identifiers: [String]) async {
        guard !identifiers.isEmpty else { return }
        await center.removePendingNotificationRequests(withIdentifiers: identifiers.sorted())
    }

    private static func permitsScheduling(_ status: UNAuthorizationStatus) -> Bool {
        #if os(iOS)
        if status == .ephemeral { return true }
        #endif
        return status == .authorized || status == .provisional
    }
}
