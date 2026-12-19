import Foundation
import HTTPTypes
import OpenAPIRuntime

package protocol TaskoidBearerAuthorizer: Sendable {
    func accessToken() async throws -> String
    func refreshAccessToken(rejected: String) async throws -> String
}

struct BearerMiddleware: ClientMiddleware {
    let authorizer: any TaskoidBearerAuthorizer

    func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        let token = try await authorizer.accessToken()
        let (response, responseBody) = try await next(try Self.authorized(request, token: token), body, baseURL)
        guard response.status.code == 401, body?.iterationBehavior != .single else { return (response, responseBody) }
        let refreshed = try await authorizer.refreshAccessToken(rejected: token)
        return try await next(try Self.authorized(request, token: refreshed), body, baseURL)
    }

    static func authorized(_ request: HTTPRequest, token: String) throws -> HTTPRequest {
        guard !token.isEmpty, token.utf8.allSatisfy({ (33...126).contains($0) }) else {
            throw TaskoidProtocolError.invalidRequestHeader("Authorization")
        }
        var request = request
        request.headerFields[.authorization] = "Bearer \(token)"
        return request
    }
}
