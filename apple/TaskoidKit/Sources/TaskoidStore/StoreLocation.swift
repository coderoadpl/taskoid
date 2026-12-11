import Foundation
import os

package struct StoreLocation: Hashable, Sendable {
    package static let storesPath = ["Library", "Application Support", "Taskoid", "stores"]
    private static let fallbackStoresPath = ["Taskoid", "stores"]
    private static let logger = Logger(subsystem: "pl.coderoad.taskoid", category: "store")

    package let storesDirectory: URL
    package let widgetsAvailable: Bool

    package init(storesDirectory: URL, widgetsAvailable: Bool) {
        self.storesDirectory = storesDirectory
        self.widgetsAvailable = widgetsAvailable
    }

    package static func resolve(
        appGroup: String,
        groupContainer: (String) -> URL? = { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) },
        applicationSupport: () throws -> URL = {
            try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        }
    ) throws -> StoreLocation {
        if let shared = shared(appGroup: appGroup, groupContainer: groupContainer) { return shared }
        logger.notice("No App Group container for \(appGroup, privacy: .public); the store falls back to Application Support and widgets are unavailable.")
        return local(applicationSupport: try applicationSupport())
    }

    package static func shared(
        appGroup: String,
        groupContainer: (String) -> URL? = { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }
    ) -> StoreLocation? {
        groupContainer(appGroup).map { StoreLocation(storesDirectory: appending(storesPath, to: $0), widgetsAvailable: true) }
    }

    package static func local() throws -> StoreLocation {
        local(applicationSupport: try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                             appropriateFor: nil, create: true))
    }

    private static func local(applicationSupport: URL) -> StoreLocation {
        StoreLocation(storesDirectory: appending(fallbackStoresPath, to: applicationSupport), widgetsAvailable: false)
    }

    package func databaseURL(for key: StoreKey) -> URL {
        storesDirectory.appending(path: "\(key.rawValue).sqlite", directoryHint: .notDirectory)
    }

    private static func appending(_ components: [String], to base: URL) -> URL {
        components.reduce(base) { $0.appending(path: $1, directoryHint: .isDirectory) }
    }
}

package enum StoreFiles {
    package static let suffixes = ["", "-wal", "-shm"]

    package static func urls(of databaseURL: URL) -> [URL] {
        suffixes.map { URL(filePath: databaseURL.path(percentEncoded: false) + $0) }
    }
}
