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
    package var projectID: String
    package let ref: String
    package let etag: String
    package var title: String
    package var description: String
    package let isDescriptionHidden: Bool
    package var statusID: String?
    package var category: String
    package var priority: Int
    package var due: WorkspaceDue?
    package var deadline: WorkspaceDue?
    package var sectionID: String?
    package var parentID: String?
    package var epicID: String?
    package var labelIDs: [String]
    package var blocked: Bool
    package var blockedReason: String?
    package let isBlockedReasonHidden: Bool
    package var pending = false

    private static let hiddenText = "[sensitive]"

    package var isClosed: Bool { ["completed", "cancelled"].contains(category) }

    init(_ record: TaskRecord) throws {
        let fields = try WireJSON.decode(Fields.self, from: record.json)
        guard fields.version > 0 else { throw SyncError.invalidResponse }
        id = record.id
        projectID = record.projectId
        ref = fields.ref
        etag = "\"\(fields.version)\""
        title = record.title
        isDescriptionHidden = record.description == Self.hiddenText
        description = isDescriptionHidden ? "" : record.description
        statusID = record.statusId
        category = record.statusCategory
        priority = fields.priority
        due = WorkspaceDue(record)
        deadline = fields.deadline
        sectionID = record.sectionId
        parentID = record.parentId
        epicID = record.epicId
        labelIDs = fields.labelIds ?? []
        blocked = fields.blocked
        isBlockedReasonHidden = fields.blockedReason == Self.hiddenText
        blockedReason = isBlockedReasonHidden ? nil : fields.blockedReason
    }

    private struct Fields: Decodable {
        let ref: String
        let version: Int
        let priority: Int
        let blocked: Bool
        let blockedReason: String?
        let deadline: WorkspaceDue?
        let labelIds: [String]?
    }
}

package struct WorkspaceSection: Identifiable, Equatable, Sendable {
    package let id: String
    package let projectID: String
    package let name: String
    package let isArchived: Bool

    init(_ record: SectionRecord) throws {
        let fields = try JSONDecoder().decode(Fields.self, from: record.json)
        id = record.id
        projectID = record.projectId
        name = fields.name
        isArchived = fields.archivedAt != nil
    }

    private struct Fields: Decodable {
        let name: String
        let archivedAt: String?
    }
}

package struct WorkspaceLabel: Identifiable, Equatable, Sendable {
    package let id: String
    package let name: String

    init(_ record: LabelRecord) {
        id = record.id
        name = record.name
    }
}

package struct WorkspaceEpic: Identifiable, Equatable, Sendable {
    package let id: String
    package let name: String
    package let isOpen: Bool

    init(_ record: EpicRecord) throws {
        id = record.id
        name = try JSONDecoder().decode(Fields.self, from: record.json).name
        isOpen = !["completed", "cancelled"].contains(record.state)
    }

    private struct Fields: Decodable { let name: String }
}

package struct WorkspaceStatus: Identifiable, Equatable, Sendable {
    package let id: String
    package let projectID: String
    package let name: String
    package let category: String
    package let isArchived: Bool
    package let isDefault: Bool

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
    package enum Delivery: Sendable { case confirmed, pending, notSent }

    package let id: String
    package let taskID: String
    package let body: String
    package let createdAt: Date?
    package let delivery: Delivery

    init(_ record: CommentRecord) throws {
        id = record.id
        taskID = record.taskId
        body = try JSONDecoder().decode(Fields.self, from: record.json).body
        createdAt = try? DateTranscoding().decode(record.createdAt)
        delivery = .confirmed
    }

    init?(_ record: OutboxRecord) {
        guard record.kind == .addComment, case .addComment(let taskID, let comment) = try? SyncCommand(record) else { return nil }
        id = record.clientMutationId
        self.taskID = taskID
        body = comment.body
        createdAt = Date(storeMilliseconds: record.createdAt)
        delivery = switch record.state {
        case .queued, .attempted, .acknowledged: .pending
        case .needsReview, .blocked: .notSent
        }
    }

    private struct Fields: Decodable { let body: String }
}

package struct WorkspaceUnsentTask: Identifiable, Equatable, Sendable {
    package enum Delivery: Sendable { case pending, notSent }

    package let id: String
    package let title: String
    package let projectID: String?
    package let parentID: String?
    package let due: WorkspaceDue?
    package let delivery: Delivery

    init?(_ record: OutboxRecord, openProjectIDs: Set<String>, inboxProjectID: String?) {
        let requestedProjectID: String?
        switch try? SyncCommand(record) {
        case .createTask(let body):
            title = body.title
            requestedProjectID = body.projectId
            parentID = body.parentId
            due = body.due.flatMap { try? WireJSON.decode(WorkspaceDue.self, from: WireJSON.encode($0)) }
        case .quickCapture(let capture):
            title = capture.text
            requestedProjectID = capture.context.projectId
            parentID = nil
            due = nil
        default: return nil
        }
        id = record.clientMutationId
        projectID = requestedProjectID.flatMap { openProjectIDs.contains($0) ? $0 : nil } ?? inboxProjectID
        delivery = switch record.state {
        case .queued, .attempted, .acknowledged: .pending
        case .needsReview, .blocked: .notSent
        }
    }
}

package struct WorkspaceTaskEdit: Equatable, Sendable {
    package enum Change<Value: Equatable & Sendable>: Equatable, Sendable {
        case unchanged, change(Value?)

        package init(from old: Value?, to new: Value?) { self = old == new ? .unchanged : .change(new) }

        func apply(to value: inout Value?) {
            if case .change(let next) = self { value = next }
        }

        func remaining(from current: Value?) -> Self {
            guard case .change(let next) = self else { return .unchanged }
            return .init(from: current, to: next)
        }
    }

    package struct LabelChange: Equatable, Sendable {
        package let added: [String]
        package let removed: [String]

        package init(added: [String] = [], removed: [String] = []) {
            self.added = added
            self.removed = removed
        }

        package init(from old: [String], to new: [String]) {
            self.init(added: new.filter { !old.contains($0) }, removed: old.filter { !new.contains($0) })
        }

        package var isEmpty: Bool { added.isEmpty && removed.isEmpty }

        func applied(to labelIDs: [String]) -> [String] {
            (labelIDs + added.filter { !labelIDs.contains($0) }).filter { !removed.contains($0) }
        }
    }

    package static let descriptionByteLimit = 32_768
    package static let blockedReasonLimit = 280
    package static let labelLimit = 100

    package var title: String?
    package var description: String?
    package var projectID: String?
    package var parentID: Change<String>
    package var sectionID: Change<String>
    package var statusID: String?
    package var priority: Int?
    package var labels: LabelChange
    package var epicID: Change<String>
    package var due: Change<WorkspaceDue>
    package var deadline: Change<WorkspaceDue>
    package var blocked: Bool?
    package var blockedReason: Change<String>

    package init(title: String? = nil, description: String? = nil, projectID: String? = nil, parentID: Change<String> = .unchanged,
                 sectionID: Change<String> = .unchanged, statusID: String? = nil, priority: Int? = nil,
                 labels: LabelChange = .init(), epicID: Change<String> = .unchanged,
                 due: Change<WorkspaceDue> = .unchanged, deadline: Change<WorkspaceDue> = .unchanged,
                 blocked: Bool? = nil, blockedReason: Change<String> = .unchanged) {
        self.title = title
        self.description = description
        self.projectID = projectID
        self.parentID = parentID
        self.sectionID = sectionID
        self.statusID = statusID
        self.priority = priority
        self.labels = labels
        self.epicID = epicID
        self.due = due
        self.deadline = deadline
        self.blocked = blocked
        self.blockedReason = blockedReason
    }

    package static func isValidDescription(_ text: String) -> Bool {
        text.utf8.count <= descriptionByteLimit && !text.utf8.contains(0)
    }

    package static func isValidBlockedReason(_ text: String) -> Bool {
        text.unicodeScalars.count <= blockedReasonLimit && !text.utf8.contains(0)
    }

    package var isEmpty: Bool { self == Self() }

    init(_ body: Components.Schemas.TaskUpdateRequest) throws {
        let labels = body.labelIds?.value2
        try self.init(
            title: body.title, description: body.description, projectID: body.projectId, parentID: Self.change(body.parentId),
            sectionID: Self.change(body.sectionId), statusID: body.statusId, priority: body.priority,
            labels: .init(added: labels?.add ?? [], removed: labels?.remove ?? []), epicID: Self.change(body.epicId),
            due: Self.change(body.due), deadline: Self.change(body.deadline),
            blocked: body.blocked, blockedReason: Self.change(body.blockedReason)
        )
    }

    private static func change<Value: Decodable>(_ field: (some Encodable)?) throws -> Change<Value> {
        guard let field else { return .unchanged }
        return try .change(WireJSON.decode(Value?.self, from: WireJSON.encode(field)))
    }

    func command(for task: WorkspaceTask) throws -> SyncCommand? {
        var patch = TaskoidTaskPatch()
        if let title {
            let title = try validatedText(title, maximum: 500)
            if title != task.title { patch.title = title }
        }
        if let description {
            guard !task.isDescriptionHidden, Self.isValidDescription(description) else { throw SyncError.invalidCommand }
            if description != task.description { patch.description = description }
        }
        let moves = projectID != nil && projectID != task.projectID
        if moves { patch.projectId = projectID }
        let parentChange = moves && parentID == .unchanged ? .change(nil) : parentID
        patch.parentId = parentChange.remaining(from: task.parentID).patch { $0 }
        patch.sectionId = sectionID.remaining(from: moves ? nil : task.sectionID).patch { $0 }
        if statusID != task.statusID { patch.statusId = statusID }
        if priority != task.priority { patch.priority = priority }
        let labelIDs = labels.applied(to: task.labelIDs)
        let labels = LabelChange(from: task.labelIDs, to: labelIDs)
        if !labels.isEmpty {
            guard labelIDs.count <= Self.labelLimit else { throw SyncError.invalidCommand }
            patch.labelIds = .init(value2: .init(add: labels.added.isEmpty ? nil : labels.added,
                                                 remove: labels.removed.isEmpty ? nil : labels.removed))
        }
        if epicID != .unchanged {
            guard task.parentID == nil else { throw SyncError.invalidCommand }
            patch.epicId = epicID.remaining(from: task.epicID).patch { $0 }
        }
        patch.due = due.remaining(from: task.due).patch(\.spec)
        patch.deadline = deadline.remaining(from: task.deadline).patch(\.spec)
        if blocked != task.blocked { patch.blocked = blocked }
        if case .change(let reason) = blockedReason {
            guard !task.isBlockedReasonHidden, Self.isValidBlockedReason(reason ?? "") else { throw SyncError.invalidCommand }
            patch.blockedReason = blockedReason.remaining(from: task.blockedReason).patch { $0 }
        }
        let body = try patch.encode()
        return body == .init() ? nil : .updateTask(id: task.id, ifMatch: task.etag, body: body)
    }

    package func apply(to task: inout WorkspaceTask, statuses: [WorkspaceStatus]) {
        if let title { task.title = title }
        if let description, !task.isDescriptionHidden { task.description = description }
        if let projectID, projectID != task.projectID {
            task.move(to: projectID, statuses: statuses)
            task.parentID = nil
        }
        parentID.apply(to: &task.parentID)
        sectionID.apply(to: &task.sectionID)
        if let statusID {
            task.statusID = statusID
            task.category = statuses.first { $0.id == statusID }?.category ?? task.category
        }
        if let priority { task.priority = priority }
        task.labelIDs = labels.applied(to: task.labelIDs)
        epicID.apply(to: &task.epicID)
        due.apply(to: &task.due)
        deadline.apply(to: &task.deadline)
        if let blocked { task.blocked = blocked }
        if !task.isBlockedReasonHidden { blockedReason.apply(to: &task.blockedReason) }
    }
}

private extension WorkspaceTaskEdit.Change {
    func patch<Wire>(_ wire: (Value) -> Wire) -> Patch<Wire> {
        switch self {
        case .unchanged: .unchanged
        case .change(let value): value.map { .set(wire($0)) } ?? .clear
        }
    }
}

extension WorkspaceTask {
    mutating func move(to projectID: String, statuses: [WorkspaceStatus]) {
        self.projectID = projectID
        sectionID = nil
        statusID = WorkspaceStatus.landing(in: projectID, category: category, statuses: statuses)?.id
    }
}

extension WorkspaceStatus {
    package static func landing(in projectID: String, category: String, statuses: [WorkspaceStatus]) -> WorkspaceStatus? {
        let matching = statuses.filter { $0.projectID == projectID && !$0.isArchived && $0.category == category }
        return matching.first(where: \.isDefault) ?? matching.first
    }
}

func validatedText(_ raw: String, maximum: Int) throws -> String {
    let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard (1...maximum).contains(value.utf16.count) else { throw SyncError.invalidCommand }
    return value
}
