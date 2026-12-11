import AppIntents
import Foundation
import TaskoidStore
import TaskoidSync

public struct CreateTaskIntent: AppIntent {
    public static let title: LocalizedStringResource = "Add Task"
    public static let openAppWhenRun = false
    public static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    public static var parameterSummary: some ParameterSummary { Summary("Add task \(\.$taskTitle)") }

    @Parameter(title: "Title") public var taskTitle: String

    public init() {}

    public func perform() async throws -> some IntentResult {
        _ = try await create(in: .taskoidAppGroup)
        return .result()
    }

    func create(in store: ActiveExtensionStore?) async throws -> OutboxRecord {
        let title = try Self.literalTitle(taskTitle)
        guard let store else { throw TaskIntentFailure.unavailable }
        return try await Task.detached(priority: .userInitiated) {
            try ExtensionTaskCommands.create(title: title, in: store)
        }.value
    }

    private static func literalTitle(_ input: String) throws -> String {
        let limit = DeepLinkParser.titleLimit
        guard input.utf16.prefix(4 * limit + 1).count <= 4 * limit else { throw TaskIntentFailure.invalidTitle }
        let title = input.unicodeScalars.filter { scalar in
            scalar.properties.generalCategory != .format || [0x200C, 0x200D].contains(scalar.value)
        }.split { scalar in
            CharacterSet.whitespacesAndNewlines.contains(scalar) || CharacterSet.controlCharacters.contains(scalar)
        }.map(String.init).joined(separator: " ")
        guard !title.isEmpty, title.utf16.count <= limit else { throw TaskIntentFailure.invalidTitle }
        return title
    }
}
