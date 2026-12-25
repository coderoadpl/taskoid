import Foundation
import TaskoidStore
import TaskoidSync
import TaskoidSystem

struct OfflineDataPurgeFailure: Error {
    let cause: PendingCleanup.Cause
}

struct CleanupPending: Error {}

struct StoreMismatch: Error {}

struct PendingCleanup: Codable, Equatable {
    enum Cause: String, Codable {
        case signOutStarted, newerSchema, unavailable

        init(_ error: any Error) {
            self = error as? StoreError == .schemaTooNew ? .newerSchema : .unavailable
        }
    }

    static let key = "taskoid.workspace.pending-cleanup.v1"

    let connection: WorkspaceConnection
    var cause: Cause

    func covers(_ other: WorkspaceConnection) -> Bool {
        connection.identity == other.identity && connection.storeInstallID == other.storeInstallID
    }

    var notice: String? {
        switch cause {
        case .signOutStarted:
            nil
        case .newerSchema:
            String(localized: "Offline data from \(connection.name) is still on this device, because a newer version of Taskoid saved it. Update Taskoid to remove it. Until then it stays hidden and unsent changes are kept.")
        case .unavailable:
            String(localized: "Offline data from \(connection.name) is still on this device, because Taskoid could not open it. Until it is removed, it stays hidden and unsent changes are kept.")
        }
    }
}

struct WorkspaceTraces: Sendable {
    static let none = WorkspaceTraces(center: nil, activeStore: nil, widgetsInvalidated: nil)

    let center: (any NotificationCenterClient)?
    let activeStore: ActiveStoreKey?
    let widgetsInvalidated: (@Sendable () async -> Void)?

    func hide(_ workspace: WorkspaceConnection) {
        if activeStore?.current == workspace.identity.key { activeStore?.clear() }
    }

    func clear() async {
        activeStore?.clear()
        await center?.removeReminders(withPrefixes: ReminderNamespace.allPrefixes)
        await widgetsInvalidated?()
    }
}
