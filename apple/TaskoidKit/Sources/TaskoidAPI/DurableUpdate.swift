import OpenAPIRuntime

package protocol ClearableUpdate: Codable, Sendable {
    associatedtype Field: CodingKey
    static var clearable: [(Field, WritableKeyPath<Self, OpenAPIValueContainer?>)] { get }
}

package struct DurableUpdate<Body: ClearableUpdate>: Codable, Sendable {
    package let body: Body

    package init(_ body: Body) {
        self.body = body
    }

    package init(from decoder: any Decoder) throws {
        var body = try Body(from: decoder)
        let fields = try decoder.container(keyedBy: Body.Field.self)
        for (key, path) in Body.clearable where try fields.contains(key) && fields.decodeNil(forKey: key) {
            body[keyPath: path] = try OpenAPIValueContainer()
        }
        self.body = body
    }

    package func encode(to encoder: any Encoder) throws {
        try body.encode(to: encoder)
    }
}

package typealias DurableTaskUpdate = DurableUpdate<Components.Schemas.TaskUpdateRequest>

extension Components.Schemas.TaskUpdateRequest: ClearableUpdate {
    package static var clearable: [(CodingKeys, WritableKeyPath<Self, OpenAPIValueContainer?>)] {
        [
            (.parentId, \.parentId), (.epicId, \.epicId), (.sectionId, \.sectionId), (.due, \.due),
            (.deadline, \.deadline), (.start, \.start), (.durationMinutes, \.durationMinutes), (.estimate, \.estimate),
            (.blockedReason, \.blockedReason), (.assigneeActorId, \.assigneeActorId),
        ]
    }
}

extension Components.Schemas.ProjectUpdateRequest: ClearableUpdate {
    package static var clearable: [(CodingKeys, WritableKeyPath<Self, OpenAPIValueContainer?>)] {
        [(.icon, \.icon), (.parentId, \.parentId)]
    }
}

extension Components.Schemas.EpicUpdateRequest: ClearableUpdate {
    package static var clearable: [(CodingKeys, WritableKeyPath<Self, OpenAPIValueContainer?>)] {
        [(.ownerActorId, \.ownerActorId), (.startOn, \.startOn), (.targetOn, \.targetOn)]
    }
}
