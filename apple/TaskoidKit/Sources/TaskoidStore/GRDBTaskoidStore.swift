import Foundation
import GRDB
import Synchronization

package final class GRDBTaskoidStore: TaskoidStore {
    private struct WeakStore {
        weak var value: GRDBTaskoidStore?
    }

    private static let openStores = Mutex<[URL: [WeakStore]]>([:])

    package let identity: StoreIdentity
    package let databaseURL: URL
    package let outbox: OutboxRepository
    package let installID: String
    let pool: DatabasePool
    private let deliveredComments = Mutex<[String: String]>([:])

    private init(identity: StoreIdentity, databaseURL: URL, pool: DatabasePool, installID: String) {
        self.identity = identity
        self.databaseURL = databaseURL
        self.pool = pool
        self.installID = installID
        outbox = OutboxRepository(writer: pool)
    }

    package static func open(
        location: StoreLocation,
        identity: StoreIdentity,
        options: StoreOptions = StoreOptions(),
        migratingFrom legacy: StoreLocation? = nil
    ) throws -> GRDBTaskoidStore {
        try open(at: location.databaseURL(for: identity.key), identity: identity, options: options,
                 legacyURL: location.widgetsAvailable ? legacy?.databaseURL(for: identity.key) : nil)
    }

    @concurrent
    package static func openInBackground(
        location: StoreLocation,
        identity: StoreIdentity,
        options: StoreOptions = StoreOptions(),
        migratingFrom legacy: StoreLocation? = nil
    ) async throws -> GRDBTaskoidStore {
        try open(location: location, identity: identity, options: options, migratingFrom: legacy)
    }

    package static func open(
        at databaseURL: URL,
        identity: StoreIdentity,
        options: StoreOptions = StoreOptions()
    ) throws -> GRDBTaskoidStore {
        try open(at: databaseURL, identity: identity, options: options, legacyURL: nil)
    }

    private static func open(at databaseURL: URL, identity: StoreIdentity, options: StoreOptions,
                             legacyURL: URL?) throws -> GRDBTaskoidStore {
        try FileManager.default.createDirectory(
            at: databaseURL.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        return try openStores.withLock { stores in
            let canonicalURL = canonicalDatabaseURL(databaseURL)
            if let legacyURL = legacyURL.map(canonicalDatabaseURL), legacyURL != canonicalURL,
               StoreFiles.urls(of: legacyURL).contains(where: { FileManager.default.fileExists(atPath: $0.path(percentEncoded: false)) }) {
                guard stores[legacyURL]?.contains(where: { $0.value != nil }) != true else {
                    throw StoreError.coordinationFailed("the legacy store is still open")
                }
                try LegacyStoreMigration.migrate(from: legacyURL, to: canonicalURL, identity: identity)
            }
            let (pool, installID) = try FileCoordination.write(canonicalURL) { url in
                let pool = try DatabasePool(
                    path: url.path(percentEncoded: false),
                    configuration: StoreConfiguration.make(readonly: false, options: options)
                )
                do {
                    return (pool, try prepare(pool, for: identity, clearMigrationMarker: legacyURL != nil))
                } catch {
                    try? pool.close()
                    throw error
                }
            }
            let store = GRDBTaskoidStore(identity: identity, databaseURL: canonicalURL, pool: pool, installID: installID)
            stores = stores.mapValues { $0.filter { $0.value != nil } }.filter { !$0.value.isEmpty }
            stores[canonicalURL, default: []].append(WeakStore(value: store))
            return store
        }
    }

    private static func prepare(_ pool: DatabasePool, for identity: StoreIdentity, clearMigrationMarker: Bool) throws -> String {
        let migrator = StoreSchema.migrator
        if try pool.read(migrator.hasBeenSuperseded) {
            throw StoreError.schemaTooNew
        }
        try migrator.migrate(pool)
        return try pool.write { db in
            let recorded: [(MetaKey, String)] = [
                (.origin, identity.origin),
                (.principalId, identity.principalId),
                (.workspaceId, identity.workspaceId),
                (.installId, UUID().uuidString.lowercased()),
            ]
            for (key, value) in recorded {
                try db.execute(
                    sql: "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING",
                    arguments: [key.rawValue, value]
                )
            }
            let transaction = StoreTransaction(db: db)
            let stored = StoreIdentity(
                origin: try transaction.meta(.origin) ?? "",
                principalId: try transaction.meta(.principalId) ?? "",
                workspaceId: try transaction.meta(.workspaceId) ?? ""
            )
            guard stored == identity, let installID = try transaction.meta(.installId) else { throw StoreError.identityMismatch }
            if clearMigrationMarker { try transaction.setMeta(.migratedLegacyInstallId, nil) }
            return installID
        }
    }

    package func write<T: Sendable>(_ body: @Sendable (StoreTransaction) throws -> T) async throws -> T {
        try await pool.write { db in try body(StoreTransaction(db: db)) }
    }

    package var deliveredCommentIDs: [String: String] { deliveredComments.withLock { $0 } }

    package func recordDeliveredComments(_ idsByMutation: [String: String]) {
        deliveredComments.withLock { $0.merge(idsByMutation) { $1 } }
    }

    package func meta() async throws -> [MetaKey: String] {
        try await pool.read { db in
            var meta: [MetaKey: String] = [:]
            for row in try Row.fetchAll(db, sql: "SELECT key, value FROM meta WHERE value IS NOT NULL") {
                if let key = MetaKey(rawValue: row["key"]) {
                    meta[key] = row["value"]
                }
            }
            return meta
        }
    }

    package func tasks() async throws -> [TaskRecord] {
        try await pool.read { db in
            try TaskRecord.order(Column("projectId"), Column("rank"), Column("id")).fetchAll(db)
        }
    }

    package func reminderProjection() async throws -> ReminderProjection? {
        try await pool.read { db in
            let transaction = StoreTransaction(db: db)
            if try transaction.meta(.accessRevoked) != nil {
                return ReminderProjection(tasks: [], normalProjectIDs: [], statuses: [], pendingWrites: [])
            }
            guard try transaction.meta(.awaitingSnapshotAfterCursorExpiry) == nil else { return nil }
            let normalProjectIDs = try String.fetchAll(db, sql: """
                SELECT id FROM project
                WHERE CASE WHEN json_valid(CAST(json AS TEXT))
                    THEN json_extract(CAST(json AS TEXT), '$.sensitivity') = 'normal'
                    ELSE 0 END
                """)
            let writes = try OutboxRecord.fetchAll(db, sql: """
                SELECT * FROM outbox WHERE kind IN ('updateTask', 'completeTask', 'reopenTask')
                AND state IN ('queued', 'attempted', 'acknowledged') ORDER BY id
                """)
            return try ReminderProjection(tasks: transaction.tasks(), normalProjectIDs: Set(normalProjectIDs),
                                          statuses: writes.isEmpty ? [] : StatusRecord.order(Column("rank"), Column("id")).fetchAll(db),
                                          pendingWrites: writes)
        }
    }

    package func searchTasks(matching text: String, limit: Int = 50) async throws -> [TaskRecord] {
        try await pool.read { db in
            try StoreTransaction(db: db).searchTasks(matching: text, limit: limit)
        }
    }

    package func readModel(kind: String, key: String) async throws -> ReadModelRecord? {
        try await pool.read { db in
            try ReadModelRecord.fetchOne(db, key: ["kind": kind, "key": key])
        }
    }

    package func widgetSnapshot(_ kind: WidgetKind) async throws -> WidgetSnapshot {
        try await pool.read { db in
            let transaction = StoreTransaction(db: db)
            return WidgetSnapshot(
                kind: kind,
                rows: try WidgetProjectionWriter.fetchRows(kind, in: db),
                cursorSeq: try transaction.meta(.cursorSeq),
                snapshotAt: try transaction.meta(.snapshotAt)
            )
        }
    }

    @discardableResult
    package func checkpointTruncatingWAL() async throws -> Int {
        try await pool.writeWithoutTransaction { db in
            try db.checkpoint(.truncate).walFrameCount
        }
    }

    package func appliedMigrations() async throws -> [String] {
        try await pool.read { db in try StoreSchema.migrator.appliedMigrations(db) }
    }

    package func tableNames() async throws -> Set<String> {
        try await pool.read { db in
            Set(try String.fetchAll(db, sql: "SELECT name FROM sqlite_master WHERE type = 'table'"))
        }
    }

    package func close() throws {
        try Self.openStores.withLock { stores in
            try pool.close()
            stores[databaseURL]?.removeAll { $0.value == nil || $0.value === self }
            if stores[databaseURL]?.isEmpty == true {
                stores.removeValue(forKey: databaseURL)
            }
        }
    }

    package func purge() throws {
        try Self.purge(at: databaseURL)
    }

    package static func purge(location: StoreLocation, key: StoreKey) throws {
        try purge(at: location.databaseURL(for: key))
    }

    private static func canonicalDatabaseURL(_ url: URL) -> URL {
        let parent = url.deletingLastPathComponent().standardizedFileURL.resolvingSymlinksInPath()
        return parent.appending(path: url.lastPathComponent, directoryHint: .notDirectory).resolvingSymlinksInPath()
    }

    private static func purge(at databaseURL: URL) throws {
        try openStores.withLock { stores in
            let canonicalURL = canonicalDatabaseURL(databaseURL)
            for handle in stores[canonicalURL] ?? [] {
                try handle.value?.pool.close()
            }
            stores.removeValue(forKey: canonicalURL)
            try deleteFiles(at: canonicalURL)
        }
    }

    private static func deleteFiles(at databaseURL: URL) throws {
        try FileCoordination.write(databaseURL, options: .forDeleting) { url in
            for file in StoreFiles.urls(of: url) where FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) {
                try FileManager.default.removeItem(at: file)
            }
        }
    }
}
