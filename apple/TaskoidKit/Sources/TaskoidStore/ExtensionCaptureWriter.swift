import Foundation
import GRDB

package struct ExtensionCaptureWriter: Sendable {
    package enum Failure: Error, Equatable {
        case workspaceUnavailable
        case invalidCapture
    }

    private let location: StoreLocation
    private let activeStore: ActiveStoreKey
    private let key: StoreKey

    package init?(location: StoreLocation, activeStore: ActiveStoreKey) {
        guard location.widgetsAvailable, let key = activeStore.current else { return nil }
        self.location = location
        self.activeStore = activeStore
        self.key = key
    }

    package func enqueue(_ entry: NewOutboxEntry) throws -> OutboxRecord {
        guard entry.kind == .quickCapture else { throw Failure.invalidCapture }
        guard activeStore.current == key else { throw Failure.workspaceUnavailable }
        return try Self.withQueue(at: location.databaseURL(for: key)) { queue in
            try queue.write { db in
                let transaction = StoreTransaction(db: db)
                guard self.activeStore.current == self.key,
                      try transaction.meta(.accessRevoked) == nil,
                      try transaction.meta(.workspaceSlug) != nil,
                      let origin = try transaction.meta(.origin),
                      let principal = try transaction.meta(.principalId),
                      let workspace = try transaction.meta(.workspaceId),
                      StoreIdentity(origin: origin, principalId: principal, workspaceId: workspace).key == self.key
                else { throw Failure.workspaceUnavailable }
                return try transaction.enqueue(entry)
            }
        }
    }

    static func withQueue<T>(at url: URL, _ body: (DatabaseQueue) throws -> T) throws -> T {
        try FileCoordination.write(url) { coordinated in
            let path = coordinated.path(percentEncoded: false)
            guard FileManager.default.fileExists(atPath: path) else { throw Failure.workspaceUnavailable }
            var configuration = StoreConfiguration.make(readonly: false, options: .init(observesSuspensionNotifications: false))
            configuration.busyMode = .timeout(1)
            let queue = try DatabaseQueue(path: path, configuration: configuration)
            let result = Result { try body(queue) }
            try queue.close()
            return try result.get()
        }
    }
}
