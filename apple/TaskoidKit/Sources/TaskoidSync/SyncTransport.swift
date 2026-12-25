import Foundation
import TaskoidAPI
import TaskoidStore

package typealias SyncSnapshot = Components.Schemas.SyncSnapshotResponse.DataPayload
package typealias SyncOverview = Components.Schemas.OverviewResponse.DataPayload
package typealias SyncPortfolio = Components.Schemas.PortfolioResponse.DataPayload
package typealias QuickRequest = Components.Schemas.TasksQuickRequest
package typealias PortfolioQuery = Operations.Portfolio.Input.Query

package struct VerifiedScope: Sendable {
    package let identity: StoreIdentity
    package let workspaceSlug: String
    package let timezone: String
    package let inboxProjectId: String
    package let actorID: String?

    package init(identity: StoreIdentity, workspaceSlug: String, timezone: String, inboxProjectId: String, actorID: String? = nil) {
        self.identity = identity
        self.workspaceSlug = workspaceSlug
        self.timezone = timezone
        self.inboxProjectId = inboxProjectId
        self.actorID = actorID
    }
}

package struct SyncReceipt: Codable, Equatable, Sendable {
    package let idempotentReplayed: Bool
    package let etag: String?
    package let commentID: String?
    package let taskID: String?
    package let projectID: String?
    package let epicID: String?

    package init(idempotentReplayed: Bool, etag: String? = nil, commentID: String? = nil, taskID: String? = nil,
                 projectID: String? = nil, epicID: String? = nil) {
        self.idempotentReplayed = idempotentReplayed
        self.etag = etag
        self.commentID = commentID
        self.taskID = taskID
        self.projectID = projectID
        self.epicID = epicID
    }

    init(_ metadata: TaskoidResponseMetadata, commentID: String? = nil, taskID: String? = nil, projectID: String? = nil, epicID: String? = nil) {
        self.init(idempotentReplayed: metadata.idempotentReplayed, etag: metadata.etag, commentID: commentID, taskID: taskID,
                  projectID: projectID, epicID: epicID)
    }
}

package protocol ScopedTransport: Sendable {
    var scope: StoreIdentity { get }
    func verifyScope() async throws -> VerifiedScope
}

package protocol SyncTransport: ScopedTransport {
    var receiptBinding: String { get }
    func hasChanges(since: String) async throws -> Bool
    func snapshot() async throws -> SyncSnapshot
    func overview() async throws -> SyncOverview
    func portfolio(_ query: PortfolioQuery) async throws -> SyncPortfolio
    func previewQuick(_ request: QuickRequest) async throws -> QuickPreview
    func send(_ command: SyncCommand, idempotencyKey: String) async throws -> SyncReceipt
}

package enum SyncError: Error, Equatable {
    case invalidOrigin
    case httpsRequired
    case scopeMismatch
    case accessLost
    case busy
    case superseded
    case problem(TaskoidError)
    case httpDenial(status: Int)
    case network
    case invalidResponse
    case unknownProblem
    case invalidCommand
    case quickAddUnresolved
    case invalidClock
    case invalidReceiptBinding
    case signInRequired
}

package enum SyncCredential: Sendable {
    case authorization(String)
    case cookie(String)

    fileprivate var headers: [String: String] {
        switch self {
        case .authorization(let value): ["Authorization": value]
        case .cookie(let value): ["Cookie": value]
        }
    }
}

package struct TransferLimits: Equatable, Sendable {
    package static let request = Self(idle: 30, total: 30)
    package static let snapshot = Self(idle: 30, total: 300)

    package let idle: TimeInterval
    package let total: TimeInterval

    package init(idle: TimeInterval, total: TimeInterval) {
        self.idle = idle
        self.total = total
    }
}

package struct HTTPSyncTransport: SyncTransport {
    package let scope: StoreIdentity
    package let receiptBinding: String
    private let workspaceSlug: String
    private let client: TaskoidClient
    private let snapshotClient: TaskoidClient
    private let snapshotTotal: TimeInterval

    package init(
        scope: StoreIdentity,
        workspaceSlug: String,
        sessionID: UUID,
        host: String,
        credential: SyncCredential? = nil,
        receiptBinding: String = UUID().uuidString.lowercased(),
        session: URLSession? = nil,
        requestLimits: TransferLimits = .request,
        snapshotLimits: TransferLimits = .snapshot,
        authorizer: (any TaskoidBearerAuthorizer)? = nil
    ) throws {
        let origin = try Self.origin(scope.origin)
        guard let binding = UUID(uuidString: receiptBinding), binding.uuid.6 >> 4 == 4, binding.uuid.8 >> 6 == 2 else {
            throw SyncError.invalidReceiptBinding
        }
        self.scope = StoreIdentity(origin: origin.absoluteString, principalId: scope.principalId, workspaceId: scope.workspaceId)
        self.receiptBinding = binding.uuidString.lowercased()
        self.workspaceSlug = workspaceSlug
        let client = { (limits: TransferLimits) in
            TaskoidClient(
                serverURL: origin, workspaceSlug: workspaceSlug, sessionID: sessionID, host: host,
                session: session ?? Self.session(credential: credential, limits: limits), authorizer: authorizer
            )
        }
        self.client = client(requestLimits)
        snapshotClient = client(snapshotLimits)
        snapshotTotal = snapshotLimits.total
    }

    package static func origin(_ value: String) throws -> URL {
        guard var parts = URLComponents(string: value),
              let scheme = parts.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = parts.percentEncodedHost?.lowercased(), !host.isEmpty, !host.contains("%"),
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.percentEncodedPath.isEmpty || parts.percentEncodedPath == "/",
              parts.port.map({ (1...65535).contains($0) }) ?? true else {
            throw SyncError.invalidOrigin
        }
        if scheme == "http" {
            #if DEBUG
            guard ["localhost", "127.0.0.1", "[::1]"].contains(host) else { throw SyncError.httpsRequired }
            #else
            throw SyncError.httpsRequired
            #endif
        }
        parts.scheme = scheme
        parts.percentEncodedHost = host
        parts.path = ""
        if (scheme == "https" && parts.port == 443) || (scheme == "http" && parts.port == 80) {
            parts.port = nil
        }
        guard let origin = parts.url else { throw SyncError.invalidOrigin }
        return origin
    }

    package static func session(credential: SyncCredential? = nil, limits: TransferLimits = .request) -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = limits.idle
        configuration.timeoutIntervalForResource = limits.total
        configuration.httpAdditionalHeaders = credential?.headers
        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }

    package func verifyScope() async throws -> VerifiedScope {
        let me = try await request { try await client.currentMe().data }
        guard me.user.id == scope.principalId, me.workspace.id == scope.workspaceId,
              me.workspace.slug == workspaceSlug else { throw SyncError.scopeMismatch }
        return .init(identity: scope, workspaceSlug: me.workspace.slug, timezone: me.workspace.timezone,
                     inboxProjectId: me.inboxProjectId, actorID: me.actor?.id)
    }

    package func hasChanges(since: String) async throws -> Bool {
        try await request {
            let page = try await client.changes(.init(since: since, limit: 1)).data
            return page.nextSeq != since || !page.items.isEmpty
        }
    }

    package func snapshot() async throws -> SyncSnapshot {
        try await request {
            try await Self.withDeadline(snapshotTotal) { [snapshotClient] in try await snapshotClient.syncSnapshot().data }
        }
    }

    package func overview() async throws -> SyncOverview {
        try await request { try await client.overview().data }
    }

    package func portfolio(_ query: PortfolioQuery) async throws -> SyncPortfolio {
        try await request { try await client.portfolio(query).data }
    }

    package func previewQuick(_ body: QuickRequest) async throws -> QuickPreview {
        guard body.mode == .preview, body.acceptOneOff != true else { throw SyncError.invalidCommand }
        return try await request {
            guard let preview = try await client.tasksQuick(body).data.value1?.preview else {
                throw SyncError.invalidResponse
            }
            return QuickPreview(preview)
        }
    }

    package func send(_ command: SyncCommand, idempotencyKey: String) async throws -> SyncReceipt {
        let write = TaskoidWriteOptions(clientMutationId: idempotencyKey)
        return try await request {
            let metadata: TaskoidResponseMetadata
            switch command {
            case .quickCapture(let capture):
                let response = try await client.tasksQuick(capture.request(.create), write: write)
                guard let task = response.data.value2?.task else { throw SyncError.invalidResponse }
                return SyncReceipt(response.metadata, taskID: task.id)
            case .createTask(let body):
                let response = try await client.tasksCreate(body, write: write)
                guard let task = response.data.value1?.task else { throw SyncError.invalidResponse }
                return SyncReceipt(response.metadata, taskID: task.id)
            case .updateTask(let id, let ifMatch, let body):
                metadata = try await client.taskUpdate(id: id, body: body, write: write, ifMatch: ifMatch).metadata
            case .completeTask(let id, let ifMatch, let body):
                metadata = try await client.taskComplete(id: id, body: body, write: write, ifMatch: ifMatch).metadata
            case .reopenTask(let id, let ifMatch, let body):
                metadata = try await client.taskReopen(id: id, body: body, write: write, ifMatch: ifMatch).metadata
            case .addComment(let id, let body):
                let response = try await client.commentCreate(id: id, body: body, write: write)
                guard let comment = response.data.value1?.comment else { throw SyncError.invalidResponse }
                return SyncReceipt(response.metadata, commentID: comment.id)
            case .updateComment(let id, let ifMatch, let body):
                metadata = try await client.commentUpdate(id: id, body: body, write: write, ifMatch: ifMatch).metadata
            case .deleteComment(let id, let ifMatch):
                metadata = try await client.commentDelete(id: id, write: write, ifMatch: ifMatch).metadata
            case .createProject(let body):
                let response = try await client.projectCreate(body, write: write)
                guard let project = response.data.value1 else { throw SyncError.invalidResponse }
                return SyncReceipt(response.metadata, projectID: project.id)
            case .updateProject(let id, let ifMatch, let body):
                metadata = try await client.projectUpdate(id: id, body: body, write: write, ifMatch: ifMatch).metadata
            case .createEpic(let body):
                let response = try await client.epicCreate(body, write: write)
                guard let epic = response.data.value1?.epic else { throw SyncError.invalidResponse }
                return SyncReceipt(response.metadata, epicID: epic.id)
            case .updateEpic(let id, let ifMatch, let body):
                metadata = try await client.epicUpdate(id: id, body: body, write: write, ifMatch: ifMatch).metadata
            case .transitionEpic(let id, let ifMatch, let transition):
                metadata = try await move(epicID: id, by: transition, write: write, ifMatch: ifMatch)
            }
            return SyncReceipt(metadata)
        }
    }

    private func move(epicID id: String, by transition: EpicTransition, write: TaskoidWriteOptions,
                      ifMatch: String) async throws -> TaskoidResponseMetadata {
        switch transition.action {
        case .start:
            try await client.epicStart(id: id, write: write, ifMatch: ifMatch).metadata
        case .complete:
            try await client.epicComplete(id: id, body: .init(openTasks: transition.openTasks.flatMap { .init(rawValue: $0.rawValue) }),
                                          write: write, ifMatch: ifMatch).metadata
        case .cancel:
            try await client.epicCancel(id: id, body: .init(openTasks: transition.openTasks.flatMap { .init(rawValue: $0.rawValue) }),
                                        write: write, ifMatch: ifMatch).metadata
        case .reopen:
            try await client.epicReopen(id: id, write: write, ifMatch: ifMatch).metadata
        }
    }

    private func request<Value>(_ operation: () async throws -> Value) async throws -> Value {
        try await Self.normalized(operation)
    }

    private static func withDeadline<Value: Sendable>(
        _ total: TimeInterval, _ operation: @escaping @Sendable () async throws -> Value
    ) async throws -> Value {
        let (results, result) = AsyncThrowingStream.makeStream(of: Value.self)
        let work = Task {
            do {
                result.yield(try await operation())
                result.finish()
            } catch {
                result.finish(throwing: error)
            }
        }
        let timer = Task {
            try await Task.sleep(for: .seconds(total), clock: .continuous)
            result.finish(throwing: URLError(.timedOut))
        }
        defer {
            work.cancel()
            timer.cancel()
        }
        for try await value in results { return value }
        throw CancellationError()
    }

    static func normalized<Value>(_ operation: () async throws -> Value) async throws -> Value {
        do {
            return try await operation()
        } catch let error as TaskoidProblemError {
            let status = error.problem.status
            if status == 400, error.kind == .validation,
               let details = error.problem.details?.value as? [String: (any Sendable)?],
               details["reason"] as? String == "quick_add_unresolved" {
                throw SyncError.quickAddUnresolved
            }
            if error.kind == .cursorExpired && status != 410 { throw SyncError.invalidResponse }
            if case .unknown = error.kind {
                throw [401, 403].contains(status) ? SyncError.httpDenial(status: status) : .unknownProblem
            }
            throw SyncError.problem(error.kind)
        } catch let error as SyncError {
            throw error
        } catch let error as TaskoidProtocolError {
            if case .invalidProblem(let status) = error {
                if [401, 403].contains(status) { throw SyncError.httpDenial(status: status) }
                if status >= 500 { throw SyncError.problem(.unavailable) }
            }
            throw SyncError.invalidResponse
        } catch let error as OAuthFailure {
            switch error {
            case .signInRequired: throw SyncError.signInRequired
            case .serverUnavailable: throw SyncError.problem(.unavailable)
            default: throw SyncError.invalidResponse
            }
        } catch is URLError {
            try Task.checkCancellation()
            throw SyncError.network
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw SyncError.invalidResponse
        }
    }
}

extension HTTPSyncTransport: ChangeFeedTransport {
    package func changes(since: String, limit: Int) async throws -> SyncChangePage {
        try await request { try await client.changes(.init(since: since, limit: limit)).data }
    }

    package func task(id: String) async throws -> SyncTaskWire {
        try await request { try await WireJSON.decode(SyncTaskWire.self, from: WireJSON.encode(client.taskGet(id: id).data.task)) }
    }

    package func epic(id: String) async throws -> SyncEpicWire {
        try await request { try await WireJSON.decode(SyncEpicWire.self, from: WireJSON.encode(client.epicGet(id: id).data)) }
    }

    package func comments(taskID: String) async throws -> [SyncCommentWire] {
        try await request {
            var items: [SyncCommentWire] = []
            var cursor: String?
            for _ in 0..<ChangeFeed.pageLimit {
                let page = try await client.taskComments(id: taskID, query: .init(cursor: cursor, limit: ChangeFeed.pageSize)).data
                items += try page.items.map { try WireJSON.decode(SyncCommentWire.self, from: WireJSON.encode($0)) }
                guard let next = page.nextCursor else { return items }
                guard next != cursor else { throw SyncError.invalidResponse }
                cursor = next
            }
            throw SyncError.invalidResponse
        }
    }
}

extension HTTPSyncTransport: PortfolioReadTransport {
    package func readPortfolio(_ days: PortfolioDays) async throws -> PortfolioData {
        try await PortfolioData(portfolio(.init(from: days.from, to: days.through, includeClosed: ._true)))
    }

    package func epicSummary(id: String) async throws -> EpicSummary {
        let epic = try await request { try await client.epicGet(id: id).data }
        guard epic.id == id, epic.workspaceId == scope.workspaceId else { throw SyncError.invalidResponse }
        return .init(name: epic.name, ref: epic.ref, description: epic.description, state: epic.state.rawValue,
                     percent: epic.progress.percent.map(Double.init), completed: epic.progress.completed, total: epic.progress.total)
    }

    package func epicTasks(epicID: String, cursor: String?) async throws -> PortfolioPage<EpicTask> {
        let page = try await request { try await client.tasks(.init(cursor: cursor, limit: 50, epicId: epicID)).data }
        guard page.items.allSatisfy({ $0.epicId == epicID }) else { throw SyncError.invalidResponse }
        return .init(items: page.items.map { .init(id: $0.id, ref: $0.ref, title: $0.title, status: $0.statusCategory) },
                     nextCursor: page.nextCursor)
    }

    package func epicWorkLogs(epicID: String, cursor: String?) async throws -> PortfolioPage<EpicWorkLog> {
        let page = try await request { try await client.workLogs(.init(cursor: cursor, limit: 50, epicId: epicID)).data }
        return .init(items: page.items.map(EpicWorkLog.init), nextCursor: page.nextCursor)
    }
}

extension HTTPSyncTransport: WorkspaceReadTransport {
    package func workLog(id: String) async throws -> EpicWorkLog {
        let log = try await request { try await client.workLogGet(id: id).data }
        guard log.id == id else { throw SyncError.invalidResponse }
        let action: EpicWorkLog.Action? = switch log.open {
        case .case1(let open): .url(open.url)
        case .case2(let open): .terminal(open.argv)
        case .case3(let open): .copy(open.text, label: open.label)
        case .case4: nil
        }
        return .init(id: log.id, title: log.title ?? String(localized: "Untitled WorkLog"), host: log.host, agentKind: log.agentKind,
                     state: log.state, timestamp: log.lastActivityAt, action: action)
    }

    package func taskWorkLogs(taskID: String, cursor: String?) async throws -> PortfolioPage<EpicWorkLog> {
        let page = try await request { try await client.workLogs(.init(cursor: cursor, limit: 50, taskId: taskID)).data }
        return .init(items: page.items.map(EpicWorkLog.init), nextCursor: page.nextCursor)
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest
    ) async -> URLRequest? {
        nil
    }
}
