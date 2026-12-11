import Foundation
import TaskoidSync

struct QuickAddChip: Equatable {
    let title: String
    let symbol: String
    var warning = false
}

extension QuickPreview {
    func chips(reference: Date) -> [QuickAddChip] {
        var chips: [QuickAddChip] = []
        if let due { chips.append(.init(title: due.display(reference: reference), symbol: "calendar")) }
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
        }
    }
}

private extension QuickPreview.DateValue {
    func display(reference: Date) -> String {
        switch self {
        case .day(let day): return day
        case .instant(let date, let timezone):
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(identifier: timezone) ?? .gmt
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.calendar = calendar
            formatter.timeZone = calendar.timeZone
            formatter.dateFormat = "HH:mm"
            let clock = formatter.string(from: date)
            if calendar.isDate(date, inSameDayAs: reference) { return "Today \(clock)" }
            if let tomorrow = calendar.date(byAdding: .day, value: 1, to: reference), calendar.isDate(date, inSameDayAs: tomorrow) {
                return "Tomorrow \(clock)"
            }
            formatter.dateFormat = "MMM d HH:mm"
            return formatter.string(from: date)
        }
    }
}
