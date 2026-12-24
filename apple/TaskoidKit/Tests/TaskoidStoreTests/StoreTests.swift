import Foundation
import GRDB
import Testing
import TaskoidStore

@Suite(.storeExclusive)
struct StoreMigrations {
    @Test func freshDatabaseHasEveryTableAndTheSchemaVersion() async throws {
        let directory = try TemporaryDirectory()
        let store = try StoreFixture.open(directory.databaseURL)
        defer { try? store.close() }

        let tables = try await store.tableNames()
        #expect(Set(StoreSchema.tables).isSubset(of: tables))
        #expect(tables.contains("grdb_migrations"))
        #expect(try await store.appliedMigrations() == StoreSchema.migrationIdentifiers)
        let meta = try await store.meta()
        #expect(meta[.schemaVersion] == "\(StoreSchema.version)")
        #expect(meta[.origin] == StoreFixture.identity.origin)
        #expect(meta[.principalId] == StoreFixture.identity.principalId)
        #expect(meta[.workspaceId] == StoreFixture.identity.workspaceId)
        #expect(meta[.installId] != nil)
    }

    @Test func upgradingAVersionFourOutboxKeepsUnsentWritesAndNeverReusesTheirIDs() async throws {
        let directory = try TemporaryDirectory()
        let queue = try DatabaseQueue(path: directory.databaseURL.path(percentEncoded: false))
        defer { try? queue.close() }
        try StoreSchema.migrator.migrate(queue, upTo: "v4")
        try await queue.write { db in
            try db.execute(sql: """
                INSERT INTO outbox (id, clientMutationId, kind, payload, rawText, state, blockReason, attempts, firstAttemptAt, leaseOwner, leaseUntil,
                    lastErrorCode, createdAt, ackResult, receiptBinding, quickCreatePrepared, retryAt, serverFailures)
                VALUES (3, 'm-3', 'updateTask', x'01', 'raw', 'blocked', 'why', 2, 10, 'me', 20, 'code', 30, x'02', 'binding', 1, 40, 5),
                       (9, 'm-9', 'addComment', x'03', NULL, 'queued', NULL, 0, NULL, NULL, NULL, NULL, 50, NULL, NULL, 0, NULL, 0);
                """)
            #expect(throws: DatabaseError.self) { try Self.insert("createProject", into: db) }
        }
        let before = try await queue.read { try Row.fetchAll($0, sql: "SELECT * FROM outbox ORDER BY id").map(Self.values) }
        try await queue.write { try $0.execute(sql: "DELETE FROM outbox WHERE id = 9") }

        try StoreSchema.migrator.migrate(queue)

        let after = try await queue.read { try Row.fetchAll($0, sql: "SELECT * FROM outbox ORDER BY id").map(Self.values) }
        #expect(after == [before[0]])
        try await queue.write { db in
            for kind in OutboxKind.allCases { try Self.insert(kind.rawValue, into: db) }
            #expect(throws: DatabaseError.self) { try Self.insert("unknown", into: db) }
        }
        let ids = try await queue.read { try Int64.fetchAll($0, sql: "SELECT id FROM outbox ORDER BY id") }
        #expect(ids == [3] + OutboxKind.allCases.indices.map { Int64($0 + 10) })
        #expect(try await queue.read { try String.fetchOne($0, sql: "SELECT value FROM meta WHERE key = 'schemaVersion'") } == "5")
    }

    private static func insert(_ kind: String, into db: Database) throws {
        try db.execute(sql: "INSERT INTO outbox (clientMutationId, kind, payload, createdAt) VALUES (?, ?, x'00', 1)", arguments: [UUID().uuidString, kind])
    }

    private static func values(_ row: Row) -> [String: DatabaseValue] {
        Dictionary(uniqueKeysWithValues: row.map { ($0.0, $0.1) })
    }

    @Test func reopeningIsIdempotentAndKeepsData() async throws {
        let directory = try TemporaryDirectory()
        let first = try StoreFixture.open(directory.databaseURL)
        try await StoreFixture.publish(seq: 7, to: first)
        let installId = try await first.meta()[.installId]
        try first.close()

        let second = try StoreFixture.open(directory.databaseURL)
        defer { try? second.close() }
        #expect(try await second.appliedMigrations() == StoreSchema.migrationIdentifiers)
        let meta = try await second.meta()
        #expect(meta[.installId] == installId)
        #expect(meta[.cursorSeq] == "7")
        #expect(try await second.outbox.entries().count == 1)
        #expect(try await second.widgetSnapshot(.today).rows == StoreFixture.widgetRows(seq: 7))
    }

    @Test func aStoreRefusesAnotherIdentity() throws {
        let directory = try TemporaryDirectory()
        try StoreFixture.open(directory.databaseURL).close()
        let stranger = StoreIdentity(origin: "https://other.test", principalId: "usr_other", workspaceId: "wsp_other")
        #expect(throws: StoreError.identityMismatch) {
            try StoreFixture.open(directory.databaseURL, identity: stranger)
        }
    }
}

@Suite(.storeExclusive)
struct StoreContent {
    @Test func searchFollowsTaskInsertsUpdatesAndDeletes() async throws {
        let directory = try TemporaryDirectory()
        let store = try StoreFixture.open(directory.databaseURL)
        defer { try? store.close() }
        let gasket = StoreFixture.task(id: "tsk_gasket", title: "Kupić uszczelkę", description: "kamper drzwi")
        let tyres = StoreFixture.task(id: "tsk_tyres", title: "Wymienić opony", rank: "a1")
        try await store.write { transaction in
            try transaction.upsert(gasket)
            try transaction.upsert(tyres)
        }
        #expect(try await store.searchTasks(matching: "uszcz", limit: 10).map(\.id) == ["tsk_gasket"])
        #expect(try await store.searchTasks(matching: "kamper", limit: 10).map(\.id) == ["tsk_gasket"])

        let renamed = StoreFixture.task(id: "tsk_gasket", title: "Zamówić filtr", description: "kamper drzwi")
        try await store.write { transaction in try transaction.upsert(renamed) }
        #expect(try await store.searchTasks(matching: "uszcz", limit: 10).isEmpty)
        #expect(try await store.searchTasks(matching: "filtr", limit: 10).map(\.id) == ["tsk_gasket"])

        try await store.write { transaction in try transaction.deleteTask(id: "tsk_gasket") }
        #expect(try await store.searchTasks(matching: "filtr", limit: 10).isEmpty)
        #expect(try await store.tasks().map(\.id) == ["tsk_tyres"])
    }

    @Test func widgetRowsAreCappedAndUnchangedRewritesAreSkipped() async throws {
        let directory = try TemporaryDirectory()
        let store = try StoreFixture.open(directory.databaseURL)
        defer { try? store.close() }
        let rows = StoreFixture.widgetRows(seq: 1, count: 12)
        let changes = try await store.write { transaction in
            [try transaction.rewriteWidgets(.epics, rows: rows), try transaction.rewriteWidgets(.epics, rows: rows)]
        }
        #expect(changes == [true, false])
        #expect(try await store.widgetSnapshot(.epics).rows == Array(rows.prefix(WidgetKind.epics.rowLimit)))
    }

    @Test func replacingWithAnEmptyProjectionClearsWidgetsWithTheNewCursor() async throws {
        let directory = try TemporaryDirectory()
        let store = try StoreFixture.open(directory.databaseURL)
        defer { try? store.close() }
        try await StoreFixture.publish(seq: 3, to: store)
        try await store.write { transaction in
            for kind in WidgetKind.allCases {
                try transaction.rewriteWidgets(kind, rows: StoreFixture.widgetRows(seq: 3))
            }
        }
        let reader = try #require(try WidgetProjectionReader.open(at: directory.databaseURL))
        defer { try? reader.close() }
        for kind in WidgetKind.allCases {
            let original = try reader.snapshot(kind)
            #expect(original.cursorSeq == "3")
            #expect(!original.rows.isEmpty)
        }

        let snapshotAt = "2026-12-10T12:00:00Z"
        try await store.write { transaction in
            try transaction.replaceProjection(Projection(), cursorSeq: "4", snapshotAt: snapshotAt)
        }

        for kind in WidgetKind.allCases {
            let replaced = try reader.snapshot(kind)
            #expect(replaced.cursorSeq == "4")
            #expect(replaced.snapshotAt == snapshotAt)
            #expect(replaced.rows.isEmpty)
        }
    }

    @Test func purgingCachedContentKeepsTheOutbox() async throws {
        let directory = try TemporaryDirectory()
        let store = try StoreFixture.open(directory.databaseURL)
        defer { try? store.close() }
        try await StoreFixture.publish(seq: 3, to: store)
        try await store.write { transaction in try transaction.purgeCachedContent() }

        #expect(try await store.tasks().isEmpty)
        #expect(try await store.widgetSnapshot(.today).rows.isEmpty)
        #expect(try await store.meta()[.cursorSeq] == nil)
        #expect(try await store.outbox.entries().count == 1)
    }

    @Test func widgetReaderSeesTheWritersSnapshotAndNothingBeforeMigration() async throws {
        let directory = try TemporaryDirectory()
        #expect(try WidgetProjectionReader.open(at: directory.databaseURL) == nil)

        let store = try StoreFixture.open(directory.databaseURL)
        defer { try? store.close() }
        try await StoreFixture.publish(seq: 4, to: store)
        let reader = try #require(try WidgetProjectionReader.open(at: directory.databaseURL))
        defer { try? reader.close() }
        let snapshot = try reader.snapshot(.today)
        #expect(snapshot.cursorSeq == "4")
        #expect(snapshot.rows == StoreFixture.widgetRows(seq: 4))
    }

    @Test func purgeDeletesTheDatabaseAndBothSidecarFiles() async throws {
        let directory = try TemporaryDirectory()
        let store = try StoreFixture.open(directory.databaseURL)
        try await StoreFixture.publish(seq: 1, to: store)
        let files = StoreFiles.urls(of: directory.databaseURL)
        #expect(files.allSatisfy(StoreFixture.exists))

        try store.purge()
        #expect(!files.contains(where: StoreFixture.exists))
    }

    @Test func purgeByKeyClosesEveryOpenHandleForTheCanonicalURL() async throws {
        let directory = try TemporaryDirectory()
        let location = StoreLocation(storesDirectory: directory.url, widgetsAvailable: true)
        let alias = directory.url.appending(path: "alias", directoryHint: .isDirectory)
        try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: directory.url)
        let aliasLocation = StoreLocation(storesDirectory: alias, widgetsAvailable: true)
        let key = StoreFixture.identity.key
        let aliasStore = try GRDBTaskoidStore.open(location: aliasLocation, identity: StoreFixture.identity)
        let store = try GRDBTaskoidStore.open(location: location, identity: StoreFixture.identity)
        defer {
            try? store.close()
            try? aliasStore.close()
        }
        try await StoreFixture.publish(seq: 1, to: store)
        #expect(try await aliasStore.meta()[.cursorSeq] == "1")

        try GRDBTaskoidStore.purge(location: location, key: key)

        await #expect(throws: (any Error).self) { try await store.meta() }
        await #expect(throws: (any Error).self) { try await aliasStore.meta() }
        #expect(!StoreFiles.urls(of: location.databaseURL(for: key)).contains(where: StoreFixture.exists))
    }

    @Test func purgeByKeyRemovesAClosedStore() async throws {
        let directory = try TemporaryDirectory()
        let location = StoreLocation(storesDirectory: directory.url, widgetsAvailable: true)
        let store = try GRDBTaskoidStore.open(location: location, identity: StoreFixture.identity)
        try await StoreFixture.publish(seq: 1, to: store)
        try store.close()

        try GRDBTaskoidStore.purge(location: location, key: StoreFixture.identity.key)
        #expect(!StoreFiles.urls(of: location.databaseURL(for: StoreFixture.identity.key)).contains(where: StoreFixture.exists))
    }
}

struct StoreKeying {
    @Test func keyIsTheHexDigestOfOriginPrincipalAndWorkspace() {
        let key = StoreFixture.identity.key
        #expect(key.rawValue == "a054bd83c90b0aa4a84c45b8c0bb71e9312320562431db42288ea39727003694")
        #expect(StoreKey(rawValue: key.rawValue) == key)
        #expect(StoreKey(rawValue: key.rawValue.uppercased()) == nil)
        #expect(StoreKey(rawValue: "abc") == nil)
        let other = StoreIdentity(origin: StoreFixture.identity.origin, principalId: StoreFixture.identity.principalId, workspaceId: "wsp_other")
        #expect(other.key != key)
    }

    @Test func activeKeyLivesInTheSuiteDefaults() throws {
        let suiteName = "taskoid.store.tests.\(UUID().uuidString)"
        defer { UserDefaults.standard.removePersistentDomain(forName: suiteName) }
        let active = ActiveStoreKey(suiteName: suiteName)
        #expect(active.current == nil)
        active.activate(StoreFixture.identity.key)
        #expect(active.current == StoreFixture.identity.key)
        #expect(UserDefaults(suiteName: suiteName)?.string(forKey: ActiveStoreKey.defaultsKey) == StoreFixture.identity.key.rawValue)
        active.clear()
        #expect(active.current == nil)
    }

    @Test func groupContainerHostsTheStoresAndEnablesWidgets() throws {
        let container = URL(filePath: "/container", directoryHint: .isDirectory)
        let location = try StoreLocation.resolve(appGroup: "group.test", groupContainer: { _ in container }, applicationSupport: { container })
        #expect(location.widgetsAvailable)
        #expect(location.storesDirectory.path(percentEncoded: false).hasSuffix("/container/Library/Application Support/Taskoid/stores/"))
    }

    @Test func missingGroupContainerFallsBackToApplicationSupportWithoutWidgets() throws {
        let support = URL(filePath: "/support", directoryHint: .isDirectory)
        let location = try StoreLocation.resolve(appGroup: "group.test", groupContainer: { _ in nil }, applicationSupport: { support })
        #expect(!location.widgetsAvailable)
        #expect(location.storesDirectory.path(percentEncoded: false) == "/support/Taskoid/stores/")
        #expect(location.databaseURL(for: StoreFixture.identity.key).lastPathComponent == "\(StoreFixture.identity.key.rawValue).sqlite")
    }
}
