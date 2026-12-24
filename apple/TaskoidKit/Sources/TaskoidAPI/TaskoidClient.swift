import Foundation
import OpenAPIRuntime
import OpenAPIURLSession

package struct TaskoidResponse<Value: Sendable>: Sendable {
    package let data: Value
    package let metadata: TaskoidResponseMetadata
}

package enum Patch<Value: Encodable & Sendable>: Sendable {
    case unchanged
    case clear
    case set(Value)

    fileprivate func encode() throws -> OpenAPIValueContainer? {
        switch self {
        case .unchanged: nil
        case .clear: try OpenAPIValueContainer()
        case .set(let value): try JSONDecoder().decode(OpenAPIValueContainer.self, from: JSONEncoder().encode(value))
        }
    }
}

package enum TaskoidDateSpec: Encodable, Sendable {
    case date(String)
    case instant(Date, timezone: String)

    private enum Key: CodingKey { case kind, date, at, tz }

    package func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: Key.self)
        switch self {
        case .date(let date):
            try container.encode("date", forKey: .kind)
            try container.encode(date, forKey: .date)
        case .instant(let date, let timezone):
            try container.encode("instant", forKey: .kind)
            try container.encode(DateTranscoding().encode(date), forKey: .at)
            try container.encode(timezone, forKey: .tz)
        }
    }
}

package enum TaskoidWorkLogProject: Sendable {
    case project(String)
    case unrouted

    fileprivate func encode() throws -> OpenAPIValueContainer {
        switch self {
        case .project(let id): try OpenAPIValueContainer(unvalidatedValue: id)
        case .unrouted: try OpenAPIValueContainer()
        }
    }
}

package struct TaskoidTaskPatch: Sendable {
    package var title: String?
    package var description: String?
    package var parentId: Patch<String> = .unchanged
    package var epicId: Patch<String> = .unchanged
    package var projectId: String?
    package var statusId: String?
    package var sectionId: Patch<String> = .unchanged
    package var priority: Int?
    package var labelIds: Components.Schemas.TaskUpdateRequest.LabelIdsPayload?
    package var due: Patch<TaskoidDateSpec> = .unchanged
    package var deadline: Patch<TaskoidDateSpec> = .unchanged
    package var start: Patch<TaskoidDateSpec> = .unchanged
    package var durationMinutes: Patch<Int> = .unchanged
    package var estimate: Patch<Double> = .unchanged
    package var blocked: Bool?
    package var blockedReason: Patch<String> = .unchanged
    package var assigneeActorId: Patch<String> = .unchanged
    package var externalRefs: Components.Schemas.TaskUpdateRequest.ExternalRefsPayload?
    package var position: Components.Schemas.TaskUpdateRequest.PositionPayload?
    package var cascade: Components.Schemas.TaskUpdateRequest.CascadePayload?

    package init() {}

    package func encode() throws -> Components.Schemas.TaskUpdateRequest {
        try .init(
            title: title, description: description, parentId: parentId.encode(), epicId: epicId.encode(),
            projectId: projectId, statusId: statusId, sectionId: sectionId.encode(), priority: priority, labelIds: labelIds,
            due: due.encode(), deadline: deadline.encode(), start: start.encode(), durationMinutes: durationMinutes.encode(),
            estimate: estimate.encode(), blocked: blocked, blockedReason: blockedReason.encode(), assigneeActorId: assigneeActorId.encode(),
            externalRefs: externalRefs, position: position, cascade: cascade
        )
    }
}

package struct TaskoidProjectPatch: Sendable {
    package var key: String?
    package var name: String?
    package var description: String?
    package var color: String?
    package var icon: Patch<String> = .unchanged
    package var parentId: Patch<String> = .unchanged

    package init() {}

    package func encode() throws -> Components.Schemas.ProjectUpdateRequest {
        try .init(key: key, name: name, description: description, color: color, icon: icon.encode(), parentId: parentId.encode())
    }
}

package struct TaskoidEpicPatch: Sendable {
    package var name: String?
    package var description: String?
    package var color: String?
    package var startOn: Patch<String> = .unchanged
    package var targetOn: Patch<String> = .unchanged

    package init() {}

    package func encode() throws -> Components.Schemas.EpicUpdateRequest {
        try .init(name: name, description: description, startOn: startOn.encode(), targetOn: targetOn.encode(), color: color)
    }
}

package enum TaskoidSource: String, Sendable {
    case macos, ios

    package static var platformDefault: Self {
        #if os(iOS)
        .ios
        #else
        .macos
        #endif
    }
}

package struct TaskoidClient: Sendable {
    private let serverURL: URL
    private let workspaceSlug: String?
    private let sessionID: UUID
    private let host: String
    private let source: TaskoidSource
    private let transport: URLSessionTransport
    private let authorizer: (any TaskoidBearerAuthorizer)?

    package init(serverURL: URL, workspaceSlug: String?, sessionID: UUID, host: String, session: URLSession,
                 source: TaskoidSource = .platformDefault, authorizer: (any TaskoidBearerAuthorizer)? = nil) {
        self.serverURL = serverURL
        self.authorizer = authorizer
        self.workspaceSlug = workspaceSlug
        self.sessionID = sessionID
        self.host = host
        self.source = source
        self.transport = URLSessionTransport(configuration: .init(session: session, httpBodyProcessingMode: .buffered))
    }

    private func perform<Envelope: SuccessEnvelope>(
        _ write: TaskoidWriteOptions? = nil, ifMatch: String? = nil, operation: (Client) async throws -> Envelope
    ) async throws -> TaskoidResponse<Envelope.Payload> {
        let metadata = ResponseMetadataCapture()
        let middleware = TaskoidMiddleware(workspaceSlug: workspaceSlug, sessionID: sessionID, host: host, source: source, write: write, ifMatch: ifMatch, metadata: metadata)
        let middlewares: [any ClientMiddleware] = [middleware] + (authorizer.map { [BearerMiddleware(authorizer: $0)] } ?? [])
        let client = Client(serverURL: serverURL, configuration: .init(dateTranscoder: DateTranscoding()), transport: transport, middlewares: middlewares)
        do {
            let response = try await operation(client)
            guard response.ok else { throw TaskoidProtocolError.invalidSuccessEnvelope }
            return await TaskoidResponse(data: response.data, metadata: metadata.value)
        } catch let error as ClientError {
            throw error.underlyingError
        }
    }

    package func currentMe() async throws -> TaskoidResponse<Components.Schemas.CurrentMeResponse.DataPayload> {
        try await perform { try await $0.currentMe(.init()).ok.body.json }
    }

    package func workspace() async throws -> TaskoidResponse<Components.Schemas.WorkspaceResponse.DataPayload> {
        try await perform { try await $0.workspace(.init()).ok.body.json }
    }

    package func syncSnapshot() async throws -> TaskoidResponse<Components.Schemas.SyncSnapshotResponse.DataPayload> {
        try await perform { try await $0.syncSnapshot(.init()).ok.body.json }
    }

    package func changes(_ query: Operations.Changes.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.ChangesResponse.DataPayload> {
        try await perform { try await $0.changes(.init(query: query)).ok.body.json }
    }

    package func portfolio(_ query: Operations.Portfolio.Input.Query) async throws -> TaskoidResponse<Components.Schemas.PortfolioResponse.DataPayload> {
        try await perform { try await $0.portfolio(.init(query: query)).ok.body.json }
    }

    package func overview() async throws -> TaskoidResponse<Components.Schemas.OverviewResponse.DataPayload> {
        try await perform { try await $0.overview(.init()).ok.body.json }
    }

    package func tasks(_ query: Operations.Tasks.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.TasksResponse.DataPayload> {
        try await perform { try await $0.tasks(.init(query: query)).ok.body.json }
    }

    package func taskGet(id: String) async throws -> TaskoidResponse<Components.Schemas.TaskGetResponse.DataPayload> {
        try await perform { try await $0.taskGet(.init(path: .init(id: id))).ok.body.json }
    }

    package func epicGet(id: String) async throws -> TaskoidResponse<Components.Schemas.EpicGetResponse.DataPayload> {
        try await perform { try await $0.epicGet(.init(path: .init(id: id))).ok.body.json }
    }

    package func epics(_ query: Operations.Epics.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.EpicsResponse.DataPayload> {
        try await perform { try await $0.epics(.init(query: query)).ok.body.json }
    }

    package func workLogs(_ query: Operations.WorkLogs.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.WorkLogsResponse.DataPayload> {
        try await perform { try await $0.workLogs(.init(query: query)).ok.body.json }
    }

    package func workLogGet(id: String, query: Operations.WorkLogGet.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.WorkLogGetResponse.DataPayload> {
        try await perform { try await $0.workLogGet(.init(path: .init(id: id), query: query)).ok.body.json }
    }

    package func agentFeed(_ query: Operations.AgentFeed.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.AgentFeedResponse.DataPayload> {
        try await perform { try await $0.agentFeed(.init(query: query)).ok.body.json }
    }

    package func taskComments(id: String, query: Operations.TaskComments.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.TaskCommentsResponse.DataPayload> {
        try await perform { try await $0.taskComments(.init(path: .init(id: id), query: query)).ok.body.json }
    }

    package func tasksQuick(_ body: Components.Schemas.TasksQuickRequest, write: TaskoidWriteOptions? = nil, query: Operations.TasksQuick.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.TasksQuickResponse.DataPayload> {
        try await perform(write) { try await $0.tasksQuick(.init(query: query, body: .json(body))).ok.body.json }
    }

    package func tasksCreate(_ body: Components.Schemas.TasksCreateRequest, write: TaskoidWriteOptions, query: Operations.TasksCreate.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.TasksCreateResponse.DataPayload> {
        try await perform(write) { try await $0.tasksCreate(.init(query: query, body: .json(body))).ok.body.json }
    }

    package func taskUpdate(id: String, patch: TaskoidTaskPatch, write: TaskoidWriteOptions, ifMatch: String? = nil, query: Operations.TaskUpdate.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.TaskUpdateResponse.DataPayload> {
        try await taskUpdate(id: id, body: patch.encode(), write: write, ifMatch: ifMatch, query: query)
    }

    package func taskUpdate(id: String, body: Components.Schemas.TaskUpdateRequest, write: TaskoidWriteOptions, ifMatch: String? = nil, query: Operations.TaskUpdate.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.TaskUpdateResponse.DataPayload> {
        try await perform(write, ifMatch: ifMatch) { try await $0.taskUpdate(.init(path: .init(id: id), query: query, body: .json(body))).ok.body.json }
    }

    package func taskComplete(id: String, body: Components.Schemas.TaskCompleteRequest = .init(), write: TaskoidWriteOptions, ifMatch: String? = nil, query: Operations.TaskComplete.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.TaskCompleteResponse.DataPayload> {
        try await perform(write, ifMatch: ifMatch) { try await $0.taskComplete(.init(path: .init(id: id), query: query, body: .json(body))).ok.body.json }
    }

    package func taskReopen(id: String, body: Components.Schemas.TaskReopenRequest = .init(), write: TaskoidWriteOptions, ifMatch: String? = nil, query: Operations.TaskReopen.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.TaskReopenResponse.DataPayload> {
        try await perform(write, ifMatch: ifMatch) { try await $0.taskReopen(.init(path: .init(id: id), query: query, body: .json(body))).ok.body.json }
    }

    package func commentCreate(id: String, body: Components.Schemas.CommentCreateRequest, write: TaskoidWriteOptions, query: Operations.CommentCreate.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.CommentCreateResponse.DataPayload> {
        try await perform(write) { try await $0.commentCreate(.init(path: .init(id: id), query: query, body: .json(body))).ok.body.json }
    }

    package func workLogRoute(id: String, project: TaskoidWorkLogProject, write: TaskoidWriteOptions, ifMatch: String? = nil, query: Operations.WorkLogRoute.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.WorkLogRouteResponse.DataPayload> {
        let body = try Components.Schemas.WorkLogRouteRequest(projectId: project.encode())
        return try await perform(write, ifMatch: ifMatch) { try await $0.workLogRoute(.init(path: .init(id: id), query: query, body: .json(body))).ok.body.json }
    }

    package func commentUpdate(id: String, body: Components.Schemas.CommentUpdateRequest, write: TaskoidWriteOptions, ifMatch: String, query: Operations.CommentUpdate.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.CommentUpdateResponse.DataPayload> {
        try await perform(write, ifMatch: ifMatch) { try await $0.commentUpdate(.init(path: .init(id: id), query: query, body: .json(body))).ok.body.json }
    }

    package func commentDelete(id: String, body: Components.Schemas.CommentDeleteRequest = .init(), write: TaskoidWriteOptions, ifMatch: String, query: Operations.CommentDelete.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.CommentDeleteResponse.DataPayload> {
        try await perform(write, ifMatch: ifMatch) { try await $0.commentDelete(.init(path: .init(id: id), query: query, body: .json(body))).ok.body.json }
    }

    package func projectCreate(_ body: Components.Schemas.ProjectCreateRequest, write: TaskoidWriteOptions, query: Operations.ProjectCreate.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.ProjectCreateResponse.DataPayload> {
        try await perform(write) { try await $0.projectCreate(.init(query: query, body: .json(body))).ok.body.json }
    }

    package func projectUpdate(id: String, body: Components.Schemas.ProjectUpdateRequest, write: TaskoidWriteOptions, ifMatch: String, query: Operations.ProjectUpdate.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.ProjectUpdateResponse.DataPayload> {
        try await perform(write, ifMatch: ifMatch) { try await $0.projectUpdate(.init(path: .init(id: id), query: query, body: .json(body))).ok.body.json }
    }

    package func epicCreate(_ body: Components.Schemas.EpicCreateRequest, write: TaskoidWriteOptions, query: Operations.EpicCreate.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.EpicCreateResponse.DataPayload> {
        try await perform(write) { try await $0.epicCreate(.init(query: query, body: .json(body))).ok.body.json }
    }

    package func epicUpdate(id: String, body: Components.Schemas.EpicUpdateRequest, write: TaskoidWriteOptions, ifMatch: String, query: Operations.EpicUpdate.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.EpicUpdateResponse.DataPayload> {
        try await perform(write, ifMatch: ifMatch) { try await $0.epicUpdate(.init(path: .init(id: id), query: query, body: .json(body))).ok.body.json }
    }

    package func epicStart(id: String, body: Components.Schemas.EpicStartRequest = .init(), write: TaskoidWriteOptions, ifMatch: String, query: Operations.EpicStart.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.EpicStartResponse.DataPayload> {
        try await perform(write, ifMatch: ifMatch) { try await $0.epicStart(.init(path: .init(id: id), query: query, body: .json(body))).ok.body.json }
    }

    package func epicComplete(id: String, body: Components.Schemas.EpicCompleteRequest = .init(), write: TaskoidWriteOptions, ifMatch: String, query: Operations.EpicComplete.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.EpicCompleteResponse.DataPayload> {
        try await perform(write, ifMatch: ifMatch) { try await $0.epicComplete(.init(path: .init(id: id), query: query, body: .json(body))).ok.body.json }
    }

    package func epicCancel(id: String, body: Components.Schemas.EpicCancelRequest = .init(), write: TaskoidWriteOptions, ifMatch: String, query: Operations.EpicCancel.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.EpicCancelResponse.DataPayload> {
        try await perform(write, ifMatch: ifMatch) { try await $0.epicCancel(.init(path: .init(id: id), query: query, body: .json(body))).ok.body.json }
    }

    package func epicReopen(id: String, body: Components.Schemas.EpicReopenRequest = .init(), write: TaskoidWriteOptions, ifMatch: String, query: Operations.EpicReopen.Input.Query = .init()) async throws -> TaskoidResponse<Components.Schemas.EpicReopenResponse.DataPayload> {
        try await perform(write, ifMatch: ifMatch) { try await $0.epicReopen(.init(path: .init(id: id), query: query, body: .json(body))).ok.body.json }
    }
}

private protocol SuccessEnvelope {
    associatedtype Payload: Sendable
    var ok: Bool { get }
    var data: Payload { get }
}

extension Components.Schemas.CurrentMeResponse: SuccessEnvelope {}
extension Components.Schemas.WorkspaceResponse: SuccessEnvelope {}
extension Components.Schemas.SyncSnapshotResponse: SuccessEnvelope {}
extension Components.Schemas.ChangesResponse: SuccessEnvelope {}
extension Components.Schemas.PortfolioResponse: SuccessEnvelope {}
extension Components.Schemas.OverviewResponse: SuccessEnvelope {}
extension Components.Schemas.TasksResponse: SuccessEnvelope {}
extension Components.Schemas.TaskGetResponse: SuccessEnvelope {}
extension Components.Schemas.EpicGetResponse: SuccessEnvelope {}
extension Components.Schemas.EpicsResponse: SuccessEnvelope {}
extension Components.Schemas.WorkLogsResponse: SuccessEnvelope {}
extension Components.Schemas.WorkLogGetResponse: SuccessEnvelope {}
extension Components.Schemas.AgentFeedResponse: SuccessEnvelope {}
extension Components.Schemas.TaskCommentsResponse: SuccessEnvelope {}
extension Components.Schemas.TasksQuickResponse: SuccessEnvelope {}
extension Components.Schemas.TasksCreateResponse: SuccessEnvelope {}
extension Components.Schemas.TaskUpdateResponse: SuccessEnvelope {}
extension Components.Schemas.TaskCompleteResponse: SuccessEnvelope {}
extension Components.Schemas.TaskReopenResponse: SuccessEnvelope {}
extension Components.Schemas.CommentCreateResponse: SuccessEnvelope {}
extension Components.Schemas.WorkLogRouteResponse: SuccessEnvelope {}
extension Components.Schemas.CommentUpdateResponse: SuccessEnvelope {}
extension Components.Schemas.CommentDeleteResponse: SuccessEnvelope {}
extension Components.Schemas.ProjectCreateResponse: SuccessEnvelope {}
extension Components.Schemas.ProjectUpdateResponse: SuccessEnvelope {}
extension Components.Schemas.EpicCreateResponse: SuccessEnvelope {}
extension Components.Schemas.EpicUpdateResponse: SuccessEnvelope {}
extension Components.Schemas.EpicStartResponse: SuccessEnvelope {}
extension Components.Schemas.EpicCompleteResponse: SuccessEnvelope {}
extension Components.Schemas.EpicCancelResponse: SuccessEnvelope {}
extension Components.Schemas.EpicReopenResponse: SuccessEnvelope {}
