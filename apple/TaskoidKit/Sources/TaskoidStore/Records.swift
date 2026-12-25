import Foundation
import GRDB

package enum MetaKey: String, CaseIterable, Sendable {
    case schemaVersion
    case cursorSeq
    case snapshotAt
    case installId
    case receiptBinding
    case origin
    case principalId
    case actorId
    case workspaceId
    case workspaceSlug
    case workspaceTimezone
    case accessEpoch
    case sessionEpoch
    case projectionRevision
    case widgetProjectsRevision
    case awaitingSnapshotAfterCursorExpiry
    case snapshotRequired
    case accessRevoked
    case migratedLegacyInstallId
}

package struct ProjectRecord: Codable, Hashable, Sendable, FetchableRecord, PersistableRecord {
    package static let databaseTableName = "project"
    package var id: String
    package var parentId: String?
    package var name: String
    package var isInbox: Bool
    package var archivedAt: String?
    package var updatedAt: String?
    package var json: Data

    package init(id: String, parentId: String?, name: String, isInbox: Bool, archivedAt: String?, updatedAt: String?, json: Data) {
        self.id = id
        self.parentId = parentId
        self.name = name
        self.isInbox = isInbox
        self.archivedAt = archivedAt
        self.updatedAt = updatedAt
        self.json = json
    }
}

package struct StatusRecord: Codable, Hashable, Sendable, FetchableRecord, PersistableRecord {
    package static let databaseTableName = "status"
    package var id: String
    package var projectId: String
    package var rank: String
    package var statusCategory: String
    package var json: Data

    package init(id: String, projectId: String, rank: String, statusCategory: String, json: Data) {
        self.id = id
        self.projectId = projectId
        self.rank = rank
        self.statusCategory = statusCategory
        self.json = json
    }
}

package struct SectionRecord: Codable, Hashable, Sendable, FetchableRecord, PersistableRecord {
    package static let databaseTableName = "section"
    package var id: String
    package var projectId: String
    package var rank: String
    package var updatedAt: String?
    package var json: Data

    package init(id: String, projectId: String, rank: String, updatedAt: String?, json: Data) {
        self.id = id
        self.projectId = projectId
        self.rank = rank
        self.updatedAt = updatedAt
        self.json = json
    }
}

package struct LabelRecord: Codable, Hashable, Sendable, FetchableRecord, PersistableRecord {
    package static let databaseTableName = "label"
    package var id: String
    package var name: String
    package var updatedAt: String?
    package var json: Data

    package init(id: String, name: String, updatedAt: String?, json: Data) {
        self.id = id
        self.name = name
        self.updatedAt = updatedAt
        self.json = json
    }
}

package struct TaskRecord: Codable, Hashable, Sendable, FetchableRecord, PersistableRecord {
    package static let databaseTableName = "task"
    package var id: String
    package var projectId: String
    package var statusId: String?
    package var sectionId: String?
    package var parentId: String?
    package var epicId: String?
    package var rank: String
    package var statusCategory: String
    package var title: String
    package var description: String
    package var dueDate: String?
    package var dueAt: String?
    package var dueTz: String?
    package var updatedAt: String?
    package var json: Data

    package init(
        id: String,
        projectId: String,
        statusId: String? = nil,
        sectionId: String? = nil,
        parentId: String? = nil,
        epicId: String? = nil,
        rank: String,
        statusCategory: String,
        title: String,
        description: String = "",
        dueDate: String? = nil,
        dueAt: String? = nil,
        dueTz: String? = nil,
        updatedAt: String? = nil,
        json: Data
    ) {
        self.id = id
        self.projectId = projectId
        self.statusId = statusId
        self.sectionId = sectionId
        self.parentId = parentId
        self.epicId = epicId
        self.rank = rank
        self.statusCategory = statusCategory
        self.title = title
        self.description = description
        self.dueDate = dueDate
        self.dueAt = dueAt
        self.dueTz = dueTz
        self.updatedAt = updatedAt
        self.json = json
    }
}

package struct EpicRecord: Codable, Hashable, Sendable, FetchableRecord, PersistableRecord {
    package static let databaseTableName = "epic"
    package var id: String
    package var rank: String
    package var state: String
    package var startOn: String?
    package var targetOn: String?
    package var updatedAt: String?
    package var json: Data

    package init(id: String, rank: String, state: String, startOn: String?, targetOn: String?, updatedAt: String?, json: Data) {
        self.id = id
        self.rank = rank
        self.state = state
        self.startOn = startOn
        self.targetOn = targetOn
        self.updatedAt = updatedAt
        self.json = json
    }
}

package struct CommentRecord: Codable, Hashable, Sendable, FetchableRecord, PersistableRecord {
    package static let databaseTableName = "comment"
    package var id: String
    package var taskId: String
    package var createdAt: String
    package var json: Data

    package init(id: String, taskId: String, createdAt: String, json: Data) {
        self.id = id
        self.taskId = taskId
        self.createdAt = createdAt
        self.json = json
    }
}

package struct TaskRelationRecord: Codable, Hashable, Sendable, FetchableRecord, PersistableRecord {
    package static let databaseTableName = "task_relation"
    package var id: String
    package var taskId: String
    package var relatedTaskId: String
    package var kind: String
    package var json: Data

    package init(id: String, taskId: String, relatedTaskId: String, kind: String, json: Data) {
        self.id = id
        self.taskId = taskId
        self.relatedTaskId = relatedTaskId
        self.kind = kind
        self.json = json
    }
}

package struct TaskLabelRecord: Codable, Hashable, Sendable, FetchableRecord, PersistableRecord {
    package static let databaseTableName = "task_label"
    package var taskId: String
    package var labelId: String

    package init(taskId: String, labelId: String) {
        self.taskId = taskId
        self.labelId = labelId
    }
}

package struct ReadModelRecord: Codable, Hashable, Sendable, FetchableRecord, PersistableRecord {
    package static let databaseTableName = "read_model"
    package var kind: String
    package var key: String
    package var json: Data
    package var fetchedAt: Int64

    package init(kind: String, key: String, json: Data, fetchedAt: Date) {
        self.kind = kind
        self.key = key
        self.json = json
        self.fetchedAt = fetchedAt.storeMilliseconds
    }
}

package struct ReminderScheduleRecord: Codable, Hashable, Sendable, FetchableRecord, PersistableRecord {
    package static let databaseTableName = "reminder_schedule"
    package var notificationId: String
    package var taskId: String
    package var fireAt: Int64
    package var contentHash: String

    package init(notificationId: String, taskId: String, fireAt: Date, contentHash: String) {
        self.notificationId = notificationId
        self.taskId = taskId
        self.fireAt = fireAt.storeMilliseconds
        self.contentHash = contentHash
    }
}

package struct Projection: Hashable, Sendable {
    package var projects: [ProjectRecord]
    package var statuses: [StatusRecord]
    package var sections: [SectionRecord]
    package var labels: [LabelRecord]
    package var tasks: [TaskRecord]
    package var epics: [EpicRecord]
    package var comments: [CommentRecord]
    package var taskRelations: [TaskRelationRecord]
    package var taskLabels: [TaskLabelRecord]

    package init(
        projects: [ProjectRecord] = [],
        statuses: [StatusRecord] = [],
        sections: [SectionRecord] = [],
        labels: [LabelRecord] = [],
        tasks: [TaskRecord] = [],
        epics: [EpicRecord] = [],
        comments: [CommentRecord] = [],
        taskRelations: [TaskRelationRecord] = [],
        taskLabels: [TaskLabelRecord] = []
    ) {
        self.projects = projects
        self.statuses = statuses
        self.sections = sections
        self.labels = labels
        self.tasks = tasks
        self.epics = epics
        self.comments = comments
        self.taskRelations = taskRelations
        self.taskLabels = taskLabels
    }
}

extension Date {
    package var storeMilliseconds: Int64 {
        Int64((timeIntervalSince1970 * 1000).rounded())
    }

    package init(storeMilliseconds: Int64) {
        self.init(timeIntervalSince1970: Double(storeMilliseconds) / 1000)
    }
}
