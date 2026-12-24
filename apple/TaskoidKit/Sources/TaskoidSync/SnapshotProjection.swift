import Foundation
import TaskoidAPI
import TaskoidStore

struct SnapshotProjection: Sendable {
    let records: Projection
    let presentation: ProjectionWidgets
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
            epics: source.epics.map(Self.epicRecord),
            comments: source.comments.map(Self.commentRecord),
            taskRelations: source.taskRelations.map {
                try TaskRelationRecord(id: $0.id, taskId: $0.fromTaskId, relatedTaskId: $0.toTaskId, kind: $0.kind.rawValue,
                                       json: WireJSON.encode($0))
            },
            taskLabels: source.tasks.flatMap(Self.labelRecords)
        )
        readModels = try Self.readModels(overview: overview, portfolio: portfolio, query: query, now: now)
        presentation = try ProjectionWidgets(projects: records.projects, tasks: records.tasks, epics: records.epics,
                                             overview: overview, timezone: scope.timezone)
    }

    static func readModels(overview: SyncOverview, portfolio: SyncPortfolio?, query: PortfolioQuery?, now: Date) throws -> [ReadModelRecord] {
        var models = [try ReadModelRecord(kind: "overview", key: "", json: WireJSON.encode(overview), fetchedAt: now)]
        if let portfolio, let query {
            models.append(try ReadModelRecord(kind: "portfolio", key: query.cacheKey, json: WireJSON.encode(portfolio), fetchedAt: now))
        }
        return models
    }

    static func taskRecord(_ task: SyncTaskWire) throws -> TaskRecord {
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

    static func labelRecords(_ task: SyncTaskWire) -> [TaskLabelRecord] {
        Set(task.labelIds).sorted().map { TaskLabelRecord(taskId: task.id, labelId: $0) }
    }

    static func epicRecord(_ epic: SyncEpicWire) throws -> EpicRecord {
        try EpicRecord(id: epic.id, rank: epic.rank, state: epic.state.rawValue, startOn: epic.startOn, targetOn: epic.targetOn,
                       updatedAt: DateTranscoding().encode(epic.updatedAt), json: WireJSON.encode(epic))
    }

    static func commentRecord(_ comment: SyncCommentWire) throws -> CommentRecord {
        try CommentRecord(id: comment.id, taskId: comment.taskId, createdAt: DateTranscoding().encode(comment.createdAt),
                          json: WireJSON.encode(comment))
    }
}

struct ProjectionWidgets: Sendable {
    private struct EpicName: Decodable { let name: String }

    let widgets: [WidgetKind: [WidgetRow]]
    let projectWidgets: [String: [WidgetRow]]
    let projectCatalog: [WidgetProjectSummary]

    init(projects: [ProjectRecord], tasks: [TaskRecord], epics: [EpicRecord], overview: SyncOverview, timezone: String) throws {
        let visibility = WidgetVisibility(projects: projects)
        let widgetProjects = visibility.projectIDs
        let widgetTasks = visibility.tasks(from: tasks)
        let tasksByID = Dictionary(widgetTasks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        guard tasksByID.count == widgetTasks.count else { throw SyncError.invalidResponse }
        let excludedEpics = Set(tasks.filter { !widgetProjects.contains($0.projectId) }.compactMap(\.epicId))
        let widgetEpics = Set(widgetTasks.compactMap(\.epicId)).subtracting(excludedEpics)
        projectWidgets = WidgetRows.projectTasks(widgetTasks)
        projectCatalog = projects.filter { widgetProjects.contains($0.id) }.map(WidgetProjectSummary.init)
        widgets = try WidgetRows.tasks(widgetTasks, timezone: timezone).merging([
            .project: projects.filter { widgetProjects.contains($0.id) }.map { WidgetRows.row("project", $0.id, $0.name) },
            .epics: epics.filter { $0.state == "active" && widgetEpics.contains($0.id) }.map {
                WidgetRows.row("epic", $0.id, try WireJSON.decode(EpicName.self, from: $0.json).name)
            },
            .needsDecision: WidgetRows.needsDecision(overview, tasksByID: tasksByID),
            .agents: overview.activeWorkLogs.compactMap { log in
                guard let projectID = log.projectId, widgetProjects.contains(projectID),
                      log.taskIds.allSatisfy({ tasksByID[$0]?.projectId == projectID }) else { return nil }
                return WidgetRows.row("worklog", log.id, String(localized: "Agent working"))
            },
        ]) { current, _ in current }
    }
}

extension StoreTransaction {
    func writeWidgets(_ presentation: ProjectionWidgets, projects: [ProjectRecord], tasks: [TaskRecord], timezone: String) throws -> Bool {
        let completed = try pendingCompletionIDs()
        let visible = WidgetVisibility(projects: projects).tasks(from: tasks).filter { !completed.contains($0.id) }
        let widgets = completed.isEmpty ? presentation.widgets : presentation.widgets.merging(
            WidgetRows.tasks(visible, timezone: timezone), uniquingKeysWith: { _, current in current }
        )
        let projectWidgets = completed.isEmpty ? presentation.projectWidgets : WidgetRows.projectTasks(visible)
        var changed = try rewriteProjectWidgets(projectWidgets)
        if try rewriteProjectCatalog(presentation.projectCatalog) { changed = true }
        for kind in WidgetKind.allCases {
            let rows = widgets[kind] ?? []
            let shown = kind == .needsDecision ? rows.filter { !completed.contains($0.entityId) } : rows
            if try rewriteWidgets(kind, rows: shown) { changed = true }
        }
        return changed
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
        projectIDs = Set(projects.lazy.filter { $0.archivedAt == nil && Self.isNormal($0) }.map(\.id))
    }

    static func isNormal(_ project: ProjectRecord) -> Bool {
        (try? WireJSON.decode(ProjectSensitivity.self, from: project.json).sensitivity) == .normal
    }

    func tasks(from records: [TaskRecord]) -> [TaskRecord] {
        records.filter { projectIDs.contains($0.projectId) }
    }
}

extension StoreTransaction {
    func rebuildTaskWidgets() throws -> Bool {
        guard try meta(.accessRevoked) == nil, try meta(.cursorSeq) != nil else { return false }
        let visibility = WidgetVisibility(projects: try projects())
        let completed = try pendingCompletionIDs()
        let visibleTasks = visibility.tasks(from: try tasks()).filter { !completed.contains($0.id) }
        var widgets = WidgetRows.tasks(visibleTasks, timezone: try meta(.workspaceTimezone) ?? "UTC")
        let overview = try readModel(kind: "overview", key: "").flatMap { try? WireJSON.decode(SyncOverview.self, from: $0.json) }
        let tasksByID = Dictionary(uniqueKeysWithValues: visibleTasks.map { ($0.id, $0) })
        widgets[.needsDecision] = overview.map { WidgetRows.needsDecision($0, tasksByID: tasksByID) } ?? []
        var changed = try rewriteProjectWidgets(WidgetRows.projectTasks(visibleTasks))
        for (kind, rows) in widgets {
            if try rewriteWidgets(kind, rows: rows) { changed = true }
        }
        return changed
    }
}

enum WidgetRows {
    private struct TaskReference: Decodable { let ref: String }

    static func needsDecision(_ overview: SyncOverview, tasksByID: [String: TaskRecord]) -> [WidgetRow] {
        overview.needsDecision.compactMap { decision in
            guard let task = tasksByID[decision.id], task.projectId == decision.projectId,
                  let reference = try? WireJSON.decode(TaskReference.self, from: task.json) else { return nil }
            return row("task", task.id, task.title, subtitle: reference.ref)
        }
    }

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
