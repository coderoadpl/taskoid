import SwiftUI
import TaskoidSync

struct WorkspaceSearchView: View {
    let model: MacTasksModel
    let openProject: (String) -> Void
    @State private var query = ""
    @State private var results = Results()
    @FocusState private var searching: Bool

    private struct Results {
        var query = ""
        var tasks: [WorkspaceTask] = []
    }

    private var projects: [(id: String, name: String)] {
        guard let search = TaskSearch(results.query) else { return [] }
        return model.activeProjects.filter { search.matches($0.name) }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                TextField("Search tasks and projects", text: $query)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                    .focused($searching)
                    .accessibilityIdentifier("search-field")
                Button("Done", action: model.dismissSheet).keyboardShortcut(.cancelAction)
            }
            .padding(16)
            Divider()
            matches.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .workspaceSheetSize(width: 480, height: 460)
        .onAppear { searching = true }
        .task(id: TaskSearch.Request(query: query, revision: model.contentsRevision)) {
            let tasks = await model.searchTasks(query)
            if !Task.isCancelled { results = .init(query: query, tasks: tasks) }
        }
    }

    @ViewBuilder private var matches: some View {
        if TaskSearch(results.query) == nil {
            ContentUnavailableView("Find a task or project", systemImage: "magnifyingglass",
                                   description: Text("Search titles, descriptions, and references such as INB-12. Works offline."))
        } else if projects.isEmpty && results.tasks.isEmpty {
            ContentUnavailableView.search(text: results.query)
        } else {
            List {
                if !projects.isEmpty {
                    Section("Projects") {
                        ForEach(projects, id: \.id) { project in
                            Button { open(project: project.id) } label: { Label(project.name, systemImage: "folder") }
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("search-project-\(project.id)")
                        }
                    }
                }
                if !results.tasks.isEmpty {
                    Section("Tasks") {
                        ForEach(results.tasks) { task in
                            Button { model.dispatch(.task(task.id)) } label: {
                                WorkspaceTaskRow(task: task, status: task.statusID.flatMap { model.statusByID[$0]?.name })
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("search-task-\(task.id)")
                        }
                    }
                }
            }
            .scrollDismissesKeyboard(.immediately)
        }
    }

    private func open(project id: String) {
        openProject(id)
        model.dismissSheet()
    }
}
