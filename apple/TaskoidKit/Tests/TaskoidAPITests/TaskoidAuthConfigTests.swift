import Foundation
import Synchronization
import Testing
@testable import TaskoidAPI

@Suite struct TaskoidAuthConfigTests {
    private func success(_ data: String) -> Data { Data(#"{"ok":true,"data":\#(data)}"#.utf8) }

    @Test func legacyConfigWithoutSignInIsDormant() throws {
        let config = try TaskoidAuthConfig.decode(status: 200, body: success(#"{"googleEnabled":true}"#))
        #expect(config == .init(googleEnabled: true, signIn: .dormant))
        #expect(config.signIn == .init(policy: .open, together: false))
    }

    @Test(arguments: [
        (#"{"policy":"open","together":false}"#, TaskoidSignInConfig(policy: .open, together: false)),
        (#"{"policy":"open","together":true}"#, TaskoidSignInConfig(policy: .open, together: true)),
        (#"{"policy":"together-only","together":true}"#, TaskoidSignInConfig(policy: .togetherOnly, together: true)),
        (#"{}"#, TaskoidSignInConfig.dormant),
    ])
    func decodesTheSignInBlock(block: String, expected: TaskoidSignInConfig) throws {
        let config = try TaskoidAuthConfig.decode(status: 200, body: success(#"{"googleEnabled":false,"signIn":\#(block)}"#))
        #expect(config.signIn == expected)
        #expect(!config.googleEnabled)
    }

    @Test func anUnrecognizedPolicyFailsClosed() throws {
        let config = try TaskoidAuthConfig.decode(status: 200, body: success(#"{"googleEnabled":false,"signIn":{"policy":"passkey-only","together":false}}"#))
        #expect(config.signIn.policy == .togetherOnly)
    }

    @Test func rejectsAMalformedSuccessEnvelope() {
        #expect(throws: TaskoidProtocolError.invalidSuccessEnvelope) {
            try TaskoidAuthConfig.decode(status: 200, body: Data(#"{"ok":false,"data":{"googleEnabled":false}}"#.utf8))
        }
        #expect(throws: TaskoidProtocolError.invalidSuccessEnvelope) {
            try TaskoidAuthConfig.decode(status: 200, body: Data("<html></html>".utf8))
        }
    }

    @Test func rejectsAnErrorStatusWithoutAMatchingProblem() {
        #expect(throws: TaskoidProtocolError.invalidProblem(status: 404)) {
            try TaskoidAuthConfig.decode(status: 404, body: Data("Not Found".utf8))
        }
        #expect(throws: TaskoidProtocolError.invalidProblem(status: 302)) {
            try TaskoidAuthConfig.decode(status: 302, body: Data())
        }
    }

    @Test(arguments: [("sign_in_denied", 403, TaskoidError.signInDenied), ("sign_in_unavailable", 503, .signInUnavailable)])
    func decodesSignInProblemsAsNonRetryable(code: String, status: Int, kind: TaskoidError) throws {
        let body = Data(#"""
            {"ok":false,"code":"\#(code)","type":"https://example.test/errors#\#(code)","title":"\#(code)","status":\#(status),
            "detail":"Sign-in failed","instance":"/api/auth/together/callback","requestId":"fixture","retryable":false,
            "details":{"reason":"subject_mismatch"}}
            """#.utf8)
        do {
            _ = try TaskoidAuthConfig.decode(status: status, body: body)
            Issue.record("Accepted \(code)")
        } catch let error as TaskoidProblemError {
            #expect(error.kind == kind)
            #expect(error.kind.code == code)
            #expect(!error.problem.retryable)
        }
    }

    @Test func fetchesTheUnauthenticatedConfigFromTheOrigin() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AuthConfigProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let origin = try #require(URL(string: "https://taskoid.invalid"))
        let config = try await TaskoidAuthConfig.fetch(origin: origin, session: session)
        #expect(config.signIn == .init(policy: .togetherOnly, together: true))
        let request = try #require(AuthConfigProtocol.requests.withLock { $0.first })
        #expect(request.url?.absoluteString == "https://taskoid.invalid/api/config")
        #expect(request.httpMethod == "GET")
        #expect(request.value(forHTTPHeaderField: "x-tenant") == nil)
        #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
    }
}

private final class AuthConfigProtocol: URLProtocol, @unchecked Sendable {
    static let requests = Mutex<[URLRequest]>([])

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            let url = try #require(request.url)
            Self.requests.withLock { $0.append(request) }
            let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                                        headerFields: ["Content-Type": "application/json"]))
            let body = Data(#"{"ok":true,"data":{"googleEnabled":false,"signIn":{"policy":"together-only","together":true}}}"#.utf8)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: body)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
