import Foundation
import Synchronization
import Testing
@testable import TaskoidSync

enum OAuthFixture {
    static let issuer = URL(string: "https://taskoid.example.test")!
    static let now = Date(timeIntervalSince1970: 1_800_000_000)
    static let endpoints = OAuthEndpoints(
        issuer: issuer,
        authorization: URL(string: "https://taskoid.example.test/oauth/authorize")!,
        token: URL(string: "https://taskoid.example.test/oauth/token")!,
        revocation: URL(string: "https://taskoid.example.test/oauth/revoke")!
    )

    static func token(_ prefix: String, _ serial: Int) -> String {
        let id = String(format: "%024x", serial)
        let secret = String(repeating: "A", count: 37) + String(format: "%06d", serial)
        return "\(prefix)_\(id)_\(secret)"
    }

    static func grant(_ serial: Int = 1, expiresIn: TimeInterval = 600) -> OAuthGrant {
        OAuthGrant(endpoints: endpoints, accessToken: token("tkat", serial), refreshToken: token("tkrt", serial),
                   expiresAt: now.addingTimeInterval(expiresIn), scope: "tasks:read")
    }

    static func tokenBody(_ serial: Int, expiresIn: Int = 600, tokenType: String = "Bearer") -> String {
        """
        {"access_token":"\(token("tkat", serial))","token_type":"\(tokenType)","expires_in":\(expiresIn),
        "refresh_token":"\(token("tkrt", serial))","scope":"tasks:read"}
        """
    }

    static func metadata(issuer: String = "https://taskoid.example.test", authorization: String? = nil,
                         methods: [String] = ["S256"], authMethods: [String] = ["none"], iss: Bool = true) -> Data {
        let fields: [String: Any] = [
            "issuer": issuer,
            "authorization_endpoint": authorization ?? "\(issuer)/oauth/authorize",
            "token_endpoint": "\(issuer)/oauth/token",
            "revocation_endpoint": "\(issuer)/oauth/revoke",
            "response_types_supported": ["code"],
            "grant_types_supported": ["authorization_code", "refresh_token"],
            "code_challenge_methods_supported": methods,
            "token_endpoint_auth_methods_supported": authMethods,
            "authorization_response_iss_parameter_supported": iss,
            "scopes_supported": ["tasks:read"],
        ]
        return (try? JSONSerialization.data(withJSONObject: fields)) ?? Data()
    }

    static func form(_ request: URLRequest) -> [String: String] {
        let body = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
        var fields: [String: String] = [:]
        for pair in body.split(separator: "&") {
            let parts = pair.split(separator: "=", maxSplits: 1).map { String($0).removingPercentEncoding ?? "" }
            fields[parts[0]] = parts.count > 1 ? parts[1] : ""
        }
        return fields
    }
}

final class FakeOAuthServer: Sendable {
    typealias Reply = (status: Int, body: String)
    private let log = Mutex<[URLRequest]>([])
    private let respond: @Sendable (URLRequest, Int) throws -> Reply
    private let delay: Duration

    init(delay: Duration = .zero, respond: @escaping @Sendable (URLRequest, Int) throws -> Reply) {
        self.delay = delay
        self.respond = respond
    }

    var requests: [URLRequest] { log.withLock { $0 } }

    func requests(to url: URL) -> [URLRequest] { requests.filter { $0.url == url } }

    var http: OAuthHTTP {
        OAuthHTTP { request in
            let index = self.log.withLock { log in
                log.append(request)
                return log.count - 1
            }
            if self.delay > .zero { try await Task.sleep(for: self.delay) }
            let reply = try self.respond(request, index)
            let url = try #require(request.url)
            let response = try #require(HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: nil,
                                                        headerFields: ["Content-Type": "application/json"]))
            return (Data(reply.body.utf8), response)
        }
    }
}

final class MemoryTokenStore: OAuthTokenStore {
    private let grants = Mutex<[URL: OAuthGrant]>([:])
    private let failSaves: Bool

    init(_ grant: OAuthGrant? = nil, failSaves: Bool = false) {
        self.failSaves = failSaves
        if let grant { grants.withLock { $0[grant.endpoints.issuer] = grant } }
    }

    var stored: OAuthGrant? { grants.withLock { $0[OAuthFixture.issuer] } }

    func load(issuer: URL) throws -> OAuthGrant? { grants.withLock { $0[issuer] } }

    @discardableResult
    func save(_ grant: OAuthGrant) throws -> OAuthGrant? {
        if failSaves { throw OAuthFailure.keychain(-25_299) }
        return grants.withLock { $0.updateValue(grant, forKey: grant.endpoints.issuer) }
    }

    func updateExisting(_ grant: OAuthGrant) throws {
        try grants.withLock { grants in
            guard let saved = grants[grant.endpoints.issuer], saved.id == grant.id else { throw OAuthFailure.signInRequired }
            if failSaves { throw OAuthFailure.keychain(-25_299) }
            grants[grant.endpoints.issuer] = grant
        }
    }

    func delete(issuer: URL, grantID: UUID?) throws {
        grants.withLock { grants in
            guard let saved = grants[issuer], saved.id == grantID else { return }
            grants.removeValue(forKey: issuer)
        }
    }

    func delete(issuer: URL) throws { _ = grants.withLock { $0.removeValue(forKey: issuer) } }
}
