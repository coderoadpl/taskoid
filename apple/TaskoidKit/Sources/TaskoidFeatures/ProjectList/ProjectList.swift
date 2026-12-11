import TaskoidSync

struct ProjectList {
    enum Filter: String, CaseIterable, Identifiable {
        case all = "All", open = "Open", closed = "Closed", blocked = "Blocked"
        var id: Self { self }

        func includes(_ task: WorkspaceTask) -> Bool {
            switch self {
            case .all: true
            case .open: !task.isClosed
            case .closed: task.isClosed
            case .blocked: !task.isClosed && task.blocked
            }
        }
    }

    static func tasks(in contents: WorkspaceContents, projectID: String, filter: Filter) -> [WorkspaceTask] {
        contents.tasks.filter { $0.projectID == projectID && filter.includes($0) }
    }
}
