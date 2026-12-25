import Foundation

struct WidgetCompletionRefusal: Codable, Equatable, Sendable {
    static let displayDuration: TimeInterval = 60

    let taskID: String
    let expiresAt: Date

    init(task: ScopedEntityID, at date: Date) {
        taskID = task.value
        expiresAt = date.addingTimeInterval(Self.displayDuration)
    }

    func isShown(for task: ScopedEntityID, at date: Date) -> Bool { taskID == task.value && date < expiresAt }

    static func read(in directory: URL) -> Self? {
        (try? Data(contentsOf: file(in: directory))).flatMap { try? JSONDecoder().decode(Self.self, from: $0) }
    }

    func save(in directory: URL) throws {
        try JSONEncoder().encode(self).write(to: Self.file(in: directory), options: .atomic)
    }

    static func clear(in directory: URL) { try? FileManager.default.removeItem(at: file(in: directory)) }

    private static func file(in directory: URL) -> URL { directory.appending(path: "widget-completion-refusal.json") }
}
