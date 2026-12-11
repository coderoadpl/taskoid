import Foundation
import TaskoidSync

struct QuickAddChip: Equatable {
    let title: String
    let symbol: String
    var warning = false
}

extension QuickPreview {
    func chips(reference: Date, dayTimezone: TimeZone = .current) -> [QuickAddChip] {
        var chips: [QuickAddChip] = []
        if let due { chips.append(.init(title: due.display(reference: reference, dayTimezone: dayTimezone), symbol: "calendar")) }
        if let deadline {
            chips.append(.init(title: "Deadline: \(deadline.display(reference: reference, dayTimezone: dayTimezone))", symbol: "flag.checkered"))
        }
        if let start {
            chips.append(.init(title: "Start: \(start.display(reference: reference, dayTimezone: dayTimezone))", symbol: "calendar.badge.clock"))
        }
        chips += names.map { name in
            let symbol = switch name.kind {
            case .project: "folder"
            case .section: "rectangle.split.3x1"
            case .label: "tag"
            case .assignee: "person"
            }
            return .init(title: name.value, symbol: symbol)
        }
        if let priority { chips.append(.init(title: "P\(priority)", symbol: "flag")) }
        if let durationMinutes { chips.append(.init(title: "\(durationMinutes) min", symbol: "timer")) }
        if blockers.contains(where: { $0.code == .recurrenceNotRecognized }) {
            chips.append(.init(title: "Repeat not recognized", symbol: "repeat", warning: true))
        } else if blockers.contains(where: { $0.code == .recurrenceRecognized }) {
            chips.append(.init(title: "Repeat not available", symbol: "repeat", warning: true))
        }
        return chips
    }
}

extension QuickPreview.Blocker {
    var message: String {
        switch code {
        case .unknownName: "Name not found: \(text)"
        case .ambiguousName: "More than one match: \(text)"
        case .recurrenceRecognized: "Repeating tasks are not available yet."
        case .recurrenceNotRecognized: "Unrecognized repeat text will stay in the title: \(text)"
        case .emptyTitle: "Enter a task title."
        case .titleTooLong: "Shorten the task title."
        case .projectRequired: "Specify a project with #project."
        case .unknown: text.isEmpty ? "This capture needs review." : "Review this part of the capture: \(text)"
        }
    }
}

private extension QuickPreview.DateValue {
    func display(reference: Date, dayTimezone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        let date: Date
        let timed: Bool
        switch self {
        case .day(let day):
            calendar.timeZone = dayTimezone
            formatter.calendar = calendar
            formatter.timeZone = dayTimezone
            formatter.dateFormat = "yyyy-MM-dd"
            guard let parsed = formatter.date(from: day) else { return day }
            date = parsed
            timed = false
        case .instant(let instant, let timezone):
            calendar.timeZone = TimeZone(identifier: timezone) ?? .gmt
            date = instant
            timed = true
        }
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        let today = calendar.startOfDay(for: reference)
        let targetDay = calendar.startOfDay(for: date)
        let offset = calendar.dateComponents([.day], from: today, to: targetDay).day
        let label: String
        switch offset {
        case 0: label = "Today"
        case 1: label = "Tomorrow"
        default:
            if let offset, (2...6).contains(offset) {
                formatter.dateFormat = "EEE d MMM"
            } else {
                formatter.dateFormat = calendar.isDate(date, equalTo: reference, toGranularity: .year) ? "d MMM" : "d MMM yyyy"
            }
            label = formatter.string(from: date)
        }
        guard timed else { return label }
        formatter.dateFormat = "HH:mm"
        return "\(label) \(formatter.string(from: date))"
    }
}
