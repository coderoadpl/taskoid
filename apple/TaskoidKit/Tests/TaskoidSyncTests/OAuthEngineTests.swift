import Foundation
import Testing
@testable import TaskoidSync

@Suite struct OAuthPKCETests {
    @Test func matchesTheRFC7636S256Vector() throws {
        let pkce = try OAuthPKCE(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        #expect(pkce.challenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
        #expect(OAuthPKCE.method == "S256")
    }

    @Test func generatesUniqueHighEntropyVerifiers() throws {
        let first = OAuthPKCE.generate(), second = OAuthPKCE.generate()
        let alphabet = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
        #expect(first.verifier.count == 43 && first.challenge.count == 43)
        #expect(first.verifier.allSatisfy(alphabet.contains) && first.challenge.allSatisfy(alphabet.contains))
        #expect(first.verifier != second.verifier && first.challenge != second.challenge)
        #expect(try OAuthPKCE(verifier: first.verifier) == first)
        #expect(OAuthPKCE.randomToken() != OAuthPKCE.randomToken())
    }

    @Test(arguments: [String(repeating: "a", count: 42), String(repeating: "a", count: 129),
                      String(repeating: "a", count: 42) + "+", String(repeating: "a", count: 42) + " ", String(repeating: "ą", count: 43)])
    func rejectsVerifiersOutsideRFC7636(verifier: String) {
        #expect(throws: OAuthFailure.invalidVerifier) { try OAuthPKCE(verifier: verifier) }
    }
}

@Suite struct OAuthAuthorizationTests {
    private let state = "state-\(UUID().uuidString)"
    private let code = OAuthFixture.token("tkac", 7)

    private func request() throws -> OAuthAuthorizationRequest {
        try OAuthAuthorizationRequest(endpoints: OAuthFixture.endpoints, pkce: .generate(), state: state)
    }

    private func callback(_ query: String) throws -> URL {
        try #require(URL(string: "taskoid://oauth/callback?\(query)"))
    }

    @Test func buildsAnS256AuthorizationRequestForThePublicAppleClient() throws {
        let request = try request()
        let parts = try #require(URLComponents(url: request.url, resolvingAgainstBaseURL: false))
        let query = Dictionary(uniqueKeysWithValues: (parts.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        #expect(parts.scheme == "https" && parts.host == "taskoid.example.test" && parts.path == "/oauth/authorize")
        #expect(query["response_type"] == "code")
        #expect(query["client_id"] == "taskoid-apple")
        #expect(query["redirect_uri"] == "taskoid://oauth/callback")
        #expect(query["code_challenge_method"] == "S256")
        #expect(query["code_challenge"] == request.pkce.challenge)
        #expect(query["state"] == state)
        #expect(query["resource"] == "https://taskoid.example.test")
        #expect(query["scope"]?.split(separator: " ").contains("tasks:read") == true)
        #expect(query["code_verifier"] == nil)
        #expect(!request.url.absoluteString.contains("plain"))
        #expect(request.url.absoluteString.contains("redirect_uri=taskoid%3A%2F%2Foauth%2Fcallback"))
    }

    @Test func acceptsTheExactCallbackWithMatchingStateAndIssuer() throws {
        let request = try request()
        let url = try callback("code=\(code)&state=\(state)&iss=https%3A%2F%2Ftaskoid.example.test")
        #expect(try request.code(fromCallback: url) == code)
    }

    @Test func failsClosedOnAStateMismatchEvenWhenTheCallbackCarriesAnError() throws {
        let request = try request()
        #expect(throws: OAuthFailure.stateMismatch) {
            try request.code(fromCallback: callback("code=\(code)&state=other&iss=https%3A%2F%2Ftaskoid.example.test"))
        }
        #expect(throws: OAuthFailure.stateMismatch) {
            try request.code(fromCallback: callback("code=\(code)&iss=https%3A%2F%2Ftaskoid.example.test"))
        }
        #expect(throws: OAuthFailure.stateMismatch) {
            try request.code(fromCallback: callback("error=access_denied&state=\(state)x&iss=https%3A%2F%2Ftaskoid.example.test"))
        }
    }

    @Test func rejectsAMixedUpIssuer() throws {
        let request = try request()
        #expect(throws: OAuthFailure.issuerMismatch) {
            try request.code(fromCallback: callback("code=\(code)&state=\(state)&iss=https%3A%2F%2Fevil.example.test"))
        }
        #expect(throws: OAuthFailure.issuerMismatch) { try request.code(fromCallback: callback("code=\(code)&state=\(state)")) }
    }

    @Test func surfacesAuthorizationErrorsWithoutReturningACode() throws {
        let request = try request()
        let iss = "iss=https%3A%2F%2Ftaskoid.example.test"
        #expect(throws: OAuthFailure.authorizationDenied) {
            try request.code(fromCallback: callback("error=access_denied&state=\(state)&\(iss)"))
        }
        #expect(throws: OAuthFailure.authorizationFailed("server_error")) {
            try request.code(fromCallback: callback("error=server_error&error_description=%3Cscript%3E&state=\(state)&\(iss)"))
        }
        #expect(throws: OAuthFailure.authorizationFailed("invalid_scope")) {
            try request.code(fromCallback: callback("code=\(code)&error=invalid_scope%0A%3C%2F%3E&state=\(state)&\(iss)"))
        }
    }

    @Test(arguments: [
        "https://oauth/callback?code=CODE&state=STATE&iss=ISS",
        "taskoid://evil/callback?code=CODE&state=STATE&iss=ISS",
        "taskoid://oauth/callback/extra?code=CODE&state=STATE&iss=ISS",
        "taskoid://oauth:1/callback?code=CODE&state=STATE&iss=ISS",
        "taskoid://user@oauth/callback?code=CODE&state=STATE&iss=ISS",
        "taskoid://oauth/callback?code=CODE&state=STATE&iss=ISS#fragment",
        "taskoid://oauth/callback?code=CODE&state=STATE&state=STATE&iss=ISS",
        "taskoid://oauth/callback?code=CODE&code=CODE&state=STATE&iss=ISS",
        "taskoid://oauth/callback?code&state=STATE&iss=ISS",
        "taskoid://oauth/callback",
        "taskoid://oauth/callback?code=tkac_short&state=STATE&iss=ISS",
        "taskoid://oauth/callback?code=tkat_000000000000000000000007_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA000007&state=STATE&iss=ISS",
        "taskoid://oauth/callback?state=STATE&iss=ISS",
    ])
    func rejectsCallbacksThatAreNotTheExactRedirect(template: String) throws {
        let request = try request()
        let raw = template.replacingOccurrences(of: "CODE", with: code).replacingOccurrences(of: "STATE", with: state)
            .replacingOccurrences(of: "ISS", with: "https%3A%2F%2Ftaskoid.example.test")
        let url = try #require(URL(string: raw))
        #expect(throws: OAuthFailure.invalidCallback) { try request.code(fromCallback: url) }
    }
}

@Suite struct OAuthDiscoveryTests {
    private static let metadataURL = URL(string: "https://taskoid.example.test/.well-known/oauth-authorization-server")!

    @Test func staysDormantWhenTheServerHasNoAuthorizationServer() async throws {
        let server = FakeOAuthServer { _, _ in (404, #"{"ok":false}"#) }
        let availability = try await OAuthDiscovery.probe(origin: OAuthFixture.issuer, http: server.http)
        #expect(availability == .dormant)
        #expect(server.requests.map(\.url) == [Self.metadataURL])
        #expect(server.requests.first?.value(forHTTPHeaderField: "Authorization") == nil)
    }

    @Test func readsTheEndpointsFromValidMetadata() async throws {
        let server = FakeOAuthServer { _, _ in (200, String(decoding: OAuthFixture.metadata(), as: UTF8.self)) }
        let origin = try #require(URL(string: "HTTPS://Taskoid.Example.Test:443/"))
        let availability = try await OAuthDiscovery.probe(origin: origin, http: server.http)
        #expect(availability == .available(OAuthFixture.endpoints))
        #expect(server.requests.map(\.url) == [Self.metadataURL])
    }

    @Test func mapsUnexpectedStatusesWithoutFallingBackToDormant() async {
        await #expect(throws: OAuthFailure.serverUnavailable) {
            try await OAuthDiscovery.probe(origin: OAuthFixture.issuer, http: FakeOAuthServer { _, _ in (503, "") }.http)
        }
        await #expect(throws: OAuthFailure.unexpectedStatus(403)) {
            try await OAuthDiscovery.probe(origin: OAuthFixture.issuer, http: FakeOAuthServer { _, _ in (403, "") }.http)
        }
    }

    @Test func refusesACleartextOriginBeforeAnyRequest() async throws {
        let server = FakeOAuthServer { _, _ in (200, "") }
        let origin = try #require(URL(string: "http://taskoid.example.test"))
        await #expect(throws: SyncError.httpsRequired) { try await OAuthDiscovery.probe(origin: origin, http: server.http) }
        #expect(server.requests.isEmpty)
    }

    @Test(arguments: [
        "http://taskoid.example.test/oauth/authorize",
        "https://evil.example.test/oauth/authorize",
        "https://taskoid.example.test.evil.test/oauth/authorize",
        "https://taskoid.example.test:8443/oauth/authorize",
        "https://user:pass@taskoid.example.test/oauth/authorize",
        "https://taskoid.example.test@evil.example.test/oauth/authorize",
        "https://taskoid.example.test\\@evil.example.test/oauth/authorize",
        "https://taskoid.example.test/oauth/authorize/../../evil",
        "https://taskoid.example.test/prefix/oauth/authorize",
        "https://taskoid.example.test/oauth/%61uthorize",
        "https://taskoid.example.test/oauth/authorize?client_id=evil",
        "https://taskoid.example.test/oauth/authorize#fragment",
        "//evil.example.test/oauth/authorize",
        "/oauth/authorize",
        "javascript:alert(1)//taskoid.example.test/oauth/authorize",
        "file:///oauth/authorize",
        "https://taskoid.example.test/oauth/authorize ",
        "https://taskoid.example.tеst/oauth/authorize",
    ])
    func rejectsEndpointsOutsideTheServerOrigin(authorization: String) {
        #expect(throws: OAuthFailure.insecureEndpoint) {
            try OAuthDiscovery.endpoints(from: OAuthFixture.metadata(authorization: authorization), origin: OAuthFixture.issuer)
        }
    }

    @Test(arguments: ["https://evil.example.test", "https://taskoid.example.test/", "http://taskoid.example.test", "javascript:alert(1)"])
    func rejectsAnIssuerThatIsNotTheOrigin(issuer: String) {
        #expect(throws: OAuthFailure.issuerMismatch) {
            try OAuthDiscovery.endpoints(from: OAuthFixture.metadata(issuer: issuer, authorization: "https://taskoid.example.test/oauth/authorize"),
                                         origin: OAuthFixture.issuer)
        }
    }

    @Test func requiresS256PublicClientsAndTheIssuerResponseParameter() {
        let unsupported = [
            OAuthFixture.metadata(methods: ["plain"]),
            OAuthFixture.metadata(methods: []),
            OAuthFixture.metadata(authMethods: ["client_secret_basic"]),
            OAuthFixture.metadata(iss: false),
        ]
        for data in unsupported {
            #expect(throws: OAuthFailure.unsupportedServer) { try OAuthDiscovery.endpoints(from: data, origin: OAuthFixture.issuer) }
        }
    }

    @Test func rejectsMalformedOrOversizedMetadata() {
        #expect(throws: OAuthFailure.invalidMetadata) { try OAuthDiscovery.endpoints(from: Data("[]".utf8), origin: OAuthFixture.issuer) }
        let oversized = Data(repeating: 32, count: 70_000) + OAuthFixture.metadata()
        #expect(throws: OAuthFailure.invalidMetadata) { try OAuthDiscovery.endpoints(from: oversized, origin: OAuthFixture.issuer) }
    }
}

@Suite struct OAuthTokenClientTests {
    @Test func exchangesTheCodeWithTheVerifierAsAPublicClient() async throws {
        let server = FakeOAuthServer { _, _ in (200, OAuthFixture.tokenBody(1)) }
        let pkce = OAuthPKCE.generate()
        let code = OAuthFixture.token("tkac", 1)
        let client = OAuthTokenClient(endpoints: OAuthFixture.endpoints, http: server.http, now: { OAuthFixture.now })
        let grant = try await client.exchange(code: code, pkce: pkce)
        #expect(grant == OAuthFixture.grant(1))
        let request = try #require(server.requests.first)
        #expect(request.url == OAuthFixture.endpoints.token && request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/x-www-form-urlencoded")
        #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
        #expect(OAuthFixture.form(request) == [
            "grant_type": "authorization_code", "code": code, "redirect_uri": "taskoid://oauth/callback",
            "client_id": "taskoid-apple", "code_verifier": pkce.verifier, "resource": "https://taskoid.example.test",
        ])
        #expect(!String(describing: grant).contains("tkat_") && !String(reflecting: grant).contains("tkrt_"))
    }

    @Test(arguments: [
        OAuthFixture.tokenBody(1, tokenType: "mac"),
        OAuthFixture.tokenBody(1, expiresIn: 0),
        #"{"access_token":"taskoid_abc","token_type":"Bearer","expires_in":600,"refresh_token":"tkrt_abc"}"#,
        #"{"access_token":"\#(OAuthFixture.token("tkat", 1))","token_type":"Bearer","expires_in":600,"refresh_token":"\#(OAuthFixture.token("tkat", 2))"}"#,
        "not json",
    ])
    func rejectsTokenResponsesThatAreNotATaskoidGrant(body: String) async {
        let client = OAuthTokenClient(endpoints: OAuthFixture.endpoints, http: FakeOAuthServer { _, _ in (200, body) }.http)
        await #expect(throws: OAuthFailure.invalidTokenResponse) {
            try await client.exchange(code: OAuthFixture.token("tkac", 1), pkce: .generate())
        }
    }

    @Test func mapsTokenEndpointErrors() async {
        func client(_ status: Int, _ body: String) -> OAuthTokenClient {
            OAuthTokenClient(endpoints: OAuthFixture.endpoints, http: FakeOAuthServer { _, _ in (status, body) }.http)
        }
        await #expect(throws: OAuthFailure.signInRequired) {
            try await client(400, #"{"error":"invalid_grant","error_description":"reused"}"#).refresh(OAuthFixture.grant())
        }
        await #expect(throws: OAuthFailure.signInRequired) {
            try await client(401, #"{"error":"invalid_client"}"#).refresh(OAuthFixture.grant())
        }
        await #expect(throws: OAuthFailure.tokenRejected("invalid_request")) {
            try await client(400, #"{"error":"invalid_request"}"#).refresh(OAuthFixture.grant())
        }
        await #expect(throws: OAuthFailure.serverUnavailable) { try await client(503, "").refresh(OAuthFixture.grant()) }
        await #expect(throws: OAuthFailure.unexpectedStatus(429)) { try await client(429, "").refresh(OAuthFixture.grant()) }
    }

    @Test func refreshesWithTheStoredRefreshTokenAndRevokesItOnSignOut() async throws {
        let server = FakeOAuthServer { request, _ in
            request.url == OAuthFixture.endpoints.revocation ? (200, "") : (200, OAuthFixture.tokenBody(2))
        }
        let client = OAuthTokenClient(endpoints: OAuthFixture.endpoints, http: server.http, now: { OAuthFixture.now })
        let rotated = try await client.refresh(OAuthFixture.grant(1))
        #expect(rotated == OAuthFixture.grant(2))
        try await client.revoke(rotated.refreshToken)
        let forms = server.requests.map(OAuthFixture.form)
        #expect(forms == [
            ["grant_type": "refresh_token", "refresh_token": OAuthFixture.token("tkrt", 1), "client_id": "taskoid-apple",
             "resource": "https://taskoid.example.test"],
            ["token": OAuthFixture.token("tkrt", 2), "client_id": "taskoid-apple"],
        ])
        #expect(server.requests.map(\.url) == [OAuthFixture.endpoints.token, OAuthFixture.endpoints.revocation])
    }
}
