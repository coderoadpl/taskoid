import AppIntents
import Foundation
import TaskoidStore
import WidgetKit

public struct WidgetProjectEntity: AppEntity {
    public static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "Project")
    public static var defaultQuery: WidgetProjectQuery { .init() }

    public let id: String
    let name: String
    public var displayRepresentation: DisplayRepresentation { .init(title: "\(name)") }

    init?(key: StoreKey, project: ProjectRecord) {
        guard DeepLink.project(project.id).url != nil else { return nil }
        id = ScopedEntityID(key: key, resource: project.id).value
        name = project.name
    }
}

public struct WidgetProjectQuery: EntityStringQuery {
    private let store: ActiveExtensionStore?

    public init() { self.init(store: .taskoidAppGroup) }

    init(store: ActiveExtensionStore?) { self.store = store }

    public func suggestedEntities() async throws -> [WidgetProjectEntity] {
        try await entities(matching: "")
    }

    public func entities(matching string: String) async throws -> [WidgetProjectEntity] {
        guard let store, string.utf16.prefix(501).count <= 500 else { return [] }
        return await Task.detached {
            (try? store.read { key, transaction in
                try transaction.normalProjects(matching: string).compactMap { WidgetProjectEntity(key: key, project: $0) }
            }) ?? []
        }.value
    }

    public func entities(for identifiers: [String]) async throws -> [WidgetProjectEntity] {
        guard let store else { return [] }
        return await Task.detached {
            (try? store.read { key, transaction in
                try identifiers.compactMap { id in
                    guard let scoped = ScopedEntityID(id), scoped.key == key,
                          let project = try transaction.widgetProject(id: scoped.resource) else { return nil }
                    return WidgetProjectEntity(key: key, project: project)
                }
            }) ?? []
        }.value
    }
}

public struct ProjectWidgetIntent: WidgetConfigurationIntent {
    public static let title: LocalizedStringResource = "Project"
    public static let description = IntentDescription("Show open tasks in a non-sensitive project.")

    @Parameter(title: "Project") public var project: WidgetProjectEntity?

    public init() {}
}

public struct ProjectWidgetProvider: AppIntentTimelineProvider {
    private let provider: TaskoidWidgetProvider

    public init(appGroup: String?) { provider = .init(kind: .project, appGroup: appGroup) }

    public func placeholder(in context: Context) -> TaskoidWidgetEntry { provider.placeholder() }

    public func snapshot(for configuration: ProjectWidgetIntent, in context: Context) async -> TaskoidWidgetEntry {
        context.isPreview ? provider.placeholder() : provider.snapshot(project: configuration.project?.id)
    }

    public func timeline(for configuration: ProjectWidgetIntent, in context: Context) async -> Timeline<TaskoidWidgetEntry> {
        provider.timeline(project: configuration.project?.id)
    }
}
