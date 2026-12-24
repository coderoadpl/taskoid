import Foundation
import TaskoidSync
import TaskoidSystem

public enum WorkspaceDestination: Hashable, Sendable {
    case portfolio, overview, inbox, today, upcoming, projects, epics, project(String)

    init(_ view: DeepLink.View) {
        self = switch view {
        case .inbox: .inbox
        case .today: .today
        case .upcoming: .upcoming
        case .portfolio: .portfolio
        case .overview: .overview
        }
    }

    public static let primary: [Self] = [.portfolio, .overview, .inbox, .today, .upcoming, .projects, .epics]

    public var title: String {
        switch self {
        case .portfolio: String(localized: "Portfolio")
        case .overview: String(localized: "Overview")
        case .inbox: String(localized: "Inbox")
        case .today: String(localized: "Today")
        case .upcoming: String(localized: "Upcoming")
        case .projects: String(localized: "Projects")
        case .epics: String(localized: "Epics")
        case .project: String(localized: "Project")
        }
    }

    public var commandTitle: String {
        switch self {
        case .portfolio: String(localized: "Go to Portfolio")
        case .overview: String(localized: "Go to Overview")
        case .inbox: String(localized: "Go to Inbox")
        case .today: String(localized: "Go to Today")
        case .upcoming: String(localized: "Go to Upcoming")
        case .projects: String(localized: "Go to Projects")
        case .epics: String(localized: "Go to Epics")
        case .project: String(localized: "Go to project")
        }
    }

    var identifier: String {
        switch self {
        case .portfolio: "portfolio"
        case .overview: "overview"
        case .inbox: "inbox"
        case .today: "today"
        case .upcoming: "upcoming"
        case .projects: "projects"
        case .epics: "epics"
        case .project: "project"
        }
    }

    var icon: String {
        switch self {
        case .portfolio: "chart.bar.xaxis"
        case .overview: "rectangle.grid.2x2"
        case .inbox: "tray"
        case .today: "calendar"
        case .upcoming: "calendar.badge.clock"
        case .projects, .project: "folder"
        case .epics: "flag"
        }
    }
}

public enum WorkspaceAction: Equatable, Sendable {
    case navigate(WorkspaceDestination), quickAdd, previous, next, toggleComplete, edit, palette, search, unsynced, task(String)
}

public struct WorkspaceShortcuts: Sendable {
    private var prefixAt: TimeInterval?

    public init() {}

    public mutating func reset() { prefixAt = nil }

    public mutating func route(_ key: String, at timestamp: TimeInterval, typing: Bool, modified: Bool) -> (WorkspaceAction?, consumed: Bool) {
        let prefix = prefixAt
        reset()
        guard !typing, !modified else { return (nil, false) }
        if let prefix, (0...0.8).contains(timestamp - prefix) {
            switch key {
            case "p": return (.navigate(.portfolio), true)
            case "o": return (.navigate(.overview), true)
            case "i": return (.navigate(.inbox), true)
            case "t": return (.navigate(.today), true)
            case "u": return (.navigate(.upcoming), true)
            default: break
            }
        }
        switch key {
        case "g": prefixAt = timestamp; return (nil, true)
        case "q": return (.quickAdd, true)
        case "j": return (.next, true)
        case "k": return (.previous, true)
        case "x": return (.toggleComplete, true)
        case "e": return (.edit, true)
        default: return (nil, false)
        }
    }
}

struct WorkspacePaletteItem: Identifiable {
    let title: String
    let hint: String
    let action: WorkspaceAction
    var id: String { title }

    static var commands: [Self] { zip(WorkspaceDestination.primary, ["G P", "G O", "G I", "G T", "G U", "", ""]).map {
        .init(title: $0.title, hint: $1, action: .navigate($0))
    } + [
        .init(title: String(localized: "Quick add"), hint: "Q", action: .quickAdd),
        .init(title: String(localized: "Edit selected task"), hint: "E", action: .edit),
        .init(title: String(localized: "Complete or reopen selected task"), hint: "X", action: .toggleComplete),
        .init(title: String(localized: "Unsynced changes"), hint: "", action: .unsynced),
    ] }

    static func matching(_ query: String, commands: [Self]) -> [Self] {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return query.isEmpty ? commands : commands.filter { $0.title.localizedCaseInsensitiveContains(query) }
    }

    init(title: String, hint: String, action: WorkspaceAction) {
        self.title = title
        self.hint = hint
        self.action = action
    }

    init(_ task: WorkspaceTask) {
        self.init(title: task.title, hint: task.ref, action: .task(task.id))
    }
}
