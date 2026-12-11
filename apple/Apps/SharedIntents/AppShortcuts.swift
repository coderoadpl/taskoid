import AppIntents
import TaskoidSystem

struct TaskoidAppShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: CreateTaskIntent(), phrases: ["Add a task in \(.applicationName)"],
                    shortTitle: "Add Task", systemImageName: "plus.circle")
        AppShortcut(intent: CompleteTaskIntent(), phrases: ["Complete a task in \(.applicationName)"],
                    shortTitle: "Complete Task", systemImageName: "checkmark.circle")
        AppShortcut(intent: SearchTasksIntent(), phrases: ["Search tasks in \(.applicationName)"],
                    shortTitle: "Search Tasks", systemImageName: "magnifyingglass")
        AppShortcut(intent: OpenTaskIntent(), phrases: ["Open a task in \(.applicationName)"],
                    shortTitle: "Open Task", systemImageName: "arrow.up.forward.app")
    }
}
