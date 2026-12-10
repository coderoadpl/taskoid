import Foundation
import TaskoidSync
import Testing

@Suite struct HTTPSyncTransportTests {
    @Test(arguments: ["http://taskoid.example.test", "http://192.168.1.5", "http://127.0.0.2", "http://localhost.example.test"])
    func rejectsCleartextOutsideLoopback(origin: String) {
        #expect(throws: SyncError.httpsRequired) { try HTTPSyncTransport.origin(origin) }
    }

    @Test(arguments: ["http://localhost:46317", "http://127.0.0.1:46317", "http://[::1]:46317"])
    func allowsOnlyDebugLoopbackHTTP(origin: String) throws {
        #if DEBUG
        #expect(try HTTPSyncTransport.origin(origin).absoluteString == origin)
        #else
        #expect(throws: SyncError.httpsRequired) { try HTTPSyncTransport.origin(origin) }
        #endif
    }

    @Test(arguments: ["https://name:password@taskoid.example.test", "https://taskoid.example.test/api",
                     "https://taskoid.example.test/?a=b", "https://taskoid.example.test/#part", "file:///tmp/taskoid"])
    func rejectsValuesThatAreNotOrigins(origin: String) {
        #expect(throws: SyncError.invalidOrigin) { try HTTPSyncTransport.origin(origin) }
    }

    @Test func canonicalizesAnHTTPSOrigin() throws {
        #expect(try HTTPSyncTransport.origin("HTTPS://TASKOID.example.test:443/").absoluteString == "https://taskoid.example.test")
    }
}
