import Foundation
import TaskoidSync
import Testing

private struct RecordedSyncCodes: Decodable {
    let retryable: [String]
    let accessLost: [String]
    let ambiguousDenial: [String]
}

@Test func exportsAllThreeSyncCodeLists() throws {
    let url = try #require(Bundle.module.url(forResource: "sync-codes", withExtension: "json", subdirectory: "Fixtures"))
    let codes = try JSONDecoder().decode(RecordedSyncCodes.self, from: Data(contentsOf: url))
    #expect(SyncCodes.retryable.sorted() == codes.retryable.sorted())
    #expect(SyncCodes.accessLost.sorted() == codes.accessLost.sorted())
    #expect(SyncCodes.ambiguousDenial.sorted() == codes.ambiguousDenial.sorted())
}
