import TaskoidSync

struct TaskGroup: Identifiable {
    let id: String
    let title: String
    let tasks: [WorkspaceTask]

    init(id: String? = nil, title: String, tasks: [WorkspaceTask]) {
        self.id = id ?? title
        self.title = title
        self.tasks = tasks
    }
}

struct Inbox {
    static func groups(in contents: WorkspaceContents) -> [TaskGroup] {
        let inbox = Set(contents.projects.filter { $0.isInbox && $0.archivedAt == nil }.map(\.id))
        let tasks = contents.tasks.filter { inbox.contains($0.projectID) && !$0.isClosed }
        return tasks.isEmpty ? [] : [.init(title: "Inbox", tasks: tasks)]
    }
}
