import Foundation
import HTTPTypes
import OpenAPIRuntime

package struct TaskoidWriteOptions: Sendable {
    package let clientMutationId: String

    package init(clientMutationId: String) {
        self.clientMutationId = clientMutationId
    }
}

package struct TaskoidResponseMetadata: Sendable, Equatable {
    package let etag: String?
    package let idempotentReplayed: Bool

    fileprivate init(headers: HTTPFields = .init()) {
        etag = headers[.eTag]
        idempotentReplayed = TaskoidHeaders.idempotentReplayed.flatMap { headers[$0] } == "true"
    }
}

private enum TaskoidHeaders {
    static let tenant = HTTPField.Name("x-tenant")
    static let idempotencyKey = HTTPField.Name("Idempotency-Key")
    static let actor = HTTPField.Name("Taskoid-Actor")
    static let session = HTTPField.Name("Taskoid-Session")
    static let host = HTTPField.Name("Taskoid-Host")
    static let source = HTTPField.Name("Taskoid-Source")
    static let idempotentReplayed = HTTPField.Name("Idempotent-Replayed")
}

actor ResponseMetadataCapture {
    private(set) var value = TaskoidResponseMetadata()

    func capture(_ headers: HTTPFields) {
        value = TaskoidResponseMetadata(headers: headers)
    }
}

struct TaskoidMiddleware: ClientMiddleware {
    let workspaceSlug: String?
    let sessionID: UUID
    let host: String
    let source: TaskoidSource
    let write: TaskoidWriteOptions?
    let ifMatch: String?
    let metadata: ResponseMetadataCapture

    func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        var request = request
        if let workspaceSlug {
            try set(workspaceSlug, for: TaskoidHeaders.tenant, in: &request.headerFields)
        } else if operationID != Operations.CurrentMe.id {
            throw TaskoidProtocolError.invalidRequestHeader("x-tenant")
        }
        if let write {
            let key = write.clientMutationId
            guard (1...255).contains(key.utf8.count), key.utf8.allSatisfy({ (33...126).contains($0) }) else {
                throw TaskoidProtocolError.invalidRequestHeader("Idempotency-Key")
            }
            try set(key, for: TaskoidHeaders.idempotencyKey, in: &request.headerFields)
            if let ifMatch {
                guard Self.validVersion(ifMatch) else { throw TaskoidProtocolError.invalidRequestHeader("If-Match") }
                request.headerFields[.ifMatch] = ifMatch
            }
            try set("human", for: TaskoidHeaders.actor, in: &request.headerFields)
            try set(sessionID.uuidString.lowercased(), for: TaskoidHeaders.session, in: &request.headerFields)
            try set(Self.sanitizeHost(host), for: TaskoidHeaders.host, in: &request.headerFields)
            try set(source.rawValue, for: TaskoidHeaders.source, in: &request.headerFields)
        }
        let (response, responseBody) = try await next(request, body, baseURL)
        await metadata.capture(response.headerFields)
        let status = response.status.code
        if (400...599).contains(status) {
            guard let responseBody,
                  let data = try? await Data(collecting: responseBody, upTo: 1_048_576),
                  let problem = try? JSONDecoder().decode(Components.Schemas.Problem.self, from: data),
                  !problem.ok, problem.status == status else {
                try Task.checkCancellation()
                throw TaskoidProtocolError.invalidProblem(status: status)
            }
            throw TaskoidProblemError(problem: problem)
        }
        return (response, responseBody)
    }

    private func set(_ value: String, for name: HTTPField.Name?, in fields: inout HTTPFields) throws {
        guard let name else { throw TaskoidProtocolError.invalidRequestHeader("Unknown field") }
        guard !value.isEmpty, value.utf8.allSatisfy({ (33...126).contains($0) }) else {
            throw TaskoidProtocolError.invalidRequestHeader(name.rawName)
        }
        fields[name] = value
    }

    private static func validVersion(_ tag: String) -> Bool {
        let bytes = tag.utf8
        let digits = bytes.dropFirst().dropLast()
        guard bytes.first == 34, bytes.last == 34, let first = digits.first, first != 48,
              digits.allSatisfy({ (48...57).contains($0) }),
              let version = Int64(String(decoding: digits, as: UTF8.self)) else { return false }
        return version <= 9_007_199_254_740_991
    }

    static func sanitizeHost(_ value: String) -> String {
        let bytes: [UInt8] = value.unicodeScalars.map { scalar in
            guard let byte = UInt8(exactly: scalar.value) else { return 45 }
            return isAlphanumeric(byte) || byte == 45 || byte == 46 || byte == 95 ? byte : 45
        }
        let host = String(decoding: bytes.drop(while: { !isAlphanumeric($0) }).prefix(255), as: UTF8.self)
        return host.isEmpty ? "taskoid" : host
    }

    private static func isAlphanumeric(_ byte: UInt8) -> Bool {
        (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte)
    }
}
