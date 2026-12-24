import Foundation
import TaskoidAPI
import TaskoidStore

package struct QuickCapture: Sendable {
    package let text: String
    package let context: Context

    package struct Context: Codable, Sendable {
        let referenceInstant: Date
        let timezone: String
        let locale: QuickRequest.LocalePayload
        let projectId: String?
        let acceptOneOff: Bool?
    }

    package var referenceInstant: Date { context.referenceInstant }
    package var timezone: String { context.timezone }
    package var acceptsOneOff: Bool { context.acceptOneOff == true }

    package init(text: String, referenceInstant: Date, timezone: String, locale: QuickRequest.LocalePayload,
                 projectId: String? = nil, acceptOneOff: Bool? = nil) {
        self.init(text: text, context: .init(referenceInstant: referenceInstant, timezone: timezone, locale: locale,
                                            projectId: projectId, acceptOneOff: acceptOneOff))
    }

    package func asOneOff() -> Self {
        .init(text: text, referenceInstant: context.referenceInstant, timezone: context.timezone, locale: context.locale,
              projectId: context.projectId, acceptOneOff: true)
    }

    private init(text: String, context: Context) {
        self.text = text
        self.context = context
    }

    init(entry: OutboxRecord) throws {
        guard let text = entry.rawText, !text.isEmpty else { throw SyncError.invalidCommand }
        self.init(text: text, context: try WireJSON.decode(Context.self, from: entry.payload))
    }

    package func enqueueFromExtension(_ writer: ExtensionCaptureWriter) async throws -> OutboxRecord {
        let entry = try SyncCommand.quickCapture(self).entry(createdAt: .now, mutationID: UUID())
        return try await Task.detached(priority: .userInitiated) { try writer.enqueue(entry) }.value
    }

    func request(_ mode: QuickRequest.ModePayload) -> QuickRequest {
        .init(text: text, mode: mode, referenceInstant: context.referenceInstant, timezone: context.timezone,
              locale: context.locale, acceptOneOff: mode == .create ? context.acceptOneOff : nil, projectId: context.projectId)
    }
}

package enum SyncCommand: Sendable {
    case quickCapture(QuickCapture)
    case createTask(Components.Schemas.TasksCreateRequest)
    case updateTask(id: String, ifMatch: String, body: Components.Schemas.TaskUpdateRequest)
    case completeTask(id: String, ifMatch: String?, body: Components.Schemas.TaskCompleteRequest)
    case reopenTask(id: String, ifMatch: String?, body: Components.Schemas.TaskReopenRequest)
    case addComment(id: String, body: Components.Schemas.CommentCreateRequest)
    case updateComment(id: String, ifMatch: String, body: Components.Schemas.CommentUpdateRequest)
    case deleteComment(id: String, ifMatch: String)
    case createProject(Components.Schemas.ProjectCreateRequest)
    case updateProject(id: String, ifMatch: String, body: Components.Schemas.ProjectUpdateRequest)
    case createEpic(Components.Schemas.EpicCreateRequest)
    case updateEpic(id: String, ifMatch: String, body: Components.Schemas.EpicUpdateRequest)
    case transitionEpic(id: String, ifMatch: String, EpicTransition)

    var taskID: String? {
        switch self {
        case .updateTask(let id, _, _), .completeTask(let id, _, _), .reopenTask(let id, _, _), .addComment(let id, _): id
        case .quickCapture, .createTask, .updateComment, .deleteComment, .createProject, .updateProject,
             .createEpic, .updateEpic, .transitionEpic: nil
        }
    }

    var ifMatch: String? {
        switch self {
        case .completeTask(_, let etag, _), .reopenTask(_, let etag, _): etag
        case .updateTask(_, let etag, _), .updateComment(_, let etag, _), .deleteComment(_, let etag), .updateProject(_, let etag, _),
             .updateEpic(_, let etag, _), .transitionEpic(_, let etag, _): etag
        case .quickCapture, .createTask, .addComment, .createProject, .createEpic: nil
        }
    }

    func entry(createdAt: Date, mutationID: UUID) throws -> NewOutboxEntry {
        switch self {
        case .quickCapture(let capture):
            .init(clientMutationId: mutationID, kind: .quickCapture, payload: try WireJSON.encode(capture.context), rawText: capture.text, createdAt: createdAt)
        case .createTask(let body):
            try makeEntry(.createTask, body, createdAt, mutationID)
        case .updateTask(let id, let ifMatch, let body):
            try makeEntry(.updateTask, Target(id: id, ifMatch: ifMatch, body: DurableTaskUpdate(body)), createdAt, mutationID)
        case .completeTask(let id, let ifMatch, let body):
            try makeEntry(.completeTask, Target(id: id, ifMatch: ifMatch, body: body), createdAt, mutationID)
        case .reopenTask(let id, let ifMatch, let body):
            try makeEntry(.reopenTask, Target(id: id, ifMatch: ifMatch, body: body), createdAt, mutationID)
        case .addComment(let id, let body):
            try makeEntry(.addComment, Target(id: id, ifMatch: nil, body: body), createdAt, mutationID)
        case .updateComment(let id, let ifMatch, let body):
            try makeEntry(.updateComment, Target(id: id, ifMatch: ifMatch, body: body), createdAt, mutationID)
        case .deleteComment(let id, let ifMatch):
            try makeEntry(.deleteComment, Target(id: id, ifMatch: ifMatch, body: Components.Schemas.CommentDeleteRequest()), createdAt, mutationID)
        case .createProject(let body):
            try makeEntry(.createProject, body, createdAt, mutationID)
        case .updateProject(let id, let ifMatch, let body):
            try makeEntry(.updateProject, Target(id: id, ifMatch: ifMatch, body: DurableUpdate(body)), createdAt, mutationID)
        case .createEpic(let body):
            try makeEntry(.createEpic, body, createdAt, mutationID)
        case .updateEpic(let id, let ifMatch, let body):
            try makeEntry(.updateEpic, Target(id: id, ifMatch: ifMatch, body: DurableUpdate(body)), createdAt, mutationID)
        case .transitionEpic(let id, let ifMatch, let transition):
            try makeEntry(.transitionEpic, Target(id: id, ifMatch: ifMatch, body: transition), createdAt, mutationID)
        }
    }

    init(_ entry: OutboxRecord) throws {
        switch entry.kind {
        case .quickCapture:
            self = .quickCapture(try QuickCapture(entry: entry))
        case .createTask:
            self = .createTask(try WireJSON.decode(Components.Schemas.TasksCreateRequest.self, from: entry.payload))
        case .updateTask:
            let target = try Self.conditional(DurableTaskUpdate.self, in: entry)
            self = .updateTask(id: target.id, ifMatch: target.ifMatch, body: target.body.body)
        case .completeTask:
            let target = try WireJSON.decode(Target<Components.Schemas.TaskCompleteRequest>.self, from: entry.payload)
            self = .completeTask(id: target.id, ifMatch: target.ifMatch, body: target.body)
        case .reopenTask:
            let target = try WireJSON.decode(Target<Components.Schemas.TaskReopenRequest>.self, from: entry.payload)
            self = .reopenTask(id: target.id, ifMatch: target.ifMatch, body: target.body)
        case .addComment:
            let target = try WireJSON.decode(Target<Components.Schemas.CommentCreateRequest>.self, from: entry.payload)
            self = .addComment(id: target.id, body: target.body)
        case .updateComment:
            let target = try Self.conditional(Components.Schemas.CommentUpdateRequest.self, in: entry)
            self = .updateComment(id: target.id, ifMatch: target.ifMatch, body: target.body)
        case .deleteComment:
            let target = try Self.conditional(Components.Schemas.CommentDeleteRequest.self, in: entry)
            self = .deleteComment(id: target.id, ifMatch: target.ifMatch)
        case .createProject:
            self = .createProject(try WireJSON.decode(Components.Schemas.ProjectCreateRequest.self, from: entry.payload))
        case .updateProject:
            let target = try Self.conditional(DurableUpdate<Components.Schemas.ProjectUpdateRequest>.self, in: entry)
            self = .updateProject(id: target.id, ifMatch: target.ifMatch, body: target.body.body)
        case .createEpic:
            self = .createEpic(try WireJSON.decode(Components.Schemas.EpicCreateRequest.self, from: entry.payload))
        case .updateEpic:
            let target = try Self.conditional(DurableUpdate<Components.Schemas.EpicUpdateRequest>.self, in: entry)
            self = .updateEpic(id: target.id, ifMatch: target.ifMatch, body: target.body.body)
        case .transitionEpic:
            let target = try Self.conditional(EpicTransition.self, in: entry)
            self = .transitionEpic(id: target.id, ifMatch: target.ifMatch, target.body)
        }
    }

    private static func conditional<Body: Codable>(_ type: Body.Type, in entry: OutboxRecord) throws -> (id: String, ifMatch: String, body: Body) {
        let target = try WireJSON.decode(Target<Body>.self, from: entry.payload)
        guard let ifMatch = target.ifMatch else { throw SyncError.invalidCommand }
        return (target.id, ifMatch, target.body)
    }

    private struct Target<Body: Codable>: Codable {
        let id: String
        let ifMatch: String?
        let body: Body
    }

    private func makeEntry(_ kind: OutboxKind, _ body: some Encodable, _ createdAt: Date, _ mutationID: UUID) throws -> NewOutboxEntry {
        .init(clientMutationId: mutationID, kind: kind, payload: try WireJSON.encode(body), createdAt: createdAt)
    }
}

package struct EpicTransition: Codable, Equatable, Sendable {
    package enum Action: String, Codable, CaseIterable, Sendable { case start, complete, cancel, reopen }
    package enum OpenTasks: String, Codable, Sendable { case keep, detach }

    package let action: Action
    package let openTasks: OpenTasks?

    package init(_ action: Action, openTasks: OpenTasks? = nil) {
        self.action = action
        self.openTasks = openTasks
    }
}

enum WireJSON {
    static func encode(_ value: some Encodable) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(DateTranscoding().encode(date))
        }
        return try encoder.encode(value)
    }

    static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            try DateTranscoding().decode(decoder.singleValueContainer().decode(String.self))
        }
        return try decoder.decode(type, from: data)
    }
}
