import AppIntents
import SwiftUI
import TaskoidSystem
import WidgetKit

@main
struct TaskoidWidgets: WidgetBundle {
    var body: some Widget {
        TaskoidProjectionWidget<Today>()
        TaskoidProjectionWidget<NeedsDecision>()
        TaskoidProjectionWidget<NextTask>()
        TaskoidProjectionWidget<Agents>()
        TaskoidProjectWidget()
        TaskoidProjectionWidget<Epics>()
        AddTaskControl()
    }
}

private var appGroup: String? { Bundle.main.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String }

private protocol ProjectionWidgetKind {
    static var kind: TaskoidWidgetKind { get }
}

private enum Today: ProjectionWidgetKind { static let kind = TaskoidWidgetKind.today }
private enum NeedsDecision: ProjectionWidgetKind { static let kind = TaskoidWidgetKind.needsDecision }
private enum NextTask: ProjectionWidgetKind { static let kind = TaskoidWidgetKind.nextTask }
private enum Agents: ProjectionWidgetKind { static let kind = TaskoidWidgetKind.agents }
private enum Epics: ProjectionWidgetKind { static let kind = TaskoidWidgetKind.epics }

private struct TaskoidProjectionWidget<Definition: ProjectionWidgetKind>: Widget {
    var body: some WidgetConfiguration {
        let kind = Definition.kind
        return StaticConfiguration(kind: kind.identifier, provider: TaskoidWidgetProvider(kind: kind, appGroup: appGroup)) { entry in
            TaskoidWidgetEntryView(entry: entry)
        }
        .configurationDisplayName(kind.title)
        .description(kind.description)
        .supportedFamilies(kind.families)
    }
}

private struct TaskoidProjectWidget: Widget {
    private let kind = TaskoidWidgetKind.project

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: kind.identifier, intent: ProjectWidgetIntent.self,
                               provider: ProjectWidgetProvider(appGroup: appGroup)) { entry in
            TaskoidWidgetEntryView(entry: entry)
        }
        .configurationDisplayName(kind.title)
        .description(kind.description)
        .supportedFamilies(kind.families)
    }
}
