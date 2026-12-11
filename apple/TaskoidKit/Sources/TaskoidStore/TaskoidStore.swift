import Foundation

public enum TaskoidStoreModule {
    public static let name = "TaskoidStore"
    public static let layerDependencies: [String] = []
}

package protocol TaskoidStore: AnyObject, Sendable {
    var identity: StoreIdentity { get }
    var databaseURL: URL { get }
    var outbox: OutboxRepository { get }

    func write<T: Sendable>(_ body: @Sendable (StoreTransaction) throws -> T) async throws -> T
    func meta() async throws -> [MetaKey: String]
    func tasks() async throws -> [TaskRecord]
    func reminderProjection() async throws -> (tasks: [TaskRecord], sensitiveProjectIDs: Set<String>)?
    func searchTasks(matching text: String, limit: Int) async throws -> [TaskRecord]
    func readModel(kind: String, key: String) async throws -> ReadModelRecord?
    func widgetSnapshot(_ kind: WidgetKind) async throws -> WidgetSnapshot
    func purge() throws
}
