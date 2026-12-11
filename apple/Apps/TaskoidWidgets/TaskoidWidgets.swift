import SwiftUI
import TaskoidSystem
import WidgetKit

@main
struct TaskoidWidgets: WidgetBundle {
    var body: some Widget {
        TaskoidProjectionWidget<TodayWidget>()
        TaskoidProjectionWidget<NeedsDecisionWidget>()
        TaskoidProjectionWidget<ActiveEpicsWidget>()
    }
}

private protocol WidgetDefinition {
    static var kind: TaskoidWidgetKind { get }
    static var description: String { get }
}

private enum TodayWidget: WidgetDefinition {
    static let kind = TaskoidWidgetKind.today
    static let description = "Overdue tasks and tasks due today."
}

private enum NeedsDecisionWidget: WidgetDefinition {
    static let kind = TaskoidWidgetKind.needsDecision
    static let description = "Tasks waiting for a decision."
}

private enum ActiveEpicsWidget: WidgetDefinition {
    static let kind = TaskoidWidgetKind.epics
    static let description = "Do pięciu aktywnych epik."
}

private struct TaskoidProjectionWidget<Definition: WidgetDefinition>: Widget {
    var body: some WidgetConfiguration {
        let kind = Definition.kind
        let appGroup = Bundle.main.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String
        return StaticConfiguration(kind: "pl.coderoad.taskoid.\(kind.rawValue)",
                                   provider: TaskoidWidgetProvider(kind: kind, appGroup: appGroup?.isEmpty == false ? appGroup : nil)) { entry in
            TaskoidWidgetEntryView(entry: entry)
        }
        .configurationDisplayName(kind.title)
        .description(Definition.description)
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}
