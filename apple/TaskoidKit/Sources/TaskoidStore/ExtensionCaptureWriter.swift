import Foundation
import GRDB

package struct ExtensionCaptureWriter: Sendable {
    package enum Failure: Error, Equatable {
        case workspaceUnavailable
        case invalidCapture
    }

    private struct Workspace: Equatable, Sendable {
        let identity: StoreIdentity
        let slug: String
        let accessEpoch: String?
    }

    private let location: StoreLocation
    private let activeStore: ActiveStoreKey
    private let key: StoreKey
    private let workspace: Workspace

    package var workspaceSlug: String { workspace.slug }

    package init?(location: StoreLocation, activeStore: ActiveStoreKey) {
        guard location.widgetsAvailable, let key = activeStore.current,
              let workspace = try? FileCoordination.read(location.databaseURL(for: key), { url in
                  try Self.openQueue(at: url, readonly: true) { queue in try queue.read { try Self.workspace(in: $0, for: key) } }
              }), activeStore.current == key else { return nil }
        self.location = location
        self.activeStore = activeStore
        self.key = key
        self.workspace = workspace
    }

    package func enqueue(_ entry: NewOutboxEntry) throws -> OutboxRecord {
        guard entry.kind == .quickCapture else { throw Failure.invalidCapture }
        guard activeStore.current == key else { throw Failure.workspaceUnavailable }
        return try Self.withQueue(at: location.databaseURL(for: key)) { queue in
            var row: OutboxRecord?
            try queue.inTransaction(.immediate) { db in
                guard activeStore.current == key, try Self.workspace(in: db, for: key) == workspace else {
                    throw Failure.workspaceUnavailable
                }
                row = try StoreTransaction(db: db).enqueue(entry)
                guard activeStore.current == key else { throw Failure.workspaceUnavailable }
                return .commit
            }
            guard let row else { throw Failure.invalidCapture }
            return row
        }
    }

    private static func workspace(in db: Database, for key: StoreKey) throws -> Workspace {
        let migrator = StoreSchema.migrator
        let transaction = StoreTransaction(db: db)
        guard try migrator.hasCompletedMigrations(db), try !migrator.hasBeenSuperseded(db),
              try transaction.meta(.accessRevoked) == nil,
              let slug = try transaction.meta(.workspaceSlug), !slug.isEmpty,
              let origin = try transaction.meta(.origin),
              let principal = try transaction.meta(.principalId),
              let workspace = try transaction.meta(.workspaceId) else { throw Failure.workspaceUnavailable }
        let identity = StoreIdentity(origin: origin, principalId: principal, workspaceId: workspace)
        guard identity.key == key else { throw Failure.workspaceUnavailable }
        return Workspace(identity: identity, slug: slug, accessEpoch: try transaction.meta(.accessEpoch))
    }

    static func withQueue<T>(at url: URL, _ body: (DatabaseQueue) throws -> T) throws -> T {
        try FileCoordination.write(url) { try openQueue(at: $0, readonly: false, body) }
    }

    private static func openQueue<T>(at url: URL, readonly: Bool, _ body: (DatabaseQueue) throws -> T) throws -> T {
        let path = url.path(percentEncoded: false)
        guard FileManager.default.fileExists(atPath: path) else { throw Failure.workspaceUnavailable }
        var configuration = StoreConfiguration.make(readonly: readonly, options: .init(observesSuspensionNotifications: false))
        configuration.busyMode = .timeout(1)
        let queue = try DatabaseQueue(path: path, configuration: configuration)
        let result = Result { try body(queue) }
        try queue.close()
        return try result.get()
    }
}
