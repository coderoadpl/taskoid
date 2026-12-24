import GRDB

package enum StoreSchema {
    package static let version = 5
    package static let migrationIdentifiers = ["v1", "v2", "v3", "v4", "v5"]

    package static let projectionTables = [
        "project", "status", "section", "label", "task", "epic", "comment", "task_relation", "task_label",
    ]

    package static let tables = ["meta"] + projectionTables + [
        "task_fts", "read_model", "outbox",
    ] + WidgetKind.allCases.map(\.tableName) + ["reminder_schedule", "widget_project_tasks", "widget_project_catalog"]

    package static var migrator: DatabaseMigrator {
        var migrator = DatabaseMigrator()
        migrator.registerMigration("v1", migrate: createVersion1)
        migrator.registerMigration("v2") { db in
            try db.execute(sql: """
                ALTER TABLE outbox ADD COLUMN receiptBinding TEXT;
                ALTER TABLE outbox ADD COLUMN quickCreatePrepared INTEGER NOT NULL DEFAULT 0;
                UPDATE meta SET value = '2' WHERE key = 'schemaVersion';
                """)
        }
        migrator.registerMigration("v3") { db in
            try db.execute(sql: """
                CREATE TABLE widget_project_catalog (
                    id TEXT PRIMARY KEY NOT NULL,
                    name TEXT NOT NULL,
                    isInbox INTEGER NOT NULL
                );
                CREATE INDEX widget_project_catalog_default ON widget_project_catalog(isInbox DESC, name, id);
                CREATE TABLE widget_project_tasks (
                    projectId TEXT NOT NULL,
                    position INTEGER NOT NULL,
                    entityId TEXT NOT NULL,
                    title TEXT NOT NULL,
                    subtitle TEXT,
                    deepLink TEXT,
                    json BLOB,
                    PRIMARY KEY (projectId, position)
                ) WITHOUT ROWID;
                CREATE INDEX widget_project_tasks_entityId ON widget_project_tasks(entityId);
                UPDATE meta SET value = '3' WHERE key = 'schemaVersion';
                """)
        }
        migrator.registerMigration("v4") { db in
            try db.execute(sql: """
                ALTER TABLE outbox ADD COLUMN retryAt INTEGER;
                ALTER TABLE outbox ADD COLUMN serverFailures INTEGER NOT NULL DEFAULT 0;
                UPDATE meta SET value = '4' WHERE key = 'schemaVersion';
                """)
        }
        migrator.registerMigration("v5", migrate: allowProjectEpicAndCommentWrites)
        return migrator
    }

    private static func allowProjectEpicAndCommentWrites(_ db: Database) throws {
        let columns = """
            id, clientMutationId, kind, payload, rawText, state, blockReason, attempts, firstAttemptAt, leaseOwner, leaseUntil,
            lastErrorCode, createdAt, ackResult, receiptBinding, quickCreatePrepared, retryAt, serverFailures
            """
        try db.execute(sql: """
            CREATE TABLE outbox_v5 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                clientMutationId TEXT NOT NULL UNIQUE,
                kind TEXT NOT NULL CHECK (kind IN (
                    'quickCapture', 'createTask', 'updateTask', 'completeTask', 'reopenTask', 'addComment', 'updateComment', 'deleteComment',
                    'createProject', 'updateProject', 'createEpic', 'updateEpic', 'transitionEpic'
                )),
                payload BLOB NOT NULL,
                rawText TEXT,
                state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'attempted', 'acknowledged', 'blocked', 'needsReview')),
                blockReason TEXT,
                attempts INTEGER NOT NULL DEFAULT 0,
                firstAttemptAt INTEGER,
                leaseOwner TEXT,
                leaseUntil INTEGER,
                lastErrorCode TEXT,
                createdAt INTEGER NOT NULL,
                ackResult BLOB,
                receiptBinding TEXT,
                quickCreatePrepared INTEGER NOT NULL DEFAULT 0,
                retryAt INTEGER,
                serverFailures INTEGER NOT NULL DEFAULT 0
            );
            INSERT INTO outbox_v5 (\(columns)) SELECT \(columns) FROM outbox;
            DELETE FROM sqlite_sequence WHERE name = 'outbox_v5';
            INSERT INTO sqlite_sequence (name, seq) SELECT 'outbox_v5', seq FROM sqlite_sequence WHERE name = 'outbox';
            DROP TABLE outbox;
            ALTER TABLE outbox_v5 RENAME TO outbox;
            CREATE INDEX outbox_state_id ON outbox(state, id);
            UPDATE meta SET value = '5' WHERE key = 'schemaVersion';
            """)
    }

    private static func createVersion1(_ db: Database) throws {
        try db.execute(sql: """
            CREATE TABLE meta (
                key TEXT PRIMARY KEY NOT NULL,
                value TEXT
            );
            CREATE TABLE project (
                id TEXT PRIMARY KEY NOT NULL,
                parentId TEXT,
                name TEXT NOT NULL,
                isInbox INTEGER NOT NULL DEFAULT 0,
                archivedAt TEXT,
                updatedAt TEXT,
                json BLOB NOT NULL
            );
            CREATE INDEX project_parentId ON project(parentId);
            CREATE TABLE status (
                id TEXT PRIMARY KEY NOT NULL,
                projectId TEXT NOT NULL,
                rank TEXT NOT NULL,
                statusCategory TEXT NOT NULL,
                json BLOB NOT NULL
            );
            CREATE INDEX status_projectId_rank ON status(projectId, rank);
            CREATE TABLE section (
                id TEXT PRIMARY KEY NOT NULL,
                projectId TEXT NOT NULL,
                rank TEXT NOT NULL,
                updatedAt TEXT,
                json BLOB NOT NULL
            );
            CREATE INDEX section_projectId_rank ON section(projectId, rank);
            CREATE TABLE label (
                id TEXT PRIMARY KEY NOT NULL,
                name TEXT NOT NULL,
                updatedAt TEXT,
                json BLOB NOT NULL
            );
            CREATE TABLE task (
                id TEXT PRIMARY KEY NOT NULL,
                projectId TEXT NOT NULL,
                statusId TEXT,
                sectionId TEXT,
                parentId TEXT,
                epicId TEXT,
                rank TEXT NOT NULL,
                statusCategory TEXT NOT NULL,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                dueDate TEXT,
                dueAt TEXT,
                dueTz TEXT,
                updatedAt TEXT,
                json BLOB NOT NULL
            );
            CREATE INDEX task_projectId_rank ON task(projectId, rank);
            CREATE INDEX task_statusId ON task(statusId);
            CREATE INDEX task_sectionId ON task(sectionId);
            CREATE INDEX task_parentId ON task(parentId);
            CREATE INDEX task_epicId ON task(epicId);
            CREATE INDEX task_statusCategory ON task(statusCategory);
            CREATE INDEX task_dueDate ON task(dueDate);
            CREATE INDEX task_dueAt ON task(dueAt);
            CREATE TABLE epic (
                id TEXT PRIMARY KEY NOT NULL,
                rank TEXT NOT NULL,
                state TEXT NOT NULL,
                startOn TEXT,
                targetOn TEXT,
                updatedAt TEXT,
                json BLOB NOT NULL
            );
            CREATE INDEX epic_rank ON epic(rank);
            CREATE TABLE comment (
                id TEXT PRIMARY KEY NOT NULL,
                taskId TEXT NOT NULL,
                createdAt TEXT NOT NULL,
                json BLOB NOT NULL
            );
            CREATE INDEX comment_taskId_createdAt ON comment(taskId, createdAt);
            CREATE TABLE task_relation (
                id TEXT PRIMARY KEY NOT NULL,
                taskId TEXT NOT NULL,
                relatedTaskId TEXT NOT NULL,
                kind TEXT NOT NULL,
                json BLOB NOT NULL
            );
            CREATE INDEX task_relation_taskId ON task_relation(taskId);
            CREATE INDEX task_relation_relatedTaskId ON task_relation(relatedTaskId);
            CREATE TABLE task_label (
                taskId TEXT NOT NULL,
                labelId TEXT NOT NULL,
                PRIMARY KEY (taskId, labelId)
            );
            CREATE INDEX task_label_labelId ON task_label(labelId);
            CREATE TABLE read_model (
                kind TEXT NOT NULL,
                key TEXT NOT NULL,
                json BLOB NOT NULL,
                fetchedAt INTEGER NOT NULL,
                PRIMARY KEY (kind, key)
            );
            CREATE TABLE outbox (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                clientMutationId TEXT NOT NULL UNIQUE,
                kind TEXT NOT NULL CHECK (kind IN ('quickCapture', 'createTask', 'updateTask', 'completeTask', 'reopenTask', 'addComment')),
                payload BLOB NOT NULL,
                rawText TEXT,
                state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'attempted', 'acknowledged', 'blocked', 'needsReview')),
                blockReason TEXT,
                attempts INTEGER NOT NULL DEFAULT 0,
                firstAttemptAt INTEGER,
                leaseOwner TEXT,
                leaseUntil INTEGER,
                lastErrorCode TEXT,
                createdAt INTEGER NOT NULL,
                ackResult BLOB
            );
            CREATE INDEX outbox_state_id ON outbox(state, id);
            CREATE TABLE reminder_schedule (
                notificationId TEXT PRIMARY KEY NOT NULL,
                taskId TEXT NOT NULL,
                fireAt INTEGER NOT NULL,
                contentHash TEXT NOT NULL
            );
            CREATE INDEX reminder_schedule_taskId ON reminder_schedule(taskId);
            """)
        for kind in WidgetKind.allCases {
            try db.execute(sql: """
                CREATE TABLE \(kind.tableName) (
                    position INTEGER PRIMARY KEY NOT NULL,
                    entityId TEXT NOT NULL,
                    title TEXT NOT NULL,
                    subtitle TEXT,
                    deepLink TEXT,
                    json BLOB
                )
                """)
        }
        try db.create(virtualTable: "task_fts", using: FTS5()) { table in
            table.synchronize(withTable: "task")
            table.column("title")
            table.column("description")
        }
        try db.execute(
            sql: "INSERT INTO meta (key, value) VALUES (?, ?)",
            arguments: [MetaKey.schemaVersion.rawValue, "1"]
        )
    }
}
