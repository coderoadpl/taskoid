import SwiftUI
import TaskoidSync

#if os(macOS)
public struct WorkspaceSidebar: View {
    let model: MacTasksModel?

    public init(model: MacTasksModel?) { self.model = model }

    public var body: some View {
        List(selection: selection) {
            Section("Workspace") {
                ForEach(WorkspaceDestination.primary, id: \.self) { item in
                    Label(item.title, systemImage: item.icon)
                        .tag(item)
                        .accessibilityIdentifier("navigation-\(item.identifier)")
                }
            }
            if let model, model.canSearch {
                Section {
                    ForEach(model.activeProjects) { project in
                        WorkspaceProjectLabel(project: project)
                            .tag(WorkspaceDestination.project(project.id))
                            .accessibilityIdentifier("project-\(project.id)")
                            .contextMenu { WorkspaceProjectActions(model: model, projectID: project.id) }
                    }
                    ForEach(model.contents?.unsentProjects ?? []) {
                        WorkspaceUnsentRow(model: model, item: $0).accessibilityIdentifier("unsent-project")
                    }
                } header: {
                    HStack {
                        Text("Projects")
                        Spacer()
                        Button { model.sheet = .project(id: nil) } label: { Label("New project", systemImage: "plus") }
                            .labelStyle(.iconOnly)
                            .buttonStyle(.borderless)
                            .accessibilityIdentifier("sidebar-new-project")
                    }
                }
            }
            if let model, !model.pendings.isEmpty {
                Section {
                    Button {
                        model.dispatch(.unsynced)
                    } label: {
                        Label("Unsynced", systemImage: "arrow.trianglehead.clockwise.icloud")
                            .badge(model.pendings.count)
                    }
                    .buttonStyle(.plain)
                    .accessibilityValue("\(model.pendings.count)")
                    .accessibilityIdentifier("unsynced-badge")
                }
            }
        }
        .listStyle(.sidebar)
    }

    private var selection: Binding<WorkspaceDestination?> {
        .init(get: { model?.destination ?? .portfolio }, set: { if let value = $0 { model?.destination = value } })
    }
}

public struct WorkspaceSheets: ViewModifier {
    let model: MacTasksModel
    let workspace: MacWorkspaceModel?

    public init(model: MacTasksModel, workspace: MacWorkspaceModel? = nil) {
        self.model = model
        self.workspace = workspace
    }

    public func body(content: Content) -> some View {
        content.sheet(isPresented: Binding(get: { model.showsSheet || workspace?.linkedCapture != nil }, set: { shown in
            if !shown {
                model.sheet = nil
                workspace?.dismissLinkedCapture()
            }
        })) {
            Group {
                if let workspace, let capture = workspace.linkedCapture {
                    LinkedQuickAddView(workspace: workspace, capture: capture).id(capture.id)
                } else {
                    WorkspaceSheetContent(model: model)
                }
            }
            .overlay(alignment: .topTrailing) {
                if let workspace { DeepLinkNoticeView(router: workspace.deepLinkRouter) }
            }
        }
    }
}

#endif

public struct WorkspaceSheetContent: View {
    private let model: MacTasksModel
    private let retainContentDuringDismissal: Bool
    private let openProject: (String) -> Void
    @State private var lastSheet: MacTasksModel.Sheet?

    public init(model: MacTasksModel, retainContentDuringDismissal: Bool = false, openProject: ((String) -> Void)? = nil) {
        self.model = model
        self.openProject = openProject ?? { model.destination = .project($0) }
        self.retainContentDuringDismissal = retainContentDuringDismissal
        _lastSheet = State(initialValue: model.sheet)
    }

    public var body: some View {
        Group {
            if let sheet = model.sheet ?? (retainContentDuringDismissal ? lastSheet : nil) {
                content(sheet)
            }
        }
        .onChange(of: model.sheet?.id) {
            if retainContentDuringDismissal, let sheet = model.sheet { lastSheet = sheet }
        }
    }

    private func content(_ sheet: MacTasksModel.Sheet) -> some View {
        Group {
            switch sheet {
            case .palette: WorkspacePaletteView(model: model)
            case .search: WorkspaceSearchView(model: model, openProject: openProject)
            case .quickAdd(let item): WorkspaceCaptureSheet(model: model, review: item)
            case .task(let id, let review):
                if let task = model.serverTask(id) { TaskDetailView(model: model, task: task, review: review) }
            case .schedule(let id):
                if let task = model.serverTask(id) { TaskScheduleView(model: model, task: task) }
            case .workLog(let id): LinkedWorkLogView(model: model, id: id)
            case .unsynced: UnsyncedView(model: model)
            case let .project(id, parentID, review): ProjectFormView(model: model, projectID: id, parentID: parentID, review: review)
            case let .epic(id, review): EpicFormView(model: model, epicID: id, review: review)
            }
        }
        .id(sheet.id)
    }
}

private struct WorkspacePaletteView: View {
    let model: MacTasksModel
    @State private var query = ""
    @State private var selected = 0
    @State private var tasks: [WorkspaceTask] = []
    @FocusState private var searchFocused: Bool

    private var results: [WorkspacePaletteItem] {
        let projects = model.activeProjects.map {
            WorkspacePaletteItem(title: String(localized: "Open project: \($0.name)"), hint: "", action: .navigate(.project($0.id)))
        }
        let commands = WorkspacePaletteItem.commands + projects
        return WorkspacePaletteItem.matching(query, commands: commands.filter { available($0.action) }) +
            tasks.map { WorkspacePaletteItem($0) }
    }

    private func available(_ action: WorkspaceAction) -> Bool {
        switch action {
        case .edit: model.selectedTask != nil
        case .toggleComplete: model.selectedTask?.pending == false
        case .unsynced: !model.pendings.isEmpty
        case .quickAdd: model.contents?.accessRevoked != true
        default: true
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField("Search commands and tasks", text: $query)
                .textFieldStyle(.roundedBorder)
                .focused($searchFocused)
                .onSubmit { if results.indices.contains(selected) { run(results[selected]) } }
                .onChange(of: query) {
                    selected = 0
                    tasks = []
                }
                .onKeyPress(.downArrow) { step(by: 1) }
                .onKeyPress(.upArrow) { step(by: -1) }
                .accessibilityIdentifier("palette-search")
            if results.isEmpty {
                Text("No matching commands or tasks").foregroundStyle(.secondary).padding(.vertical, 16)
            } else {
                ScrollViewReader { reader in
                    ScrollView {
                        LazyVStack(spacing: 2) {
                            ForEach(Array(results.enumerated()), id: \.offset) { index, item in
                                Button { run(item) } label: {
                                    HStack {
                                        Text(item.title)
                                        Spacer()
                                        Text(item.hint).font(.caption.monospaced()).foregroundStyle(.secondary)
                                    }
                                    .padding(8)
                                    .background(index == selected ? Color.accentColor.opacity(0.13) : .clear,
                                                in: .rect(cornerRadius: 6))
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .id(index)
                            }
                        }
                    }
                    .frame(maxHeight: 350)
                    .onChange(of: selected) { reader.scrollTo(selected) }
                }
            }
        }
        .padding(16)
        .workspaceSheetSize(width: 440)
        .onAppear { searchFocused = true }
        .task(id: TaskSearch.Request(query: query, revision: model.contentsRevision)) {
            let found = await model.searchTasks(query)
            if !Task.isCancelled { tasks = found }
        }
        .workspaceExitCommand(model.dismissSheet)
    }

    private func run(_ item: WorkspacePaletteItem) {
        model.runPaletteAction(item.action)
    }

    private func step(by offset: Int) -> KeyPress.Result {
        guard !results.isEmpty else { return .ignored }
        selected = min(results.count - 1, max(0, selected + offset))
        return .handled
    }
}
