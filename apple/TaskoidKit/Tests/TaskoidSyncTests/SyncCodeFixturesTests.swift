import Foundation
import Testing

private struct SyncCodes: Decodable {
    let retryable: [String]
    let accessLost: [String]
    let ambiguousDenial: [String]
}

@Test func exportsAllThreeSyncCodeLists() throws {
    let url = try #require(Bundle.module.url(forResource: "sync-codes", withExtension: "json", subdirectory: "Fixtures"))
    let codes = try JSONDecoder().decode(SyncCodes.self, from: Data(contentsOf: url))
    #expect(!codes.retryable.isEmpty)
    #expect(!codes.accessLost.isEmpty)
    #expect(!codes.ambiguousDenial.isEmpty)
}
