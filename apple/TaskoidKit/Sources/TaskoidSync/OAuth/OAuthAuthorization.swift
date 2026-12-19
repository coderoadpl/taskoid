import Foundation

package struct OAuthAuthorizationRequest: Sendable {
    package let endpoints: OAuthEndpoints
    package let pkce: OAuthPKCE
    package let state: String
    package let url: URL

    package init(endpoints: OAuthEndpoints, pkce: OAuthPKCE = .generate(), state: String = OAuthPKCE.randomToken()) throws {
        guard var parts = URLComponents(url: endpoints.authorization, resolvingAgainstBaseURL: false) else {
            throw OAuthFailure.insecureEndpoint
        }
        parts.percentEncodedQuery = OAuthForm.encode([
            ("response_type", "code"),
            ("client_id", TaskoidOAuthClient.clientID),
            ("redirect_uri", TaskoidOAuthClient.redirectURI),
            ("scope", TaskoidOAuthClient.scopes.joined(separator: " ")),
            ("state", state),
            ("code_challenge", pkce.challenge),
            ("code_challenge_method", OAuthPKCE.method),
            ("resource", endpoints.issuer.absoluteString),
        ])
        guard let url = parts.url else { throw OAuthFailure.insecureEndpoint }
        self.endpoints = endpoints
        self.pkce = pkce
        self.state = state
        self.url = url
    }

    package func code(fromCallback callback: URL) throws -> String {
        guard let parts = URLComponents(url: callback, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == TaskoidOAuthClient.callbackScheme,
              parts.percentEncodedHost?.lowercased() == TaskoidOAuthClient.callbackHost,
              parts.percentEncodedPath == TaskoidOAuthClient.callbackPath,
              parts.user == nil, parts.password == nil, parts.port == nil, parts.fragment == nil,
              let items = parts.queryItems else {
            throw OAuthFailure.invalidCallback
        }
        var fields: [String: String] = [:]
        for item in items {
            guard fields[item.name] == nil, let value = item.value else { throw OAuthFailure.invalidCallback }
            fields[item.name] = value
        }
        guard let returnedState = fields["state"], Self.constantTimeEquals(returnedState, state) else { throw OAuthFailure.stateMismatch }
        guard fields["iss"] == endpoints.issuer.absoluteString else { throw OAuthFailure.issuerMismatch }
        if let error = fields["error"] {
            guard error != "access_denied" else { throw OAuthFailure.authorizationDenied }
            throw OAuthFailure.authorizationFailed(OAuthForm.errorCode(error))
        }
        guard let code = fields["code"], OAuthSecret.matches(code, prefix: "tkac") else { throw OAuthFailure.invalidCallback }
        return code
    }

    private static func constantTimeEquals(_ lhs: String, _ rhs: String) -> Bool {
        let left = Array(lhs.utf8), right = Array(rhs.utf8)
        guard left.count == right.count else { return false }
        return zip(left, right).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
    }
}

enum OAuthSecret {
    static func matches(_ value: String, prefix: String) -> Bool {
        let parts = value.split(separator: "_", maxSplits: 2, omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0] == prefix, parts[1].utf8.count == 24, parts[2].utf8.count == 43 else { return false }
        return parts[1].utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
            && parts[2].utf8.allSatisfy { (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95 }
    }
}

enum OAuthForm {
    private static let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

    static func encode(_ fields: [(String, String)]) -> String {
        fields.map { name, value in "\(escape(name))=\(escape(value))" }.joined(separator: "&")
    }

    static func escape(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? ""
    }

    static func errorCode(_ raw: String) -> String {
        let code = String(raw.unicodeScalars.prefix(64).filter { ("a"..."z").contains($0) || $0 == "_" }.map(Character.init))
        return code.isEmpty ? "unknown" : code
    }
}
