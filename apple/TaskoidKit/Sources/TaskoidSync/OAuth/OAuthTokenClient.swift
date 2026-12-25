import Foundation

package struct OAuthGrant: Codable, Equatable, Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    package let endpoints: OAuthEndpoints
    package let accessToken: String
    package let refreshToken: String
    package let expiresAt: Date
    package let scope: String
    package var id: UUID?

    package init(endpoints: OAuthEndpoints, accessToken: String, refreshToken: String, expiresAt: Date, scope: String, id: UUID? = nil) {
        self.endpoints = endpoints
        self.accessToken = accessToken
        self.refreshToken = refreshToken
        self.expiresAt = expiresAt
        self.scope = scope
        self.id = id
    }

    package var description: String { "OAuthGrant(issuer: \(endpoints.issuer.absoluteString), expiresAt: \(expiresAt), tokens: <redacted>)" }
    package var debugDescription: String { description }
}

package struct OAuthTokenClient: Sendable {
    static let maximumBody = 65_536

    let endpoints: OAuthEndpoints
    let http: OAuthHTTP
    let now: @Sendable () -> Date

    package init(endpoints: OAuthEndpoints, http: OAuthHTTP = .live(), now: @escaping @Sendable () -> Date = { .now }) {
        self.endpoints = endpoints
        self.http = http
        self.now = now
    }

    package func exchange(code: String, pkce: OAuthPKCE) async throws -> OAuthGrant {
        try await grant([
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", TaskoidOAuthClient.redirectURI),
            ("client_id", TaskoidOAuthClient.clientID),
            ("code_verifier", pkce.verifier),
            ("resource", endpoints.issuer.absoluteString),
        ])
    }

    package func refresh(_ current: OAuthGrant) async throws -> OAuthGrant {
        var rotated = try await grant([
            ("grant_type", "refresh_token"),
            ("refresh_token", current.refreshToken),
            ("client_id", TaskoidOAuthClient.clientID),
            ("resource", endpoints.issuer.absoluteString),
        ])
        rotated.id = current.id
        return rotated
    }

    package func revoke(_ token: String) async throws {
        let (data, response) = try await http.send(form(endpoints.revocation, [
            ("token", token),
            ("client_id", TaskoidOAuthClient.clientID),
        ]))
        guard response.statusCode == 200 else { throw failure(status: response.statusCode, data: data) }
    }

    private func grant(_ fields: [(String, String)]) async throws -> OAuthGrant {
        let issuedAt = now()
        let (data, response) = try await http.send(form(endpoints.token, fields))
        guard response.statusCode == 200 else { throw failure(status: response.statusCode, data: data) }
        guard data.count <= Self.maximumBody, let body = try? JSONDecoder().decode(TokenResponse.self, from: data),
              body.tokenType.lowercased() == "bearer",
              OAuthSecret.matches(body.accessToken, prefix: "tkat"),
              OAuthSecret.matches(body.refreshToken, prefix: "tkrt"),
              (1...86_400).contains(body.expiresIn) else {
            throw OAuthFailure.invalidTokenResponse
        }
        return OAuthGrant(endpoints: endpoints, accessToken: body.accessToken, refreshToken: body.refreshToken,
                          expiresAt: issuedAt.addingTimeInterval(TimeInterval(body.expiresIn)), scope: body.scope ?? "")
    }

    private func form(_ url: URL, _ fields: [(String, String)]) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = Data(OAuthForm.encode(fields).utf8)
        return request
    }

    private func failure(status: Int, data: Data) -> OAuthFailure {
        if (500...599).contains(status) { return .serverUnavailable }
        guard [400, 401].contains(status), data.count <= Self.maximumBody,
              let body = try? JSONDecoder().decode(ErrorResponse.self, from: data) else {
            return .unexpectedStatus(status)
        }
        switch body.error {
        case "invalid_grant", "invalid_client", "unauthorized_client": return .signInRequired
        default: return .tokenRejected(OAuthForm.errorCode(body.error))
        }
    }

    private struct TokenResponse: Decodable {
        let accessToken: String
        let tokenType: String
        let expiresIn: Int
        let refreshToken: String
        let scope: String?

        enum CodingKeys: String, CodingKey {
            case accessToken = "access_token"
            case tokenType = "token_type"
            case expiresIn = "expires_in"
            case refreshToken = "refresh_token"
            case scope
        }
    }

    private struct ErrorResponse: Decodable {
        let error: String
    }
}
