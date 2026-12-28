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
            if let message = model.connectionMessage, !model.accessUnconfirmed {
                Label(message, systemImage: "wifi.slash")
                    .font(.callout).foregroundStyle(.secondary)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
            }
            if model.conflict != nil {
                HStack {
                    Label("Something you edited changed on the server. Your edit is still in Unsynced.", systemImage: "exclamationmark.triangle")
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
            case .epics: epics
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
                Menu {
                    WorkspaceProjectActions(model: model, projectID: id)
                    Button("New epic") { model.sheet = .epic(id: nil) }.accessibilityIdentifier("project-new-epic")
                } label: {
                    Label("Project actions", systemImage: "ellipsis.circle")
                }
                .labelStyle(.iconOnly)
                .fixedSize()
                .accessibilityIdentifier("project-menu")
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
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("project-screen")
    }

    @ViewBuilder private var epics: some View {
        if model.contents?.hasSnapshot == true { WorkspaceEpicsView(model: model) }
        else { empty(String(localized: "Epics"), icon: model.destination.icon) }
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
        Button { model.reviewUnsent(task.id) } label: {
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

struct WorkspaceProjectActions: View {
    let model: MacTasksModel
    let projectID: String

    var body: some View {
        Button("Edit project") { model.sheet = .project(id: projectID) }.accessibilityIdentifier("project-edit")
        Button("New subproject") { model.sheet = .project(id: nil, parentID: projectID) }
            .disabled(!canHaveSubprojects)
            .accessibilityIdentifier("project-new-subproject")
    }

    private var canHaveSubprojects: Bool {
        WorkspaceProject.possibleParents(of: nil, in: model.contents?.catalog ?? []).contains { $0.id == projectID }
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
    private let openEpics: (() -> Void)?

    public init(model: MacTasksModel, openProject: @escaping (String) -> Void, openEpics: (() -> Void)? = nil) {
        self.model = model
        self.openProject = openProject
        self.openEpics = openEpics
    }

    public var body: some View {
        Group {
            if model.contents?.accessRevoked == true {
                ContentUnavailableView("Workspace access revoked", systemImage: "lock")
            } else if model.contents?.hasSnapshot == true {
                list
            } else if let message = model.connectionMessage {
                ContentUnavailableView("No local snapshot", systemImage: "externaldrive", description: Text(message))
            } else {
                ProgressView("Loading workspace…")
            }
        }
        .accessibilityIdentifier("projects-screen")
    }

    private var list: some View {
        List {
            if let openEpics {
                Section {
                    row(action: openEpics, label: { Label("Epics", systemImage: WorkspaceDestination.epics.icon) })
                        .accessibilityIdentifier("open-epics")
                }
            }
            Section {
                ForEach(model.activeProjects) { project in
                    row(action: { openProject(project.id) }, label: { WorkspaceProjectLabel(project: project) })
                        .accessibilityIdentifier("project-\(project.id)")
                        .contextMenu { WorkspaceProjectActions(model: model, projectID: project.id) }
                }
                ForEach(model.contents?.unsentProjects ?? []) {
                    WorkspaceUnsentRow(model: model, item: $0).accessibilityIdentifier("unsent-project")
                }
                if model.activeProjects.isEmpty, model.contents?.unsentProjects.isEmpty != false {
                    Text("No projects").foregroundStyle(.secondary)
                }
                Button { model.sheet = .project(id: nil) } label: { Label("New project", systemImage: "plus") }
                    .accessibilityIdentifier("new-project")
            }
        }
    }

    private func row(action: @escaping () -> Void, @ViewBuilder label: () -> some View) -> some View {
        let label = label()
        return Button(action: action) {
            HStack {
                label
                Spacer()
                Image(systemName: "chevron.right").foregroundStyle(.secondary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

extension WorkspaceTask {
    var categoryTitle: String { StateLabel.category(category) }
}

extension WorkspaceDue {
    var display: String { display() }

    func display(locale: Locale = .autoupdatingCurrent) -> String {
        switch self {
        case .date(let value): TimelineDay(iso: value)?.abbreviated(locale: locale) ?? value
        case .instant(let date, let timezone):
            date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: locale, timeZone: TimeZone(identifier: timezone) ?? .gmt)
                .timeZone(.specificName(.short)))
        }
    }
}
