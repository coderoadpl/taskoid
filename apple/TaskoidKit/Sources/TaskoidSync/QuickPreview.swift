import Foundation
import TaskoidAPI

package struct QuickPreview: Equatable, Sendable {
    package enum DateValue: Equatable, Sendable {
        case day(String)
        case instant(Date, timezone: String)
    }

    package struct Name: Equatable, Sendable {
        package enum Kind: String, Sendable { case project, section, label, assignee }
        package let kind: Kind
        package let value: String

        package init(_ kind: Kind, _ value: String) {
            self.kind = kind
            self.value = value
        }
    }

    package struct Blocker: Equatable, Sendable {
        package enum Code: String, Sendable {
            case unknownName = "unknown_name"
            case ambiguousName = "ambiguous_name"
            case recurrenceRecognized = "recurrence_recognized"
            case recurrenceNotRecognized = "recurrence_not_recognized"
            case emptyTitle = "empty_title"
            case titleTooLong = "title_too_long"
            case projectRequired = "project_required"

            package var isRecurrence: Bool { self == .recurrenceRecognized || self == .recurrenceNotRecognized }
        }

        package let code: Code
        package let text: String

        package init(_ code: Code, _ text: String) {
            self.code = code
            self.text = text
        }
    }

    package let due: DateValue?
    package let names: [Name]
    package let priority: Int?
    package let durationMinutes: Int?
    package let blockers: [Blocker]

    package init(due: DateValue? = nil, names: [Name] = [], priority: Int? = nil, durationMinutes: Int? = nil, blockers: [Blocker] = []) {
        self.due = due
        self.names = names
        self.priority = priority
        self.durationMinutes = durationMinutes
        self.blockers = blockers
    }

    init(_ wire: Components.Schemas.TasksQuickResponse.DataPayload.Value1Payload.PreviewPayload) throws {
        let due: DateValue? = switch wire.task.due {
        case .case1(let day): .day(day.date)
        case .case2(let timed): .instant(timed.at, timezone: timed.tz)
        case nil: nil
        }
        let names = wire.resolutions.compactMap { resolution -> Name? in
            guard resolution.status == .resolved, let name = resolution.name,
                  let kind = Name.Kind(rawValue: resolution.kind.rawValue) else { return nil }
            return Name(kind, name)
        }
        let explicitPriority = wire.tokens.contains { if case .case1 = $0 { true } else { false } }
        let blockers = try wire.blockers.map { blocker in
            guard let code = Blocker.Code(rawValue: blocker.code.rawValue) else { throw SyncError.invalidResponse }
            return Blocker(code, blocker.text)
        }
        self.init(due: due, names: names, priority: explicitPriority ? wire.task.priority : nil,
                  durationMinutes: wire.task.durationMinutes, blockers: blockers)
    }

    func requiresReview(acceptOneOff: Bool) -> Bool {
        blockers.contains { !acceptOneOff || !$0.code.isRecurrence }
    }
}
