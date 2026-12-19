import Foundation
import GRDB

package struct ExtensionCaptureWriter: Sendable {
    package enum Failure: Error, Equatable {
        case workspaceUnavailable
        case invalidCapture
        case storeBusy
    }

    package static let contentionBudget: TimeInterval = 3

    fileprivate struct Workspace: Equatable, Sendable {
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
        guard let writer = try? Self.resolve(location: location, activeStore: activeStore) else { return nil }
        self = writer
    }

    private init(location: StoreLocation, activeStore: ActiveStoreKey, key: StoreKey, workspace: Workspace) {
        self.location = location
        self.activeStore = activeStore
        self.key = key
        self.workspace = workspace
    }

    @concurrent
    package static func resolving(location: StoreLocation, activeStore: ActiveStoreKey,
                                  budget: TimeInterval = contentionBudget) async throws -> Self {
        try resolve(location: location, activeStore: activeStore, budget: budget)
    }

    package static func resolve(location: StoreLocation, activeStore: ActiveStoreKey,
                                budget: TimeInterval = contentionBudget) throws -> Self {
        guard location.widgetsAvailable, let key = activeStore.current else { throw Failure.workspaceUnavailable }
        let workspace: Workspace
        do {
            workspace = try ContentionDeadline(budget).retrying { remaining in
                try FileCoordination.read(location.databaseURL(for: key), within: remaining) { url in
                    try openQueue(at: url, readonly: true, busyTimeout: remaining) { queue in
                        try queue.read { try Self.workspace(in: $0, for: key) }
                    }
                }
            }
        } catch Failure.storeBusy {
            throw Failure.storeBusy
        } catch {
            throw Failure.workspaceUnavailable
        }
        guard activeStore.current == key else { throw Failure.workspaceUnavailable }
        return Self(location: location, activeStore: activeStore, key: key, workspace: workspace)
    }

    package func enqueue(_ entry: NewOutboxEntry, budget: TimeInterval = contentionBudget) throws -> OutboxRecord {
        guard entry.kind == .quickCapture else { throw Failure.invalidCapture }
        guard activeStore.current == key else { throw Failure.workspaceUnavailable }
        return try Self.withQueue(at: location.databaseURL(for: key), budget: budget) { queue in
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

    fileprivate static func workspace(in db: Database, for key: StoreKey) throws -> Workspace {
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

    static func withQueue<T>(at url: URL, budget: TimeInterval = contentionBudget,
                             _ body: (DatabaseQueue) throws -> T) throws -> T {
        try ContentionDeadline(budget).retrying { remaining in
            try FileCoordination.write(url, within: remaining) { try openQueue(at: $0, readonly: false, busyTimeout: remaining, body) }
        }
    }

    fileprivate static func openQueue<T>(at url: URL, readonly: Bool, busyTimeout: TimeInterval,
                                         _ body: (DatabaseQueue) throws -> T) throws -> T {
        let path = url.path(percentEncoded: false)
        guard FileManager.default.fileExists(atPath: path) else { throw Failure.workspaceUnavailable }
        var configuration = StoreConfiguration.make(readonly: readonly, options: .init(observesSuspensionNotifications: false))
        configuration.busyMode = .timeout(max(busyTimeout, ContentionDeadline.minimumAttempt))
        let queue = try DatabaseQueue(path: path, configuration: configuration)
        let result = Result { try body(queue) }
        try queue.close()
        return try result.get()
    }
}

package struct ActiveExtensionStore: Sendable {
    package let location: StoreLocation
    package let activeStore: ActiveStoreKey

    package init(location: StoreLocation, activeStore: ActiveStoreKey) {
        self.location = location
        self.activeStore = activeStore
    }

    package init?(appGroup: String?) {
        guard let appGroup, !appGroup.isEmpty, let location = StoreLocation.shared(appGroup: appGroup) else { return nil }
        self.init(location: location, activeStore: ActiveStoreKey(suiteName: appGroup))
    }

    package func read<T>(_ body: (StoreKey, StoreTransaction) throws -> T) throws -> T {
        let key = try currentKey()
        let result = try ContentionDeadline(ExtensionCaptureWriter.contentionBudget).retrying { remaining in
            try FileCoordination.read(location.databaseURL(for: key), within: remaining) { url in
                try ExtensionCaptureWriter.openQueue(at: url, readonly: true, busyTimeout: remaining) { queue in
                    try queue.read { db in
                        _ = try ExtensionCaptureWriter.workspace(in: db, for: key)
                        return try body(key, StoreTransaction(db: db))
                    }
                }
            }
        }
        guard activeStore.current == key else { throw ExtensionCaptureWriter.Failure.workspaceUnavailable }
        return result
    }

    package func write<T>(expectedKey: StoreKey? = nil, _ body: (StoreTransaction) throws -> T) throws -> T {
        let key = try currentKey()
        guard expectedKey == nil || expectedKey == key else { throw ExtensionCaptureWriter.Failure.workspaceUnavailable }
        return try ExtensionCaptureWriter.withQueue(at: location.databaseURL(for: key)) { queue in
            var value: T?
            try queue.inTransaction(.immediate) { db in
                guard activeStore.current == key else { throw ExtensionCaptureWriter.Failure.workspaceUnavailable }
                _ = try ExtensionCaptureWriter.workspace(in: db, for: key)
                value = try body(StoreTransaction(db: db))
                guard activeStore.current == key else { throw ExtensionCaptureWriter.Failure.workspaceUnavailable }
                return .commit
            }
            guard let value else { throw ExtensionCaptureWriter.Failure.workspaceUnavailable }
            return value
        }
    }

    private func currentKey() throws -> StoreKey {
        guard location.widgetsAvailable, let key = activeStore.current else { throw ExtensionCaptureWriter.Failure.workspaceUnavailable }
        return key
    }
}

struct ContentionDeadline {
    static let minimumAttempt: TimeInterval = 0.05
    private static let pause: TimeInterval = 0.05

    private let deadline: Date

    init(_ budget: TimeInterval) {
        deadline = Date.now.addingTimeInterval(max(budget, 0))
    }

    var remaining: TimeInterval { max(deadline.timeIntervalSinceNow, 0) }

    func retrying<T>(_ attempt: (TimeInterval) throws -> T) throws -> T {
        while true {
            do {
                return try attempt(max(remaining, Self.minimumAttempt))
            } catch where Self.isContention(error) {
                guard remaining > Self.pause else { throw ExtensionCaptureWriter.Failure.storeBusy }
                Thread.sleep(forTimeInterval: Self.pause)
            }
        }
    }

    static func isContention(_ error: any Error) -> Bool {
        if error as? StoreError == .coordinationTimedOut { return true }
        return [.busy, .locked].contains(StoreFailure(error))
    }
}
