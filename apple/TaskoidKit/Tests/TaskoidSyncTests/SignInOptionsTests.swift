import Foundation
import Synchronization
import TaskoidSync
import Testing

@Suite(.serialized) struct SignInOptionsTests {
    private let origin = URL(string: "https://taskoid.invalid")!

    @Test(arguments: [
        (#"{"googleEnabled":false}"#, SignInOptions.dormant),
        (#"{"googleEnabled":false,"signIn":{"policy":"open","together":false}}"#, SignInOptions.dormant),
        (#"{"googleEnabled":false,"signIn":{"policy":"open","together":true}}"#, SignInOptions(policy: .open, together: true)),
        (#"{"googleEnabled":true,"signIn":{"policy":"together-only","together":true}}"#, SignInOptions(policy: .togetherOnly, together: true)),
    ])
    func discoversTheSignInOptions(config: String, expected: SignInOptions) async throws {
        let options = try await SignInConfigProtocol.serving(status: 200, body: #"{"ok":true,"data":\#(config)}"#) { session in
            try await SignInOptions.discover(origin, session: session)
        }
        #expect(options == expected)
    }

    @Test func aSignInDenialKeepsItsKindInsteadOfBecomingAnHTTPDenial() async throws {
        let body = Self.problem("sign_in_denied", status: 403)
        await #expect(throws: SyncError.problem(.signInDenied)) {
            try await SignInConfigProtocol.serving(status: 403, body: body) { try await SignInOptions.discover(origin, session: $0) }
        }
    }

    @Test func anUnavailableUpstreamIsNotTheRetryableUnavailable() async throws {
        let body = Self.problem("sign_in_unavailable", status: 503)
        await #expect(throws: SyncError.problem(.signInUnavailable)) {
            try await SignInConfigProtocol.serving(status: 503, body: body) { try await SignInOptions.discover(origin, session: $0) }
        }
    }

    @Test func aRedirectIsNotAConfig() async throws {
        await #expect(throws: SyncError.invalidResponse) {
            try await SignInConfigProtocol.serving(status: 302, body: "") { try await SignInOptions.discover(origin, session: $0) }
        }
    }

    @Test func refusesAnOriginThatIsNotPinnable() async {
        let path = URL(string: "https://taskoid.invalid/app")!
        await #expect(throws: SyncError.invalidOrigin) { try await SignInOptions.discover(path) }
    }

    @Test func signInCodesAreNeverRetriedOrTreatedAsWorkspaceLoss() {
        for code in ["sign_in_denied", "sign_in_unavailable"] {
            #expect(!SyncCodes.retryable.contains(code))
            #expect(!SyncCodes.accessLost.contains(code))
            #expect(!SyncCodes.ambiguousDenial.contains(code))
        }
    }

    @Test func dormantOptionsOfferNoBrowserSignIn() throws {
        #expect(try SignInOptions.dormant.browserSignInURL(origin: origin) == nil)
        #expect(try SignInOptions(policy: .togetherOnly, together: false).browserSignInURL(origin: origin) == nil)
    }

    @Test(arguments: [
        ("https://taskoid.invalid", "https://taskoid.invalid/login"),
        ("HTTPS://Taskoid.INVALID:443/", "https://taskoid.invalid/login"),
        ("https://taskoid.invalid:8443", "https://taskoid.invalid:8443/login"),
    ])
    func buildsTheBrowserSignInOnThePinnedOriginOnly(value: String, expected: String) throws {
        let pinned = try #require(URL(string: value))
        let url = try #require(try SignInOptions(policy: .open, together: true).browserSignInURL(origin: pinned))
        #expect(url.absoluteString == expected)
    }

    @Test(arguments: ["https://user:secret@taskoid.invalid", "https://taskoid.invalid/api/auth/together/callback",
                     "https://taskoid.invalid/?callbackURL=https://evil.invalid", "https://taskoid.invalid/#fragment",
                     "taskoid://oauth/callback", "javascript:alert(1)"])
    func refusesABrowserSignInOffTheOrigin(value: String) throws {
        let candidate = try #require(URL(string: value))
        #expect(throws: SyncError.invalidOrigin) {
            try SignInOptions(policy: .togetherOnly, together: true).browserSignInURL(origin: candidate)
        }
    }

    @Test func refusesACleartextBrowserSignInOutsideLoopback() throws {
        let cleartext = try #require(URL(string: "http://taskoid.invalid"))
        #expect(throws: SyncError.httpsRequired) {
            try SignInOptions(policy: .open, together: true).browserSignInURL(origin: cleartext)
        }
    }

    private static func problem(_ code: String, status: Int) -> String {
        #"""
        {"ok":false,"code":"\#(code)","type":"https://example.test/errors#\#(code)","title":"\#(code)","status":\#(status),
        "detail":"Sign-in failed","instance":"/api/config","requestId":"fixture","retryable":false,"details":{"reason":"upstream"}}
        """#
    }
}

private final class SignInConfigProtocol: URLProtocol, @unchecked Sendable {
    private static let reply = Mutex<(status: Int, body: String)>((200, ""))

    static func serving<Value>(status: Int, body: String, _ operation: (URLSession) async throws -> Value) async throws -> Value {
        reply.withLock { $0 = (status, body) }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Self.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        return try await operation(session)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            let url = try #require(request.url)
            try #require(url.path() == "/api/config" && request.httpMethod == "GET")
            let (status, body) = Self.reply.withLock { $0 }
            let response = try #require(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil,
                                                        headerFields: ["Content-Type": "application/json"]))
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
