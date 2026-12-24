import Foundation
import Synchronization
import Testing
@testable import TaskoidAPI

private struct StubReply: Sendable {
    let status: Int
    let body: Data
    let etag: String?
    let replayed: String?

    init(status: Int, body: Data, etag: String? = nil, replayed: String? = nil) {
        self.status = status
        self.body = body
        self.etag = etag
        self.replayed = replayed
    }
}

private typealias Handler = @Sendable (URLRequest) throws -> StubReply

private final class StubURLProtocol: URLProtocol, @unchecked Sendable {
    private static let handlers = Mutex<[String: Handler]>([:])

    static func register(host: String, handler: @escaping Handler) {
        handlers.withLock { $0[host] = handler }
    }

    static func remove(host: String) {
        handlers.withLock { _ = $0.removeValue(forKey: host) }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            let url = try #require(request.url)
            let host = try #require(url.host)
            let handler = try #require(Self.handlers.withLock { $0[host] })
            let reply = try handler(request)
            var headers = ["Content-Type": reply.status < 400 ? "application/json" : "application/problem+json"]
            headers["ETag"] = reply.etag
            headers["Idempotent-Replayed"] = reply.replayed
            let response = try #require(HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: headers))
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: reply.body)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

private let fixtureSession = UUID(uuid: (0, 0, 0, 0, 0, 0, 64, 0, 128, 0, 0, 0, 0, 0, 0, 1))
private let write = TaskoidWriteOptions(clientMutationId: "fixture-mutation")
private let ifMatch = "\"1\""

private func withClient<T>(source: TaskoidSource = .platformDefault, reply: @escaping Handler, use: (TaskoidClient) async throws -> T) async throws -> T {
    let host = "\(UUID().uuidString.lowercased()).invalid"
    let url = try #require(URL(string: "https://\(host)"))
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [StubURLProtocol.self]
    let session = URLSession(configuration: config)
    StubURLProtocol.register(host: host, handler: reply)
    defer {
        session.invalidateAndCancel()
        StubURLProtocol.remove(host: host)
    }
    return try await use(TaskoidClient(serverURL: url, workspaceSlug: "acme", sessionID: fixtureSession, host: "._taskoid-mac-Żółć local", session: session, source: source))
}

private func fixtureDirectory() throws -> URL {
    try #require(Bundle.module.resourceURL?.appendingPathComponent("Fixtures", isDirectory: true))
}

private func fixture(_ name: String) throws -> StubReply {
    let url = try fixtureDirectory().appendingPathComponent(name).appendingPathExtension("json")
    let contents = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    return try StubReply(
        status: #require(contents["status"] as? Int),
        body: JSONSerialization.data(withJSONObject: #require(contents["body"])),
        etag: contents["etag"] as? String,
        replayed: contents["replayed"] as? String
    )
}

private func metadata<T>(of response: TaskoidResponse<T>) -> TaskoidResponseMetadata { response.metadata }

private func replay(_ operation: String, using client: TaskoidClient) async throws -> TaskoidResponseMetadata {
    switch operation {
    case Operations.CurrentMe.id: try await metadata(of: client.currentMe())
    case Operations.Workspace.id: try await metadata(of: client.workspace())
    case Operations.SyncSnapshot.id: try await metadata(of: client.syncSnapshot())
    case Operations.Changes.id: try await metadata(of: client.changes(.init(since: "0", limit: 5)))
    case Operations.Portfolio.id: try await metadata(of: client.portfolio(.init(from: "2026-12-01", to: "2026-12-31")))
    case Operations.Overview.id: try await metadata(of: client.overview())
    case Operations.Tasks.id: try await metadata(of: client.tasks())
    case Operations.TaskGet.id: try await metadata(of: client.taskGet(id: "INB-1"))
    case Operations.EpicGet.id: try await metadata(of: client.epicGet(id: "E-1"))
    case Operations.Epics.id: try await metadata(of: client.epics())
    case Operations.WorkLogs.id: try await metadata(of: client.workLogs())
    case Operations.WorkLogGet.id: try await metadata(of: client.workLogGet(id: "fixture"))
    case Operations.AgentFeed.id: try await metadata(of: client.agentFeed())
    case Operations.TaskComments.id: try await metadata(of: client.taskComments(id: "INB-1"))
    case Operations.TasksQuick.id: try await metadata(of: client.tasksQuick(.init(text: "Write changelog"), write: write))
    case Operations.TasksCreate.id: try await metadata(of: client.tasksCreate(.init(title: "Release notes"), write: write))
    case Operations.TaskUpdate.id: try await metadata(of: client.taskUpdate(id: "INB-1", patch: .init(), write: write, ifMatch: ifMatch))
    case Operations.TaskComplete.id: try await metadata(of: client.taskComplete(id: "INB-1", write: write, ifMatch: ifMatch))
    case Operations.TaskReopen.id: try await metadata(of: client.taskReopen(id: "INB-1", write: write, ifMatch: ifMatch))
    case Operations.CommentCreate.id: try await metadata(of: client.commentCreate(id: "INB-1", body: .init(body: "Ready"), write: write))
    case Operations.WorkLogRoute.id: try await metadata(of: client.workLogRoute(id: "fixture", project: .unrouted, write: write, ifMatch: ifMatch))
    case Operations.CommentUpdate.id: try await metadata(of: client.commentUpdate(id: "fixture", body: .init(body: "Ready"), write: write, ifMatch: ifMatch))
    case Operations.CommentDelete.id: try await metadata(of: client.commentDelete(id: "fixture", write: write, ifMatch: ifMatch))
    case Operations.ProjectCreate.id: try await metadata(of: client.projectCreate(.init(key: "CAMP", name: "Camper"), write: write))
    case Operations.ProjectUpdate.id:
        try await metadata(of: client.projectUpdate(id: "fixture", body: TaskoidProjectPatch().encode(), write: write, ifMatch: ifMatch))
    case Operations.EpicCreate.id: try await metadata(of: client.epicCreate(.init(name: "Camper"), write: write))
    case Operations.EpicUpdate.id:
        try await metadata(of: client.epicUpdate(id: "fixture", body: TaskoidEpicPatch().encode(), write: write, ifMatch: ifMatch))
    case Operations.EpicStart.id: try await metadata(of: client.epicStart(id: "fixture", write: write, ifMatch: ifMatch))
    case Operations.EpicComplete.id: try await metadata(of: client.epicComplete(id: "fixture", write: write, ifMatch: ifMatch))
    case Operations.EpicCancel.id: try await metadata(of: client.epicCancel(id: "fixture", write: write, ifMatch: ifMatch))
    case Operations.EpicReopen.id: try await metadata(of: client.epicReopen(id: "fixture", write: write, ifMatch: ifMatch))
    default: throw FixtureError.missingOperation(operation)
    }
}

private enum FixtureError: Error { case missingOperation(String), unreadableBody }

@Test func replaysEveryRecordedEnvelopeThroughTheClient() async throws {
    let files = try FileManager.default.contentsOfDirectory(at: fixtureDirectory(), includingPropertiesForKeys: nil)
        .filter { $0.pathExtension == "json" && $0.lastPathComponent != "error-codes.json" }
        .sorted { $0.lastPathComponent < $1.lastPathComponent }
    #expect(!files.isEmpty)
    for file in files {
        let name = file.deletingPathExtension().lastPathComponent
        let operation = try #require(name.components(separatedBy: "--").first)
        let reply = try fixture(name)
        do {
            try await withClient(reply: { request in
                if [Operations.TasksCreate.id, Operations.TasksQuick.id, Operations.CommentCreate.id, Operations.ProjectCreate.id, Operations.EpicCreate.id].contains(operation) {
                    #expect(request.value(forHTTPHeaderField: "If-Match") == nil)
                }
                return reply
            }) { client in
                if reply.status < 400 {
                    let metadata = try await replay(operation, using: client)
                    #expect(metadata.etag == reply.etag)
                    #expect(metadata.idempotentReplayed == (reply.replayed == "true"))
                } else {
                    let problem = try JSONDecoder().decode(Components.Schemas.Problem.self, from: reply.body)
                    await #expect(throws: TaskoidProblemError(problem: problem)) { _ = try await replay(operation, using: client) }
                }
            }
        } catch {
            Issue.record("\(name): \(String(reflecting: error))")
        }
    }
}

private struct ErrorCodeFixture: Decodable {
    let code: String
    let status: Int
}

private func problemReply(_ code: String, status: Int, detail: String = "A problem", reason: String? = nil) throws -> StubReply {
    var problem: [String: Any] = [
        "type": "https://example.test/problems/\(code)", "title": code, "status": status,
        "detail": detail, "instance": "/api/v1/me", "ok": false, "code": code, "requestId": "fixture", "retryable": false,
    ]
    if let reason { problem["details"] = ["reason": reason] }
    let data = try JSONSerialization.data(withJSONObject: problem)
    return StubReply(status: status, body: data)
}

@Test func mapsEachKnownProblemCodeAtItsRecordedStatus() async throws {
    let url = try fixtureDirectory().appendingPathComponent("error-codes.json")
    let codes = try JSONDecoder().decode([ErrorCodeFixture].self, from: Data(contentsOf: url))
    #expect(!codes.isEmpty)
    for entry in codes {
        let reply = try problemReply(entry.code, status: entry.status)
        try await withClient(reply: { _ in reply }) { client in
            do {
                _ = try await client.currentMe()
                Issue.record("Accepted error envelope for \(entry.code)")
            } catch let error as TaskoidProblemError {
                #expect(error.kind != .unknown(entry.code))
                #expect(error.kind.code == entry.code)
            }
        }
    }
}

@Test func preservesUnknownCodesAndUsesOnlyTheTailnetDiscriminator() async throws {
    let future = try problemReply("future_code", status: 418)
    let recorded = try fixture("currentMe--tailnet-unavailable")
    let matchingMessage = try problemReply("unavailable", status: 503, detail: "Tailnet identity is unavailable")
    let differentMessage = try problemReply("unavailable", status: 503, detail: "Other wording", reason: "tailnet_identity_unavailable")
    for (reply, kind) in [(future, TaskoidError.unknown("future_code")), (recorded, .tailnetIdentityUnavailable), (matchingMessage, .unavailable), (differentMessage, .tailnetIdentityUnavailable)] {
        try await withClient(reply: { _ in reply }) { client in
            do {
                _ = try await client.currentMe()
                Issue.record("Accepted error envelope for \(kind)")
            } catch let error as TaskoidProblemError {
                #expect(error.kind == kind)
            }
        }
    }
}

private struct StaleDetails: Decodable {
    struct Current: Decodable {
        let title: String
        let version: Int
    }

    let current: Current
}

@Test func staleUpdatePreservesTheCurrentTaskAndProblemMetadata() async throws {
    let reply = try fixture("taskUpdate--stale")
    try await withClient(reply: { _ in reply }) { client in
        do {
            _ = try await client.taskUpdate(id: "INB-1", patch: .init(), write: write, ifMatch: ifMatch)
            Issue.record("Accepted stale update")
        } catch let error as TaskoidProblemError {
            #expect(error.kind == .preconditionFailed)
            #expect(error.problem.detail == "Task version has changed")
            #expect(error.problem.requestId == "<request-id>")
            #expect(!error.problem.retryable)
            let details = try #require(error.problem.details)
            let current = try JSONDecoder().decode(StaleDetails.self, from: JSONEncoder().encode(details)).current
            #expect(current.title == "Prepare release notes")
            #expect(current.version == 2)
        }
    }
}

private func requestBody(_ request: URLRequest) throws -> Data {
    if let body = request.httpBody { return body }
    let stream = try #require(request.httpBodyStream)
    stream.open()
    defer { stream.close() }
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while true {
        let count = stream.read(&buffer, maxLength: 4096)
        if count == 0 { return data }
        if count < 0 { throw FixtureError.unreadableBody }
        data.append(contentsOf: buffer.prefix(count))
    }
}

@Test func writesAllHeadersAndEncodesClearSetAndUnchanged() async throws {
    let fixture = try fixture("taskUpdate")
    let reply: Handler = { request in
        #expect(request.httpMethod == "PATCH")
        #expect(request.value(forHTTPHeaderField: "Idempotency-Key") == "fixture-mutation")
        #expect(request.value(forHTTPHeaderField: "If-Match") == "\"1\"")
        #expect(request.value(forHTTPHeaderField: "x-tenant") == "acme")
        #expect(request.value(forHTTPHeaderField: "Taskoid-Actor") == "human")
        #expect(request.value(forHTTPHeaderField: "Taskoid-Session") == fixtureSession.uuidString.lowercased())
        #expect(request.value(forHTTPHeaderField: "Taskoid-Host") == "taskoid-mac------local")
        #expect(request.value(forHTTPHeaderField: "Taskoid-Source") == "ios")
        let value = try JSONSerialization.jsonObject(with: requestBody(request))
        #expect(NSDictionary(dictionary: ["due": NSNull(), "start": ["kind": "date", "date": "2026-12-03"], "estimate": 2.5]).isEqual(value))
        return StubReply(status: fixture.status, body: fixture.body, etag: "\"2\"", replayed: "true")
    }
    let response = try await withClient(source: .ios, reply: reply) { client in
        var patch = TaskoidTaskPatch()
        patch.due = .clear
        patch.start = .set(.date("2026-12-03"))
        patch.estimate = .set(2.5)
        return try await client.taskUpdate(id: "INB-1", patch: patch, write: write, ifMatch: ifMatch)
    }
    #expect(response.metadata.etag == "\"2\"")
    #expect(response.metadata.idempotentReplayed)
}

@Test func unroutingSendsRequiredProjectNullAndDoesNotInventIfMatch() async throws {
    let fixture = try fixture("workLogRoute")
    try await withClient(reply: { request in
        let value = try JSONSerialization.jsonObject(with: requestBody(request))
        #expect(NSDictionary(dictionary: ["projectId": NSNull()]).isEqual(value))
        #expect(request.value(forHTTPHeaderField: "If-Match") == nil)
        return fixture
    }) { client in
        _ = try await client.workLogRoute(id: "fixture", project: .unrouted, write: .init(clientMutationId: "fixture-unroute"))
    }
}

@Test func readsSendTheTenantWithoutWriteAttribution() async throws {
    let fixture = try fixture("currentMe")
    let response = try await withClient(reply: { request in
        #expect(request.value(forHTTPHeaderField: "x-tenant") == "acme")
        for name in ["Idempotency-Key", "If-Match", "Taskoid-Actor", "Taskoid-Session", "Taskoid-Host", "Taskoid-Source"] {
            #expect(request.value(forHTTPHeaderField: name) == nil)
        }
        return fixture
    }) { client in try await client.currentMe() }
    #expect(response.data.workspace.slug == "acme")
}

@Test func hostSanitizerProducesAValidBoundedLabel() {
    #expect(TaskoidMiddleware.sanitizeHost(" .é_") == "taskoid")
    #expect(TaskoidMiddleware.sanitizeHost("._a" + String(repeating: "-z", count: 300)).utf8.count == 255)
    #expect(TaskoidMiddleware.sanitizeHost("mac-pro.local") == "mac-pro.local")
}

@Test func transcodesFractionalWholeAndOffsetDates() throws {
    let transcoder = DateTranscoding()
    let utc = try transcoder.decode("2026-12-01T10:00:00.125Z")
    #expect(try transcoder.encode(utc) == "2026-12-01T10:00:00.125Z")
    #expect(try transcoder.decode("2026-12-01T11:00:00.125+01:00") == utc)
    #expect(try transcoder.decode("2026-12-01T11:00:00+01:00") == utc.addingTimeInterval(-0.125))
    let whole = utc.addingTimeInterval(-0.125)
    #expect(try transcoder.decode("2026-12-01T10:00:00Z") == whole)
    #expect(try transcoder.decode("2026-12-01T10:00Z") == whole)
    #expect(try transcoder.decode("2026-12-01T11:00+01:00") == whole)
    let digits = "123456789"
    let fractions = [0.1, 0.12, 0.123, 0.1234, 0.12345, 0.123456, 0.1234567, 0.12345678, 0.123456789]
    for (index, fraction) in fractions.enumerated() {
        let prefix = digits.prefix(index + 1)
        #expect(try transcoder.decode("2026-12-01T10:00:00.\(prefix)Z") == whole.addingTimeInterval(fraction))
        #expect(try transcoder.decode("2026-12-01T11:00:00.\(prefix)+01:00") == whole.addingTimeInterval(fraction))
    }
    #expect(try transcoder.decode("2026-12-01T10:00:00.125000Z") == utc)
}

@Test func decodesMinutePrecisionDueFromTaskGet() async throws {
    let reply = try fixture("taskGet")
    let json = String(decoding: reply.body, as: UTF8.self)
    let body = json.replacingOccurrences(of: #""due"\s*:\s*null"#, with: #""due":{"kind":"instant","at":"2026-12-01T10:30Z","tz":"UTC"}"#, options: .regularExpression)
    let response = try await withClient(reply: { _ in StubReply(status: reply.status, body: Data(body.utf8)) }) { client in
        try await client.taskGet(id: "INB-1")
    }
    guard case .case2(let due)? = response.data.task.due else {
        Issue.record("Expected an instant due date")
        return
    }
    #expect(due.at == (try DateTranscoding().decode("2026-12-01T10:30:00Z")))
    #expect(due.tz == "UTC")
}
