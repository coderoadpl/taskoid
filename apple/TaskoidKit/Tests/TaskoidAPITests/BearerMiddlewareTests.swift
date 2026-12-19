import Foundation
import HTTPTypes
import OpenAPIRuntime
import Synchronization
import Testing
@testable import TaskoidAPI

struct BearerMiddlewareTests {
    private let baseURL = URL(fileURLWithPath: "/")

    @Test func attachesTheCurrentAccessToken() async throws {
        let authorizer = StubAuthorizer(current: "tkat_current", refreshed: "tkat_next")
        let sent = Mutex<[String?]>([])
        let (response, _) = try await BearerMiddleware(authorizer: authorizer).intercept(
            HTTPRequest(method: .get, scheme: nil, authority: nil, path: "/api/v1/me"), body: nil, baseURL: baseURL, operationID: "currentMe"
        ) { request, _, _ in
            sent.withLock { $0.append(request.headerFields[.authorization]) }
            return (HTTPResponse(status: .ok), nil)
        }
        #expect(response.status == .ok)
        #expect(sent.withLock { $0 } == ["Bearer tkat_current"])
        #expect(authorizer.rejected.withLock { $0 }.isEmpty)
    }

    @Test func refreshesOnceAfterARejectionAndRetries() async throws {
        let authorizer = StubAuthorizer(current: "tkat_current", refreshed: "tkat_next")
        let sent = Mutex<[String?]>([])
        let (response, _) = try await BearerMiddleware(authorizer: authorizer).intercept(
            HTTPRequest(method: .get, scheme: nil, authority: nil, path: "/api/v1/me"), body: nil, baseURL: baseURL, operationID: "currentMe"
        ) { request, _, _ in
            let header = request.headerFields[.authorization]
            sent.withLock { $0.append(header) }
            return (HTTPResponse(status: .unauthorized), nil)
        }
        #expect(response.status == .unauthorized)
        #expect(sent.withLock { $0 } == ["Bearer tkat_current", "Bearer tkat_next"])
        #expect(authorizer.rejected.withLock { $0 } == ["tkat_current"])
    }

    @Test func neverReplaysASingleUseBody() async throws {
        let authorizer = StubAuthorizer(current: "tkat_current", refreshed: "tkat_next")
        let calls = Mutex(0)
        let body = HTTPBody(AsyncStream<ArraySlice<UInt8>> { $0.finish() }, length: .unknown, iterationBehavior: .single)
        let (response, _) = try await BearerMiddleware(authorizer: authorizer).intercept(
            HTTPRequest(method: .post, scheme: nil, authority: nil, path: "/api/v1/tasks"), body: body, baseURL: baseURL, operationID: "tasksCreate"
        ) { _, _, _ in
            calls.withLock { $0 += 1 }
            return (HTTPResponse(status: .unauthorized), nil)
        }
        #expect(response.status == .unauthorized)
        #expect(calls.withLock { $0 } == 1)
        #expect(authorizer.rejected.withLock { $0 }.isEmpty)
    }

    @Test(arguments: ["", "tkat_bad\r\nX-Injected: 1", "tkat_spaced token"])
    func refusesTokensThatCannotFormAHeader(token: String) async throws {
        let authorizer = StubAuthorizer(current: token, refreshed: token)
        let calls = Mutex(0)
        await #expect(throws: TaskoidProtocolError.self) {
            _ = try await BearerMiddleware(authorizer: authorizer).intercept(
                HTTPRequest(method: .get, scheme: nil, authority: nil, path: "/api/v1/me"), body: nil, baseURL: baseURL, operationID: "currentMe"
            ) { _, _, _ in
                calls.withLock { $0 += 1 }
                return (HTTPResponse(status: .ok), nil)
            }
        }
        #expect(calls.withLock { $0 } == 0)
    }
}

private final class StubAuthorizer: TaskoidBearerAuthorizer, Sendable {
    let current: String
    let refreshed: String
    let rejected = Mutex<[String]>([])

    init(current: String, refreshed: String) {
        self.current = current
        self.refreshed = refreshed
    }

    func accessToken() async throws -> String { current }

    func refreshAccessToken(rejected token: String) async throws -> String {
        rejected.withLock { $0.append(token) }
        return refreshed
    }
}
