import TaskoidSync

struct Upcoming {
    static func groups(in contents: WorkspaceContents, days: TaskDays) -> [TaskGroup] {
        let groups = Dictionary(grouping: days.dated(contents).filter { $0.0 > days.today && $0.0 <= days.today.adding(.day, 7) }, by: { $0.0.iso })
        return groups.keys.sorted().map { .init(title: $0, tasks: (groups[$0] ?? []).map(\.1)) }
    }
}
