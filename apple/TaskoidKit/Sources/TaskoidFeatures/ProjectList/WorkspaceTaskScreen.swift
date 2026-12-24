import SwiftUI
import TaskoidSync

public struct WorkspaceTaskScreen: View {
    @Bindable var model: MacTasksModel

    private let directNavigation: Bool
    private let openEpic: (String) -> Void

    public init(model: MacTasksModel, directNavigation: Bool = false, openEpic: @escaping (String) -> Void) {
        self.model = model
        self.openEpic = openEpic
        self.directNavigation = directNavigation
    }

    public var body: some View {
        VStack(spacing: 0) {
            if let message = model.connectionMessage {
                Label(message, systemImage: "wifi.slash")
                    .font(.callout).foregroundStyle(.secondary)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
            }
            if model.conflict != nil {
                HStack {
                    Label("A task changed on the server. Your edit is still in Unsynced.", systemImage: "exclamationmark.triangle")
                    Spacer()
                    Button("Review changes") { model.dispatch(.unsynced) }
                }
                .padding(10)
                .background(.orange.opacity(0.12))
                .accessibilityIdentifier("server-conflict-banner")
            }
            if let error = model.actionError, !model.showsSheet {
                Text(error).font(.callout).foregroundStyle(.red).padding(10)
            }
            screen.frame(maxWidth: .infinity, maxHeight: .infinity)
                .refreshable { await model.synchronize(waitForCurrent: true) }
        }
        .workspaceTaskToolbar(model: model)
    }

    @ViewBuilder private var screen: some View {
        if model.contents?.accessRevoked == true {
            ContentUnavailableView("Workspace access revoked", systemImage: "lock", description: Text("Reconnect in Settings. Pending changes are still in Unsynced."))
        } else {
            switch model.destination {
            case .overview: OverviewView(model: model, openEpic: openEpic)
            case .projects: WorkspaceProjectIndex(model: model) { model.destination = .project($0) }
            case .project(let id): project(id)
            case .inbox, .today, .upcoming: taskList
            case .portfolio: EmptyView()
            }
        }
    }

    private func project(_ id: String) -> some View {
        VStack(spacing: 0) {
            HStack {
                Picker("Layout", selection: $model.board) {
                    Text("List").tag(false)
                    Text("Board").tag(true)
                }.pickerStyle(.segmented).frame(maxWidth: 240)
                Spacer()
                Picker("Filter", selection: $model.filter) {
                    ForEach(ProjectList.Filter.allCases) { Text($0.title).tag($0) }
                }.pickerStyle(.menu)
            }
            .padding(12)
            Divider()
            if model.board {
                BoardView(model: model, columns: BoardColumn.make(model.statuses(for: id), groups: model.taskGroups),
                          directNavigation: directNavigation)
            } else {
                taskList
            }
        }
        .accessibilityIdentifier("project-screen")
    }

    private var taskList: some View {
        Group {
            if model.taskGroups.isEmpty {
                empty(String(localized: "No tasks"), icon: model.destination.icon)
            } else {
                WorkspaceTaskListRows(model: model)
            }
        }
        .accessibilityIdentifier("\(model.destination.identifier)-tasks")
    }

    private func empty(_ label: String, icon: String) -> some View {
        Group {
            if model.contents?.hasSnapshot == true { ContentUnavailableView(label, systemImage: icon) }
            else if model.connectionMessage != nil {
                ContentUnavailableView("No local snapshot", systemImage: "externaldrive", description: Text("Connect once to download workspace data for offline use."))
            } else { ProgressView("Loading workspace…") }
        }
    }
}

struct WorkspaceTaskRow: View {
    let task: WorkspaceTask
    let status: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 7) {
                Image(systemName: task.isClosed ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(task.isClosed ? Color.accentColor : .secondary)
                    .accessibilityHidden(true)
                Text(task.title).lineLimit(2)
                Spacer(minLength: 0)
                if task.pending {
                    Image(systemName: "clock").foregroundStyle(.secondary).accessibilityLabel("Pending sync")
                }
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { badges }
                VStack(alignment: .leading, spacing: 4) { badges }
            }
            .font(.caption).foregroundStyle(.secondary)
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("task-\(task.id)")
    }

    @ViewBuilder private var badges: some View {
        Text(task.ref).monospaced()
        Text(status ?? task.categoryTitle)
        Label("P\(task.priority)", systemImage: "flag")
        if let due = task.due { Label(due.display, systemImage: "calendar") }
        if task.blocked {
            Label("Blocked", systemImage: "lock.fill").foregroundStyle(.orange)
        }
    }
}

struct UnsentTaskButton: View {
    let model: MacTasksModel
    let task: WorkspaceUnsentTask

    var body: some View {
        Button { model.review(task) } label: {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 7) {
                    Image(systemName: "circle.dashed").foregroundStyle(.secondary).accessibilityHidden(true)
                    Text(task.title).lineLimit(2)
                    Spacer(minLength: 0)
                }
                HStack(spacing: 8) {
                    switch task.delivery {
                    case .pending: Label("Pending sync", systemImage: "clock")
                    case .notSent: Label("Not sent, see Unsynced", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                    }
                    if let due = task.due { Label(due.display, systemImage: "calendar") }
                }
                .font(.caption).foregroundStyle(.secondary)
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("unsent-task")
    }
}

struct TaskRowActions: View {
    let model: MacTasksModel
    let task: WorkspaceTask

    var body: some View {
        Button("Edit task") { model.inspect(task.id) }
        Button(task.isClosed ? "Reopen" : "Complete") {
            model.toggle(task.id)
        }.disabled(task.pending || model.writing)
        Button("Schedule") { model.schedule(task.id) }.disabled(task.pending || model.writing)
        if model.destination == .project(task.projectID) {
            TaskStatusMoveMenu(model: model, task: task)
        }
    }
}

struct TaskStatusMoveMenu: View {
    let model: MacTasksModel
    let task: WorkspaceTask

    var body: some View {
        let statuses = model.statuses(for: task.projectID).filter { $0.id != task.statusID }
        if !statuses.isEmpty {
            Menu("Move to") {
                ForEach(statuses) { status in Button(status.name) { model.move(task.id, to: status) } }
            }
            .disabled(task.pending || model.writing)
            .accessibilityIdentifier("move-\(task.id)")
        }
    }
}

public struct WorkspaceProjectIndex: View {
    private let model: MacTasksModel
    private let openProject: (String) -> Void

    public init(model: MacTasksModel, openProject: @escaping (String) -> Void) {
        self.model = model
        self.openProject = openProject
    }

    public var body: some View {
        Group {
            if model.contents?.accessRevoked == true {
                ContentUnavailableView("Workspace access revoked", systemImage: "lock")
            } else if model.contents?.hasSnapshot == true {
                if model.activeProjects.isEmpty {
                    ContentUnavailableView("No projects", systemImage: "folder")
                } else {
                    List(model.activeProjects, id: \.id) { project in
                        Button { openProject(project.id) } label: {
                            HStack {
                                Label(project.name, systemImage: "folder")
                                Spacer()
                                Image(systemName: "chevron.right").foregroundStyle(.secondary)
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("project-\(project.id)")
                    }
                }
            } else if let message = model.connectionMessage {
                ContentUnavailableView("No local snapshot", systemImage: "externaldrive", description: Text(message))
            } else {
                ProgressView("Loading workspace…")
            }
        }
        .accessibilityIdentifier("projects-screen")
    }
}

extension WorkspaceTask {
    var categoryTitle: String { StateLabel.category(category) }
}

extension WorkspaceDue {
    var display: String {
        switch self {
        case .date(let value): TimelineDay(iso: value)?.abbreviated() ?? value
        case .instant(let date, let timezone):
            date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, timeZone: TimeZone(identifier: timezone) ?? .gmt)) + " (\(timezone))"
        }
    }
}
