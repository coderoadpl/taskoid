import AppIntents
import Foundation

public struct SearchTasksIntent: AppIntent {
    public static let title: LocalizedStringResource = "Search Tasks"
    public static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    public static var parameterSummary: some ParameterSummary { Summary("Search tasks for \(\.$text)") }

    @Parameter(title: "Search Text") public var text: String

    public init() {}

    public func perform() async throws -> some IntentResult & ReturnsValue<[TaskEntity]> {
        .result(value: try await search(using: TaskQuery()))
    }

    func search(using query: TaskQuery) async throws -> [TaskEntity] {
        try await query.entities(matching: text)
    }
}
