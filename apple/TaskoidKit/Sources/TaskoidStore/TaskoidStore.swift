import Foundation

public enum TaskoidStoreModule {
    public static let name = "TaskoidStore"
    public static let layerDependencies: [String] = []
}

package struct ReminderProjection: Sendable {
    package let tasks: [TaskRecord]
    package let normalProjectIDs: Set<String>
    package let statuses: [StatusRecord]
    package let pendingWrites: [OutboxRecord]
}

package protocol TaskoidStore: AnyObject, Sendable {
    var identity: StoreIdentity { get }
    var databaseURL: URL { get }
    var outbox: OutboxRepository { get }
    var deliveredCommentIDs: [String: String] { get }

    func write<T: Sendable>(_ body: @Sendable (StoreTransaction) throws -> T) async throws -> T
    func meta() async throws -> [MetaKey: String]
    func tasks() async throws -> [TaskRecord]
    func reminderProjection() async throws -> ReminderProjection?
    func searchTasks(matching text: String, limit: Int) async throws -> [TaskRecord]
    func readModel(kind: String, key: String) async throws -> ReadModelRecord?
    func widgetSnapshot(_ kind: WidgetKind) async throws -> WidgetSnapshot
    func recordDeliveredComments(_ idsByMutation: [String: String])
    func purge() throws
}
