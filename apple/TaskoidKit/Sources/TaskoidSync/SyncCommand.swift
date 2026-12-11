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

    var taskID: String? {
        switch self {
        case .updateTask(let id, _, _), .completeTask(let id, _, _), .reopenTask(let id, _, _), .addComment(let id, _): id
        case .quickCapture, .createTask: nil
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
        }
    }

    init(_ entry: OutboxRecord) throws {
        switch entry.kind {
        case .quickCapture:
            self = .quickCapture(try QuickCapture(entry: entry))
        case .createTask:
            self = .createTask(try WireJSON.decode(Components.Schemas.TasksCreateRequest.self, from: entry.payload))
        case .updateTask:
            let target = try WireJSON.decode(Target<DurableTaskUpdate>.self, from: entry.payload)
            guard let ifMatch = target.ifMatch else { throw SyncError.invalidCommand }
            self = .updateTask(id: target.id, ifMatch: ifMatch, body: target.body.body)
        case .completeTask:
            let target = try WireJSON.decode(Target<Components.Schemas.TaskCompleteRequest>.self, from: entry.payload)
            self = .completeTask(id: target.id, ifMatch: target.ifMatch, body: target.body)
        case .reopenTask:
            let target = try WireJSON.decode(Target<Components.Schemas.TaskReopenRequest>.self, from: entry.payload)
            self = .reopenTask(id: target.id, ifMatch: target.ifMatch, body: target.body)
        case .addComment:
            let target = try WireJSON.decode(Target<Components.Schemas.CommentCreateRequest>.self, from: entry.payload)
            self = .addComment(id: target.id, body: target.body)
        }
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
