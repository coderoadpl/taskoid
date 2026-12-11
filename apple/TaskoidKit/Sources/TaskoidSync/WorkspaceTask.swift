import Foundation
import TaskoidAPI
import TaskoidStore

package enum WorkspaceDue: Codable, Equatable, Sendable {
    case date(String)
    case instant(Date, timezone: String)

    init?(_ record: TaskRecord) {
        if let date = record.dueDate { self = .date(date) }
        else if let at = record.dueAt, let instant = try? DateTranscoding().decode(at), let tz = record.dueTz {
            self = .instant(instant, timezone: tz)
        } else { return nil }
    }

    private enum Key: CodingKey { case kind, date, at, tz }

    package init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: Key.self)
        switch try values.decode(String.self, forKey: .kind) {
        case "date": self = .date(try values.decode(String.self, forKey: .date))
        case "instant": self = .instant(try values.decode(Date.self, forKey: .at), timezone: try values.decode(String.self, forKey: .tz))
        default: throw SyncError.invalidResponse
        }
    }

    package func encode(to encoder: any Encoder) throws {
        switch self {
        case .date(let date): try TaskoidDateSpec.date(date).encode(to: encoder)
        case .instant(let date, let timezone): try TaskoidDateSpec.instant(date, timezone: timezone).encode(to: encoder)
        }
    }

    fileprivate var spec: TaskoidDateSpec {
        switch self {
        case .date(let value): .date(value)
        case .instant(let date, let timezone): .instant(date, timezone: timezone)
        }
    }
}

package struct WorkspaceTask: Identifiable, Equatable, Sendable {
    package let id: String
    package let projectID: String
    package let ref: String
    package let etag: String
    package var title: String
    package var statusID: String?
    package var category: String
    package var priority: Int
    package var due: WorkspaceDue?
    package let blocked: Bool
    package var pending = false

    package var isClosed: Bool { ["completed", "cancelled"].contains(category) }

    init(_ record: TaskRecord) throws {
        let fields = try JSONDecoder().decode(Fields.self, from: record.json)
        guard fields.version > 0 else { throw SyncError.invalidResponse }
        id = record.id
        projectID = record.projectId
        ref = fields.ref
        etag = "\"\(fields.version)\""
        title = record.title
        statusID = record.statusId
        category = record.statusCategory
        priority = fields.priority
        due = WorkspaceDue(record)
        blocked = fields.blocked
    }

    private struct Fields: Decodable {
        let ref: String
        let version: Int
        let priority: Int
        let blocked: Bool
    }
}

package struct WorkspaceStatus: Identifiable, Equatable, Sendable {
    package let id: String
    package let projectID: String
    package let name: String
    package let category: String
    package let isArchived: Bool
    let isDefault: Bool

    init(_ record: StatusRecord) throws {
        let fields = try JSONDecoder().decode(Fields.self, from: record.json)
        id = record.id
        projectID = record.projectId
        name = fields.name
        category = record.statusCategory
        isArchived = fields.archivedAt != nil
        isDefault = fields.isDefault
    }

    private struct Fields: Decodable {
        let name: String
        let archivedAt: String?
        let isDefault: Bool
    }
}

package struct WorkspaceComment: Identifiable, Sendable {
    package let id: String
    package let taskID: String
    package let body: String
    package let createdAt: String

    init(_ record: CommentRecord) throws {
        id = record.id
        taskID = record.taskId
        body = try JSONDecoder().decode(Fields.self, from: record.json).body
        createdAt = record.createdAt
    }

    private struct Fields: Decodable { let body: String }
}

package struct WorkspaceTaskEdit: Sendable {
    package enum Due: Sendable { case unchanged, change(WorkspaceDue?) }
    package var title: String?
    package var statusID: String?
    package var priority: Int?
    package var due: Due

    package init(title: String? = nil, statusID: String? = nil, priority: Int? = nil, due: Due = .unchanged) {
        self.title = title
        self.statusID = statusID
        self.priority = priority
        self.due = due
    }

    var isEmpty: Bool {
        guard case .unchanged = due else { return false }
        return title == nil && statusID == nil && priority == nil
    }

    init(_ body: Components.Schemas.TaskUpdateRequest) throws {
        let due: Due
        if let field = body.due {
            due = try .change(WireJSON.decode(WorkspaceDue?.self, from: WireJSON.encode(field)))
        } else {
            due = .unchanged
        }
        self.init(title: body.title, statusID: body.statusId, priority: body.priority, due: due)
    }

    func command(for task: WorkspaceTask) throws -> SyncCommand {
        var patch = TaskoidTaskPatch()
        if let title { patch.title = try validatedText(title, maximum: 500) }
        patch.statusId = statusID
        patch.priority = priority
        if case .change(let value) = due { patch.due = value.map { .set($0.spec) } ?? .clear }
        return try .updateTask(id: task.id, ifMatch: task.etag, body: patch.encode())
    }

    package func apply(to task: inout WorkspaceTask, statuses: [WorkspaceStatus]) {
        if let title { task.title = title }
        if let statusID {
            task.statusID = statusID
            task.category = statuses.first { $0.id == statusID }?.category ?? task.category
        }
        if let priority { task.priority = priority }
        if case .change(let value) = due { task.due = value }
    }
}

func validatedText(_ raw: String, maximum: Int) throws -> String {
    let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard (1...maximum).contains(value.utf16.count) else { throw SyncError.invalidCommand }
    return value
}
