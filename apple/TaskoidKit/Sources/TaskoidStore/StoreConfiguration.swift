import Foundation
import GRDB
import SQLite3

package struct StoreOptions: Hashable, Sendable {
    package var observesSuspensionNotifications: Bool

    package init(observesSuspensionNotifications: Bool = true) {
        self.observesSuspensionNotifications = observesSuspensionNotifications
    }
}

package enum StoreError: Error, Equatable, Sendable {
    case identityMismatch
    case schemaTooNew
    case coordinationFailed(String)
}

package enum StoreFailure: Equatable, Sendable {
    case busy
    case locked
    case suspended
    case other

    package init(_ error: any Error) {
        guard let databaseError = error as? DatabaseError else {
            self = .other
            return
        }
        switch databaseError.resultCode {
        case .SQLITE_BUSY: self = .busy
        case .SQLITE_LOCKED: self = .locked
        case .SQLITE_INTERRUPT, .SQLITE_ABORT: self = .suspended
        default: self = .other
        }
    }
}

package enum StoreSuspension {
    package static func suspend() {
        NotificationCenter.default.post(name: Database.suspendNotification, object: nil)
    }

    package static func resume() {
        NotificationCenter.default.post(name: Database.resumeNotification, object: nil)
    }
}

enum StoreConfiguration {
    static let busyTimeout: TimeInterval = 5

    static func make(readonly: Bool, options: StoreOptions = StoreOptions()) -> Configuration {
        var configuration = Configuration()
        configuration.readonly = readonly
        configuration.busyMode = .timeout(busyTimeout)
        configuration.observesSuspensionNotifications = !readonly && options.observesSuspensionNotifications
        configuration.prepareDatabase { db in
            if !db.configuration.readonly {
                try persistWAL(db)
            }
            try db.execute(sql: "PRAGMA foreign_keys = ON")
            try db.execute(sql: "PRAGMA synchronous = NORMAL")
        }
        return configuration
    }

    // Read-only widget connections fail when the -wal and -shm files are missing, and SQLite may delete
    // them when the last writer closes; persistent WAL keeps them (GRDB "Sharing a Database").
    private static func persistWAL(_ db: Database) throws {
        var flag: CInt = 1
        let code = withUnsafeMutablePointer(to: &flag) { pointer in
            sqlite3_file_control(db.sqliteConnection, nil, SQLITE_FCNTL_PERSIST_WAL, pointer)
        }
        guard code == SQLITE_OK else {
            throw DatabaseError(resultCode: ResultCode(rawValue: code))
        }
    }
}

enum FileCoordination {
    static func write<T>(
        _ url: URL,
        options: NSFileCoordinator.WritingOptions = .forMerging,
        _ body: (URL) throws -> T
    ) throws -> T {
        var outcome: Result<T, any Error>?
        var coordinationError: NSError?
        NSFileCoordinator(filePresenter: nil).coordinate(writingItemAt: url, options: options, error: &coordinationError) { url in
            outcome = Result { try body(url) }
        }
        return try unwrap(outcome, coordinationError)
    }

    static func move<T>(_ source: URL, to destination: URL, _ body: (URL, URL) throws -> T) throws -> T {
        var outcome: Result<T, any Error>?
        var coordinationError: NSError?
        NSFileCoordinator(filePresenter: nil).coordinate(writingItemAt: source, options: .forDeleting,
                                                         writingItemAt: destination, options: .forMerging,
                                                         error: &coordinationError) { source, destination in
            outcome = Result { try body(source, destination) }
        }
        return try unwrap(outcome, coordinationError)
    }

    static func read<T>(_ url: URL, _ body: (URL) throws -> T) throws -> T {
        var outcome: Result<T, any Error>?
        var coordinationError: NSError?
        NSFileCoordinator(filePresenter: nil).coordinate(readingItemAt: url, options: .withoutChanges, error: &coordinationError) { url in
            outcome = Result { try body(url) }
        }
        return try unwrap(outcome, coordinationError)
    }

    private static func unwrap<T>(_ outcome: Result<T, any Error>?, _ coordinationError: NSError?) throws -> T {
        if let coordinationError {
            throw coordinationError
        }
        guard let outcome else {
            throw StoreError.coordinationFailed("the file coordinator did not run the accessor")
        }
        return try outcome.get()
    }
}
