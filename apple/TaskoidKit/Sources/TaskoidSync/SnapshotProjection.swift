import Foundation
import TaskoidAPI
import TaskoidStore

struct SnapshotProjection: Sendable {
    let records: Projection
    let widgets: [WidgetKind: [WidgetRow]]
    let projectWidgets: [String: [WidgetRow]]
    let projectCatalog: [WidgetProjectSummary]
    let readModels: [ReadModelRecord]
    let cursor: String
    let fetchedAt: String

    init(snapshot: SyncSnapshot, overview: SyncOverview, portfolio: SyncPortfolio?, query: PortfolioQuery?, scope: VerifiedScope, now: Date) throws {
        guard let seq = Int64(snapshot.seq), seq >= 0, String(seq) == snapshot.seq else { throw SyncError.invalidResponse }
        guard let workspace = snapshot.snapshot.workspace else { throw SyncError.problem(.insufficientScope) }
        guard workspace.id == scope.identity.workspaceId, workspace.slug == scope.workspaceSlug else { throw SyncError.scopeMismatch }
        cursor = snapshot.seq
        fetchedAt = try DateTranscoding().encode(now)
        let source = snapshot.snapshot
        records = try Projection(
            projects: source.projects.map {
                try ProjectRecord(id: $0.id, parentId: $0.parentId, name: $0.name, isInbox: $0.isInbox,
                                  archivedAt: $0.archivedAt.map(DateTranscoding().encode), updatedAt: DateTranscoding().encode($0.updatedAt),
                                  json: WireJSON.encode($0))
            },
            statuses: source.statuses.map {
                try StatusRecord(id: $0.id, projectId: $0.projectId, rank: $0.rank, statusCategory: $0.category,
                                 json: WireJSON.encode($0))
            },
            sections: source.sections.map {
                try SectionRecord(id: $0.id, projectId: $0.projectId, rank: $0.rank,
                                  updatedAt: nil, json: WireJSON.encode($0))
            },
            labels: source.labels.map {
                try LabelRecord(id: $0.id, name: $0.name, updatedAt: DateTranscoding().encode($0.updatedAt), json: WireJSON.encode($0))
            },
            tasks: source.tasks.map(Self.taskRecord),
            epics: source.epics.map {
                try EpicRecord(id: $0.id, rank: $0.rank, state: $0.state.rawValue, startOn: $0.startOn, targetOn: $0.targetOn,
                               updatedAt: DateTranscoding().encode($0.updatedAt), json: WireJSON.encode($0))
            },
            comments: source.comments.map {
                try CommentRecord(id: $0.id, taskId: $0.taskId, createdAt: DateTranscoding().encode($0.createdAt), json: WireJSON.encode($0))
            },
            taskRelations: source.taskRelations.map {
                try TaskRelationRecord(id: $0.id, taskId: $0.fromTaskId, relatedTaskId: $0.toTaskId, kind: $0.kind.rawValue,
                                       json: WireJSON.encode($0))
            },
            taskLabels: source.tasks.flatMap { task in
                Set(task.labelIds).sorted().map { TaskLabelRecord(taskId: task.id, labelId: $0) }
            }
        )
        var models = [try ReadModelRecord(kind: "overview", key: "", json: WireJSON.encode(overview), fetchedAt: now)]
        if let portfolio, let query {
            models.append(try ReadModelRecord(kind: "portfolio", key: query.cacheKey, json: WireJSON.encode(portfolio), fetchedAt: now))
        }
        readModels = models
        let visibility = WidgetVisibility(projects: records.projects)
        let widgetProjects = visibility.projectIDs
        let widgetTasks = visibility.tasks(from: records.tasks)
        let widgetTaskIDs = Set(widgetTasks.map(\.id))
        let excludedEpics = Set(records.tasks.filter { !widgetProjects.contains($0.projectId) }.compactMap(\.epicId))
        let widgetEpics = Set(widgetTasks.compactMap(\.epicId)).subtracting(excludedEpics)
        let taskWidgets = WidgetRows.tasks(widgetTasks, timezone: scope.timezone)
        projectWidgets = WidgetRows.projectTasks(widgetTasks)
        projectCatalog = records.projects.filter { widgetProjects.contains($0.id) }.map(WidgetProjectSummary.init)
        widgets = taskWidgets.merging([
            .project: records.projects.filter { widgetProjects.contains($0.id) }.map { WidgetRows.row("project", $0.id, $0.name) },
            .epics: source.epics.filter { $0.state == .active && widgetEpics.contains($0.id) }.map { WidgetRows.row("epic", $0.id, $0.name) },
            .needsDecision: overview.needsDecision.filter { widgetTaskIDs.contains($0.id) }.map { WidgetRows.row("task", $0.id, $0.title, subtitle: $0.ref) },
            .agents: overview.activeWorkLogs.filter { log in
                log.projectId.map(widgetProjects.contains) == true && log.taskIds.allSatisfy(widgetTaskIDs.contains)
            }.map { WidgetRows.row("worklog", $0.id, $0.agentKind, subtitle: $0.host) },
        ]) { current, _ in current }
    }

    private static func taskRecord(_ task: SyncSnapshot.SnapshotPayload.TasksPayloadPayload) throws -> TaskRecord {
        let dueDate: String?
        let dueAt: String?
        let dueTz: String?
        switch task.due {
        case .case1(let due): (dueDate, dueAt, dueTz) = (due.date, nil, nil)
        case .case2(let due): (dueDate, dueAt, dueTz) = (nil, try DateTranscoding().encode(due.at), due.tz)
        case nil: (dueDate, dueAt, dueTz) = (nil, nil, nil)
        }
        return try TaskRecord(id: task.id, projectId: task.projectId, statusId: task.statusId, sectionId: task.sectionId,
                              parentId: task.parentId, epicId: task.epicId, rank: task.rank, statusCategory: task.statusCategory,
                              title: task.title, description: task.description, dueDate: dueDate, dueAt: dueAt, dueTz: dueTz,
                              updatedAt: DateTranscoding().encode(task.updatedAt), json: WireJSON.encode(task))
    }
}

extension PortfolioQuery {
    package var cacheKey: String { "\(from):\(to)\(includeClosed == ._true ? ":closed" : "")" }
}

struct WidgetVisibility {
    private struct ProjectSensitivity: Decodable {
        let sensitivity: SyncSnapshot.SnapshotPayload.ProjectsPayloadPayload.SensitivityPayload
    }

    let projectIDs: Set<String>

    init(projects: [ProjectRecord]) {
        projectIDs = Set(projects.lazy.filter { project in
            project.archivedAt == nil && (try? WireJSON.decode(ProjectSensitivity.self, from: project.json).sensitivity) == .normal
        }.map(\.id))
    }

    func tasks(from records: [TaskRecord]) -> [TaskRecord] {
        records.filter { projectIDs.contains($0.projectId) }
    }
}

enum WidgetRows {
    static func tasks(_ tasks: [TaskRecord], timezone: String) -> [WidgetKind: [WidgetRow]] {
        let day = WidgetDay(timezone: timezone)
        let active = tasks.filter { ["backlog", "unstarted", "started"].contains($0.statusCategory) }
        let transcoder = DateTranscoding()
        let ordered = active.map { task in
            let instant = task.dueAt.flatMap { try? transcoder.decode($0) }
            return (task: task, due: task.dueDate ?? instant.map { day.key(for: $0) })
        }.sorted {
            ($0.due ?? "~", $0.task.dueAt ?? "", $0.task.rank, $0.task.id) <
            ($1.due ?? "~", $1.task.dueAt ?? "", $1.task.rank, $1.task.id)
        }
        return [
            .today: ordered.lazy.filter { $0.due != nil }.prefix(WidgetKind.today.rowLimit)
                .map { row("task", $0.task.id, $0.task.title, subtitle: $0.due) },
            .nextTask: ordered.prefix(1).map { row("task", $0.task.id, $0.task.title, subtitle: $0.due) },
        ]
    }

    static func projectTasks(_ tasks: [TaskRecord]) -> [String: [WidgetRow]] {
        Dictionary(grouping: tasks.filter { ["backlog", "unstarted", "started"].contains($0.statusCategory) }, by: \.projectId)
            .mapValues { tasks in
                tasks.sorted { ($0.rank, $0.id) < ($1.rank, $1.id) }.prefix(WidgetKind.project.rowLimit)
                    .map { row("task", $0.id, $0.title) }
            }
    }

    static func row(_ type: String, _ id: String, _ title: String, subtitle: String? = nil) -> WidgetRow {
        var link = URLComponents()
        link.scheme = "taskoid"
        link.host = type
        link.path = "/\(id)"
        return .init(entityId: id, title: title, subtitle: subtitle, deepLink: link.string)
    }
}
