import TaskoidSync

struct TaskGroup: Identifiable {
    let id: String
    let title: String
    let tasks: [WorkspaceTask]
    let unsent: [WorkspaceUnsentTask]

    init(id: String, title: String, tasks: [WorkspaceTask], unsent: [WorkspaceUnsentTask] = []) {
        self.id = id
        self.title = title
        self.tasks = tasks
        self.unsent = unsent
    }
}

struct Inbox {
    static func groups(in contents: WorkspaceContents) -> [TaskGroup] {
        let inbox = Set(contents.projects.filter { $0.isInbox && $0.archivedAt == nil }.map(\.id))
        let tasks = contents.tasks.filter { inbox.contains($0.projectID) && !$0.isClosed }
        let unsent = contents.unsentTasks.filter { $0.projectID.map(inbox.contains) ?? true }
        return tasks.isEmpty && unsent.isEmpty ? [] : [.init(id: "inbox", title: String(localized: "Inbox"), tasks: tasks, unsent: unsent)]
    }
}
