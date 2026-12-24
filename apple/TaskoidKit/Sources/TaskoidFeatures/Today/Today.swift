import Foundation
import TaskoidSync

struct TaskDays {
    let today: TimelineDay
    let timezone: TimeZone

    init(now: Date, timezone: TimeZone) {
        self.timezone = timezone
        today = TimelineDay(local: now, zone: timezone)
    }

    func dueDay(for task: WorkspaceTask) -> TimelineDay? {
        switch task.due {
        case .date(let value): TimelineDay(iso: value)
        case .instant(let date, _): TimelineDay(local: date, zone: timezone)
        case nil: nil
        }
    }

    func dated(_ contents: WorkspaceContents) -> [(TimelineDay, WorkspaceTask)] {
        let active = Set(contents.projects.filter { $0.archivedAt == nil }.map(\.id))
        return contents.tasks.compactMap { task in
            guard !task.isClosed, active.contains(task.projectID), let due = dueDay(for: task) else { return nil }
            return (due, task)
        }.sorted { ($0.0, $0.1.id) < ($1.0, $1.1.id) }
    }
}

struct Today {
    static func groups(in contents: WorkspaceContents, days: TaskDays) -> [TaskGroup] {
        let dated = days.dated(contents)
        return [TaskGroup(id: "overdue", title: String(localized: "Overdue"), tasks: dated.filter { $0.0 < days.today }.map(\.1)),
                TaskGroup(id: "today", title: String(localized: "Today"), tasks: dated.filter { $0.0 == days.today }.map(\.1))]
            .filter { !$0.tasks.isEmpty }
    }
}