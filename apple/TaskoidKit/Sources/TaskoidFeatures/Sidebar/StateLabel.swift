import Foundation

enum StateLabel {
    static var blockedEpic: String { String(localized: "epic.blocked", defaultValue: "Blocked") }

    static func category(_ raw: String) -> String {
        switch raw {
        case "backlog": String(localized: "Backlog")
        case "started": String(localized: "In progress")
        case "completed": String(localized: "Completed")
        case "cancelled": String(localized: "Cancelled")
        default: String(localized: "To do")
        }
    }

    static func epic(_ raw: String) -> String {
        switch raw {
        case "planned": String(localized: "epic.state.planned", defaultValue: "Planned")
        case "active": String(localized: "epic.state.active", defaultValue: "Active")
        case "completed": String(localized: "epic.state.completed", defaultValue: "Completed")
        case "cancelled": String(localized: "epic.state.cancelled", defaultValue: "Cancelled")
        default: raw.capitalized
        }
    }

    static func session(_ raw: String) -> String {
        switch raw {
        case "active": String(localized: "session.state.active", defaultValue: "Active")
        case "idle": String(localized: "session.state.idle", defaultValue: "Idle")
        case "waiting": String(localized: "session.state.waiting", defaultValue: "Waiting")
        case "interrupted": String(localized: "session.state.interrupted", defaultValue: "Interrupted")
        case "failed": String(localized: "session.state.failed", defaultValue: "Failed")
        case "ended": String(localized: "session.state.ended", defaultValue: "Ended")
        case "stalled": String(localized: "session.state.stalled", defaultValue: "Stalled")
        default: raw.capitalized
        }
    }
}
