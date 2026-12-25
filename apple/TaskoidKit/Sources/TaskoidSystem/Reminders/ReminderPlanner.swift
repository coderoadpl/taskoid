import Foundation
import TaskoidStore

package struct ScheduledReminder: Equatable, Sendable {
    package let payload: ReminderNotificationPayload
    package var taskID: String { payload.taskID }
    package let fireAt: Date
    package let identifier: String
    package let content: ReminderContent
}

package struct ReminderContent: Equatable, Sendable {
    package let title: String
    package let dateComponents: DateComponents
    package let url: String
}

package struct ReminderNamespace: Sendable {
    let storeKey: StoreKey
    package let reminderPrefix: String
    package let snoozePrefix: String

    package static let allPrefixes = ["taskoid.reminder.", "taskoid.snooze."]

    package var prefixes: [String] { [reminderPrefix, snoozePrefix] }

    package init(storeKey: StoreKey) {
        self.storeKey = storeKey
        reminderPrefix = "taskoid.reminder.\(storeKey.rawValue)."
        snoozePrefix = "taskoid.snooze.\(storeKey.rawValue)."
    }
}

package enum ReminderPlanner {
    private static let openCategories: Set<String> = ["backlog", "unstarted", "started"]
    private static let triggerUnits: Set<Calendar.Component> = [.year, .month, .day, .hour, .minute, .second, .timeZone]

    static func isOpen(_ task: TaskRecord) -> Bool {
        openCategories.contains(task.statusCategory)
    }

    package static func plan(tasks: [TaskRecord], normalProjectIDs: Set<String>, namespace: ReminderNamespace,
                             now: Date) -> [ScheduledReminder] {
        Array(tasks.compactMap {
            reminder(for: $0, redact: !normalProjectIDs.contains($0.projectId), namespace: namespace, now: now)
        }.sorted { ($0.fireAt, $0.taskID) < ($1.fireAt, $1.taskID) }.prefix(60))
    }

    private static func reminder(for task: TaskRecord, redact: Bool, namespace: ReminderNamespace, now: Date) -> ScheduledReminder? {
        guard task.dueDate == nil,
              let at = task.dueAt, let tz = task.dueTz, let zone = TimeZone(identifier: tz),
              let fireAt = instant(at, in: zone), fireAt > now else { return nil }
        return notification(for: task, redact: redact, namespace: namespace, fireAt: fireAt, zone: zone, snoozed: false)
    }

    static func notification(for task: TaskRecord, redact: Bool, namespace: ReminderNamespace, fireAt: Date,
                             zone: TimeZone, snoozed: Bool) -> ScheduledReminder? {
        guard isOpen(task), task.id.wholeMatch(of: /[A-Za-z0-9_-]+/) != nil else { return nil }
        let triggerDate = Date(timeIntervalSince1970: fireAt.timeIntervalSince1970.rounded(.up))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: zone.secondsFromGMT(for: triggerDate)) ?? .gmt
        var components = calendar.dateComponents(triggerUnits, from: triggerDate)
        components.calendar = calendar
        let title = redact ? String(localized: "Taskoid reminder") : task.title
        let content = ReminderContent(title: title, dateComponents: components, url: "taskoid://task/\(task.id)")
        let prefix = snoozed ? namespace.snoozePrefix : namespace.reminderPrefix
        let payload = ReminderNotificationPayload(taskID: task.id, storeKey: namespace.storeKey, isRedacted: redact)
        return ScheduledReminder(payload: payload, fireAt: fireAt, identifier: prefix + task.id, content: content)
    }

    private static func instant(_ timestamp: String, in zone: TimeZone) -> Date? {
        guard let match = timestamp.wholeMatch(of: /([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2})(:[0-9]{2})?(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})?/) else { return nil }
        let seconds = match.2 ?? ":00"
        let fraction = match.3 ?? ""
        let offset = match.4 ?? "Z"
        let iso8601 = Date.ISO8601FormatStyle(includingFractionalSeconds: !fraction.isEmpty)
        guard let parsed = try? iso8601.parse("\(match.1)\(seconds)\(fraction)\(offset)") else { return nil }
        if match.4 != nil { return parsed }

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let wallTime = calendar.dateComponents(triggerUnits.subtracting([.timeZone]), from: parsed)
        let fractionalSecond = parsed.timeIntervalSince1970 - parsed.timeIntervalSince1970.rounded(.down)
        calendar.timeZone = zone
        guard let midnight = calendar.date(from: DateComponents(year: wallTime.year, month: wallTime.month, day: wallTime.day)),
              let resolved = calendar.nextDate(after: midnight.addingTimeInterval(-1), matching: wallTime,
                                               matchingPolicy: .nextTimePreservingSmallerComponents, repeatedTimePolicy: .first) else { return nil }
        return resolved.addingTimeInterval(fractionalSecond)
    }
}
