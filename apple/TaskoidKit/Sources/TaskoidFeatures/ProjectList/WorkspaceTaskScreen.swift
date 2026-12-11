#if os(macOS)
import SwiftUI
import TaskoidSync

public struct WorkspaceTaskScreen: View {
    @Bindable var model: MacTasksModel

    public init(model: MacTasksModel) { self.model = model }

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
        }
        .toolbar {
            ToolbarItemGroup {
                Button { model.dispatch(.quickAdd) } label: { Label("Quick add", systemImage: "plus") }
                    .disabled(model.contents?.accessRevoked == true)
                Button { Task { await model.synchronize() } } label: { Label("Sync workspace", systemImage: "arrow.clockwise") }
                    .disabled(model.syncing)
            }
        }
    }

    @ViewBuilder private var screen: some View {
        if model.contents?.accessRevoked == true {
            ContentUnavailableView("Workspace access revoked", systemImage: "lock", description: Text("Reconnect in Settings. Pending changes are still in Unsynced."))
        } else {
            switch model.destination {
            case .overview: OverviewView(model: model)
            case .projects: projectIndex
            case .project(let id): project(id)
            case .inbox, .today, .upcoming: taskList
            case .portfolio: EmptyView()
            }
        }
    }

    private var projectIndex: some View {
        Group {
            if model.activeProjects.isEmpty {
                empty("No projects", icon: "folder")
            } else {
                List(model.activeProjects, id: \.id) { project in
                    Button { model.destination = .project(project.id) } label: {
                        HStack {
                            Label(project.name, systemImage: "folder")
                            Spacer()
                            Image(systemName: "chevron.right").foregroundStyle(.secondary)
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .accessibilityIdentifier("projects-screen")
    }

    private func project(_ id: String) -> some View {
        VStack(spacing: 0) {
            HStack {
                Picker("Layout", selection: $model.board) {
                    Text("List").tag(false)
                    Text("Board").tag(true)
                }.pickerStyle(.segmented).fixedSize()
                Spacer()
                Picker("Filter", selection: $model.filter) {
                    ForEach(ProjectList.Filter.allCases) { Text($0.rawValue).tag($0) }
                }.fixedSize()
            }
            .padding(12)
            Divider()
            if model.board {
                BoardView(model: model, columns: BoardColumn.make(model.statuses(for: id), tasks: model.taskGroups.flatMap(\.tasks)))
            } else {
                taskList
            }
        }
        .accessibilityIdentifier("project-screen")
    }

    private var rawInboxItems: [WorkspacePending] {
        guard model.destination == .inbox else { return [] }
        return model.pendings.filter { $0.kind == .quickCapture && ($0.isRetryable || $0.canEditCapture) }
    }

    private var taskList: some View {
        Group {
            if model.taskGroups.isEmpty && rawInboxItems.isEmpty {
                empty("No tasks", icon: model.destination.icon)
            } else {
                ScrollViewReader { reader in
                    List(selection: $model.selectedTaskID) {
                        ForEach(model.taskGroups) { group in
                            Section(group.title) {
                                ForEach(group.tasks) { task in
                                    WorkspaceTaskRow(task: task, status: task.statusID.flatMap { model.statusByID[$0]?.name })
                                        .tag(task.id).id(task.id)
                                        .onTapGesture(count: 2) { model.inspect(task.id) }
                                        .contextMenu { TaskRowActions(model: model, task: task) }
                                }
                            }
                        }
                        if !rawInboxItems.isEmpty {
                            Section("Unparsed quick adds") {
                                ForEach(rawInboxItems) { item in
                                    Button { model.dispatch(.unsynced) } label: {
                                        Label(item.rawText ?? "Quick add", systemImage: "clock")
                                    }.buttonStyle(.plain)
                                }
                            }
                        }
                    }
                    .onChange(of: model.selectedTaskID) { _, selected in
                        if let selected { reader.scrollTo(selected) }
                    }
                }
            }
        }
        .accessibilityIdentifier("\(model.destination.title.lowercased())-tasks")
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
        Text(status ?? task.category.capitalized)
        Label("P\(task.priority)", systemImage: "flag")
        if let due = task.due { Label(due.display, systemImage: "calendar") }
        if task.blocked {
            Label("Blocked", systemImage: "lock.fill").foregroundStyle(.orange)
        }
    }
}

struct TaskRowActions: View {
    let model: MacTasksModel
    let task: WorkspaceTask

    var body: some View {
        Button("Edit task") { model.inspect(task.id) }
        Button(task.isClosed ? "Reopen" : "Complete") {
            model.selectedTaskID = task.id
            model.dispatch(.toggleComplete)
        }.disabled(task.pending)
        if model.destination == .project(task.projectID) {
            let statuses = model.statuses(for: task.projectID).filter { $0.id != task.statusID }
            if !statuses.isEmpty {
                Menu("Move to") {
                    ForEach(statuses) { status in Button(status.name) { model.move(task.id, to: status) } }
                }.disabled(task.pending)
            }
        }
    }
}

extension WorkspaceDue {
    var display: String {
        switch self {
        case .date(let value): value
        case .instant(let date, let timezone):
            date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, timeZone: TimeZone(identifier: timezone) ?? .gmt)) + " (\(timezone))"
        }
    }
}
#endif
