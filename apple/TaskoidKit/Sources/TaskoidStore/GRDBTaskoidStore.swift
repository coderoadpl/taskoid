import Foundation
import GRDB

package final class GRDBTaskoidStore: TaskoidStore {
    package let identity: StoreIdentity
    package let databaseURL: URL
    package let outbox: OutboxRepository
    private let pool: DatabasePool

    private init(identity: StoreIdentity, databaseURL: URL, pool: DatabasePool) {
        self.identity = identity
        self.databaseURL = databaseURL
        self.pool = pool
        outbox = OutboxRepository(writer: pool)
    }

    package static func open(
        location: StoreLocation,
        identity: StoreIdentity,
        options: StoreOptions = StoreOptions()
    ) throws -> GRDBTaskoidStore {
        try open(at: location.databaseURL(for: identity.key), identity: identity, options: options)
    }

    package static func open(
        at databaseURL: URL,
        identity: StoreIdentity,
        options: StoreOptions = StoreOptions()
    ) throws -> GRDBTaskoidStore {
        try FileManager.default.createDirectory(
            at: databaseURL.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        let pool = try FileCoordination.write(databaseURL) { url in
            let pool = try DatabasePool(
                path: url.path(percentEncoded: false),
                configuration: StoreConfiguration.make(readonly: false, options: options)
            )
            do {
                try prepare(pool, for: identity)
            } catch {
                try? pool.close()
                throw error
            }
            return pool
        }
        return GRDBTaskoidStore(identity: identity, databaseURL: databaseURL, pool: pool)
    }

    private static func prepare(_ pool: DatabasePool, for identity: StoreIdentity) throws {
        let migrator = StoreSchema.migrator
        if try pool.read(migrator.hasBeenSuperseded) {
            throw StoreError.schemaTooNew
        }
        try migrator.migrate(pool)
        try pool.write { db in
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
            guard stored == identity else { throw StoreError.identityMismatch }
        }
    }

    package func write<T: Sendable>(_ body: @Sendable (StoreTransaction) throws -> T) async throws -> T {
        try await pool.write { db in try body(StoreTransaction(db: db)) }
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

    package func searchTasks(matching text: String, limit: Int = 50) async throws -> [TaskRecord] {
        guard let pattern = FTS5Pattern(matchingAllPrefixesIn: text) else { return [] }
        return try await pool.read { db in
            try TaskRecord.fetchAll(
                db,
                sql: """
                    SELECT task.* FROM task
                    JOIN task_fts ON task_fts.rowid = task.rowid
                    WHERE task_fts MATCH ?
                    ORDER BY bm25(task_fts), task.rank
                    LIMIT ?
                    """,
                arguments: [pattern, limit]
            )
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
        try pool.close()
    }

    package func purge() throws {
        try pool.close()
        try Self.deleteFiles(at: databaseURL)
    }

    package static func purge(location: StoreLocation, key: StoreKey) throws {
        try deleteFiles(at: location.databaseURL(for: key))
    }

    private static func deleteFiles(at databaseURL: URL) throws {
        try FileCoordination.write(databaseURL, options: .forDeleting) { url in
            for file in StoreFiles.urls(of: url) where FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) {
                try FileManager.default.removeItem(at: file)
            }
        }
    }
}
