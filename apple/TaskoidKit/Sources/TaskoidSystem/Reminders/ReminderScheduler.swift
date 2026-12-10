import Foundation
import os
import TaskoidStore
import TaskoidSync
import UserNotifications

package actor ReminderScheduler {
    private enum Change: Sendable { case reconcile, snapshotCommitted, purge }

    private let store: any TaskoidStore
    private let center: any NotificationCenterClient
    private let now: @Sendable () -> Date
    private let logger = Logger(subsystem: "pl.coderoad.taskoid", category: "reminders")
    private var tail: Task<Void, Never>?
    private var authorization: Task<Bool, any Error>?
    private var suspended = false

    package init(store: any TaskoidStore, center: any NotificationCenterClient, now: @escaping @Sendable () -> Date = { .now }) {
        self.store = store
        self.center = center
        self.now = now
    }

    package nonisolated func syncEffects(widgetsChanged: @escaping @Sendable () async -> Void = {}) -> SyncEffects {
        SyncEffects(widgetsChanged: widgetsChanged,
                    snapshotCommitted: { await self.applySyncEffect(.snapshotCommitted) },
                    accessRevoked: { await self.purgeCachedContent() },
                    projectionChanged: { await self.applySyncEffect(.reconcile) })
    }

    package func ensureAuthorizedForDueEdit() async throws -> Bool {
        if let authorization { return try await authorization.value }
        let request = Task {
            let status = await center.authorizationStatus()
            let allowed = status == .notDetermined ? try await center.requestAuthorization() : Self.permitsScheduling(status)
            if allowed { try await reconcile() }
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

    private func applySyncEffect(_ change: Change) async {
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
                await remove(ownedPending().map(\.identifier))
            }
        }
        tail = Task { _ = await work.result }
        try await work.value
    }

    private func reconcilePending() async throws {
        let pending = await ownedPending()
        guard !suspended, Self.permitsScheduling(await center.authorizationStatus()) else {
            await remove(pending.map(\.identifier))
            return
        }
        let tasks = try await store.write { transaction in
            try transaction.meta(.accessRevoked) == nil ? transaction.tasks() : []
        }
        let desired = ReminderPlanner.plan(tasks: tasks, now: now())
        let desiredIDs = Set(desired.map(\.identifier))
        await remove(pending.map(\.identifier).filter { !desiredIDs.contains($0) })
        let existing = Dictionary(pending.map { ($0.identifier, $0) }, uniquingKeysWith: { _, latest in latest })
        for reminder in desired where existing[reminder.identifier]?.content != reminder.content {
            try await center.add(reminder)
        }
    }

    private func ownedPending() async -> [PendingNotification] {
        await center.pendingNotificationRequests().filter { $0.identifier.hasPrefix(ReminderPlanner.identifierPrefix) }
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
