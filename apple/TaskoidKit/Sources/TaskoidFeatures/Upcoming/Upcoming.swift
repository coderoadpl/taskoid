import TaskoidSync

struct Upcoming {
    static func groups(in contents: WorkspaceContents, days: TaskDays) -> [TaskGroup] {
        let window = days.dated(contents).filter { $0.0 > days.today && $0.0 <= days.today.adding(.day, 7) }
        let groups = Dictionary(grouping: window, by: { $0.0.iso })
        return groups.sorted { $0.key < $1.key }.compactMap { iso, rows in
            rows.first.map { .init(id: iso, title: $0.0.heading(), tasks: rows.map(\.1)) }
        }
    }
}
