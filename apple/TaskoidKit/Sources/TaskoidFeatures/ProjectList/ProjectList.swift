import TaskoidSync

struct ProjectList {
    enum Filter: CaseIterable, Identifiable {
        case all, open, closed, blocked
        var id: Self { self }

        var title: String {
            switch self {
            case .all: String(localized: "All", comment: "Task filter")
            case .open: String(localized: "Open", comment: "Task filter")
            case .closed: String(localized: "Closed", comment: "Task filter")
            case .blocked: String(localized: "Blocked")
            }
        }

        func includes(_ task: WorkspaceTask) -> Bool {
            switch self {
            case .all: true
            case .open: !task.isClosed
            case .closed: task.isClosed
            case .blocked: !task.isClosed && task.blocked
            }
        }

        var includesUnsentTasks: Bool { self == .all || self == .open }
    }

    static func tasks(in contents: WorkspaceContents, projectID: String, filter: Filter) -> [WorkspaceTask] {
        contents.tasks.filter { $0.projectID == projectID && filter.includes($0) }
    }

    static func unsentTasks(in contents: WorkspaceContents, projectID: String, filter: Filter) -> [WorkspaceUnsentTask] {
        filter.includesUnsentTasks ? contents.unsentTasks.filter { $0.projectID == projectID } : []
    }
}
