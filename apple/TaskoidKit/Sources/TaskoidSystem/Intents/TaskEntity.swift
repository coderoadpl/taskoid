import AppIntents
import Foundation
import TaskoidStore

struct ScopedEntityID: Sendable {
    let key: StoreKey
    let resource: String

    init(key: StoreKey, resource: String) {
        self.key = key
        self.resource = resource
    }

    init?(_ value: String) {
        let fields = value.split(separator: ":", maxSplits: 1)
        guard fields.count == 2, let key = StoreKey(rawValue: String(fields[0])) else { return nil }
        self.init(key: key, resource: String(fields[1]))
    }

    var value: String { "\(key.rawValue):\(resource)" }
}

public struct TaskEntity: AppEntity {
    public static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "Task")
    public static var defaultQuery: TaskQuery { .init() }

    public let id: String
    let title: String
    public var displayRepresentation: DisplayRepresentation { .init(title: "\(title)") }

    init(key: StoreKey, taskID: String, title: String) {
        id = ScopedEntityID(key: key, resource: taskID).value
        self.title = title
    }
}

public struct TaskoidIntentPackage: AppIntentsPackage {}
