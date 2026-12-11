import Foundation
import GRDB

enum LegacyStoreMigration {
    private static let copyNotVerified = StoreError.coordinationFailed("the legacy store copy could not be verified")

    private struct Snapshot: Equatable {
        let installID: String
        let outboxCount: Int

        init(_ db: Database, identity: StoreIdentity) throws {
            let transaction = StoreTransaction(db: db)
            guard try transaction.meta(.origin) == identity.origin,
                  try transaction.meta(.principalId) == identity.principalId,
                  try transaction.meta(.workspaceId) == identity.workspaceId,
                  let installID = try transaction.meta(.installId) else { throw StoreError.identityMismatch }
            self.installID = installID
            outboxCount = try Int.fetchOne(db, sql: "SELECT count(*) FROM outbox") ?? 0
        }
    }

    static func migrate(from source: URL, to destination: URL, identity: StoreIdentity) throws {
        try FileCoordination.move(source, to: destination) { source, destination in
            if exists(destination) {
                guard let migratedID = try withQueue(at: destination, readonly: true, { queue in
                    try queue.read { db -> String? in
                        guard try db.tableExists("meta"),
                              let marker = try StoreTransaction(db: db).meta(.migratedLegacyInstallId) else { return nil }
                        guard try Snapshot(db, identity: identity).installID == marker else { throw StoreError.identityMismatch }
                        return marker
                    }
                }) else { return }
                if exists(source) {
                    let original = try withQueue(at: source) { queue in try queue.read { try Snapshot($0, identity: identity) } }
                    guard original.installID == migratedID else { throw StoreError.identityMismatch }
                }
            } else {
                guard exists(source) else { return }
                try installVerifiedCopy(from: source, to: destination, identity: identity)
            }
            for file in StoreFiles.urls(of: source) where exists(file) {
                try FileManager.default.removeItem(at: file)
            }
        }
    }

    private static func installVerifiedCopy(from source: URL, to destination: URL, identity: StoreIdentity) throws {
        let staging = destination.deletingLastPathComponent().appending(path: ".\(destination.lastPathComponent)-migration", directoryHint: .isDirectory)
        if exists(staging) { try FileManager.default.removeItem(at: staging) }
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: staging) }
        let copy = staging.appending(path: "store.sqlite")
        let migrator = StoreSchema.migrator
        let original = try withQueue(at: source) { sourceQueue in
            guard try !sourceQueue.read(migrator.hasBeenSuperseded) else { throw StoreError.schemaTooNew }
            let snapshot = try sourceQueue.read { try Snapshot($0, identity: identity) }
            try withQueue(at: copy) { copyQueue in
                try sourceQueue.backup(to: copyQueue)
                guard try copyQueue.writeWithoutTransaction({ try String.fetchOne($0, sql: "PRAGMA journal_mode = DELETE") }) == "delete" else {
                    throw copyNotVerified
                }
                try migrator.migrate(copyQueue)
                try copyQueue.write { try StoreTransaction(db: $0).setMeta(.migratedLegacyInstallId, snapshot.installID) }
            }
            return snapshot
        }
        try withQueue(at: copy, readonly: true) { queue in
            try queue.read { db in
                guard try Snapshot(db, identity: identity) == original,
                      try migrator.hasCompletedMigrations(db), try String.fetchOne(db, sql: "PRAGMA quick_check") == "ok" else {
                    throw copyNotVerified
                }
            }
        }
        try FileManager.default.moveItem(at: copy, to: destination)
    }

    private static func exists(_ url: URL) -> Bool {
        FileManager.default.fileExists(atPath: url.path(percentEncoded: false))
    }

    private static func withQueue<T>(at url: URL, readonly: Bool = false, _ body: (DatabaseQueue) throws -> T) throws -> T {
        var configuration = Configuration()
        configuration.readonly = readonly
        configuration.busyMode = .timeout(StoreConfiguration.busyTimeout)
        let queue = try DatabaseQueue(path: url.path(percentEncoded: false), configuration: configuration)
        let result = Result { try body(queue) }
        try queue.close()
        return try result.get()
    }
}
