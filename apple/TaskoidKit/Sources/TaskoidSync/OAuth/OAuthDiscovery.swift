import Foundation

package enum OAuthFailure: Error, Equatable, Sendable {
    case invalidVerifier
    case invalidMetadata
    case insecureEndpoint
    case unsupportedServer
    case unexpectedStatus(Int)
    case serverUnavailable
    case invalidCallback
    case stateMismatch
    case issuerMismatch
    case authorizationDenied
    case authorizationFailed(String)
    case invalidTokenResponse
    case tokenRejected(String)
    case signInRequired
    case keychain(Int32)
}

package enum TaskoidOAuthClient {
    package static let clientID = "taskoid-apple"
    package static let callbackScheme = "taskoid"
    package static let callbackHost = "oauth"
    package static let callbackPath = "/callback"
    package static let redirectURI = "\(callbackScheme)://\(callbackHost)\(callbackPath)"
    package static let scopes = [
        "profile:read", "workspace:read", "projects:read", "changes:read", "tasks:read", "tasks:create", "tasks:update",
        "tasks:complete", "comments:read", "comments:create", "epics:read", "worklogs:read", "worklogs:write",
    ]
}

package struct OAuthEndpoints: Codable, Equatable, Sendable {
    package let issuer: URL
    package let authorization: URL
    package let token: URL
    package let revocation: URL
}

package enum OAuthAvailability: Equatable, Sendable {
    case dormant
    case available(OAuthEndpoints)
}

package struct OAuthHTTP: Sendable {
    package let send: @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    package init(send: @escaping @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)) {
        self.send = send
    }

    package static func live(session: URLSession = HTTPSyncTransport.session()) -> Self {
        Self { request in
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw OAuthFailure.invalidTokenResponse }
            return (data, http)
        }
    }
}

package enum OAuthDiscovery {
    static let metadataPath = "/.well-known/oauth-authorization-server"
    static let maximumBody = 65_536

    package static func probe(origin value: URL, http: OAuthHTTP = .live()) async throws -> OAuthAvailability {
        let origin = try HTTPSyncTransport.origin(value.absoluteString)
        var request = URLRequest(url: origin.appending(path: String(metadataPath.dropFirst())))
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await http.send(request)
        switch response.statusCode {
        case 404: return .dormant
        case 200: return .available(try endpoints(from: data, origin: origin))
        case 500...599: throw OAuthFailure.serverUnavailable
        default: throw OAuthFailure.unexpectedStatus(response.statusCode)
        }
    }

    package static func endpoints(from data: Data, origin: URL) throws -> OAuthEndpoints {
        guard data.count <= maximumBody, let metadata = try? JSONDecoder().decode(Metadata.self, from: data) else {
            throw OAuthFailure.invalidMetadata
        }
        guard metadata.issuer == origin.absoluteString, let issuer = URL(string: metadata.issuer) else { throw OAuthFailure.issuerMismatch }
        guard metadata.codeChallengeMethodsSupported.contains(OAuthPKCE.method),
              metadata.responseTypesSupported.contains("code"),
              let grantTypes = metadata.grantTypesSupported, grantTypes.contains("authorization_code"), grantTypes.contains("refresh_token"),
              metadata.tokenEndpointAuthMethodsSupported?.contains("none") == true,
              metadata.authorizationResponseIssParameterSupported == true else {
            throw OAuthFailure.unsupportedServer
        }
        return try OAuthEndpoints(
            issuer: issuer,
            authorization: endpoint(metadata.authorizationEndpoint, path: "/oauth/authorize", origin: origin),
            token: endpoint(metadata.tokenEndpoint, path: "/oauth/token", origin: origin),
            revocation: endpoint(metadata.revocationEndpoint, path: "/oauth/revoke", origin: origin)
        )
    }

    static func endpoint(_ raw: String, path: String, origin: URL) throws -> URL {
        guard raw.unicodeScalars.allSatisfy({ (33...126).contains($0.value) && $0 != "\\" }),
              let parts = URLComponents(string: raw), let url = parts.url,
              let scheme = parts.scheme?.lowercased(), scheme == origin.scheme,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.percentEncodedPath == path,
              (try? HTTPSyncTransport.origin("\(scheme)://\(parts.percentEncodedHost ?? "")\(parts.port.map { ":\($0)" } ?? "")")) == origin else {
            throw OAuthFailure.insecureEndpoint
        }
        return url
    }

    private struct Metadata: Decodable {
        let issuer: String
        let authorizationEndpoint: String
        let tokenEndpoint: String
        let revocationEndpoint: String
        let responseTypesSupported: [String]
        let grantTypesSupported: [String]?
        let codeChallengeMethodsSupported: [String]
        let tokenEndpointAuthMethodsSupported: [String]?
        let authorizationResponseIssParameterSupported: Bool?

        enum CodingKeys: String, CodingKey {
            case issuer
            case authorizationEndpoint = "authorization_endpoint"
            case tokenEndpoint = "token_endpoint"
            case revocationEndpoint = "revocation_endpoint"
            case responseTypesSupported = "response_types_supported"
            case grantTypesSupported = "grant_types_supported"
            case codeChallengeMethodsSupported = "code_challenge_methods_supported"
            case tokenEndpointAuthMethodsSupported = "token_endpoint_auth_methods_supported"
            case authorizationResponseIssParameterSupported = "authorization_response_iss_parameter_supported"
        }
    }
}
