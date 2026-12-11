import TaskoidSync

struct TaskGroup: Identifiable {
    let title: String
    let tasks: [WorkspaceTask]
    var id: String { title }
}

struct Inbox {
    static func groups(in contents: WorkspaceContents) -> [TaskGroup] {
        let inbox = Set(contents.projects.filter { $0.isInbox && $0.archivedAt == nil }.map(\.id))
        let tasks = contents.tasks.filter { inbox.contains($0.projectID) && !$0.isClosed }
        return tasks.isEmpty ? [] : [.init(title: "Inbox", tasks: tasks)]
    }
}
