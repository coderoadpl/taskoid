import OpenAPIRuntime

package struct DurableTaskUpdate: Codable, Sendable {
    private typealias Body = Components.Schemas.TaskUpdateRequest
    private typealias Key = Body.CodingKeys
    package let body: Components.Schemas.TaskUpdateRequest

    package init(_ body: Components.Schemas.TaskUpdateRequest) {
        self.body = body
    }

    package init(from decoder: any Decoder) throws {
        var body = try Body(from: decoder)
        let fields = try decoder.container(keyedBy: Key.self)
        let clearable: [(Key, WritableKeyPath<Body, OpenAPIValueContainer?>)] = [
            (.parentId, \.parentId), (.epicId, \.epicId), (.sectionId, \.sectionId), (.due, \.due),
            (.deadline, \.deadline), (.start, \.start), (.durationMinutes, \.durationMinutes), (.estimate, \.estimate),
            (.blockedReason, \.blockedReason), (.assigneeActorId, \.assigneeActorId),
        ]
        for (key, path) in clearable where try fields.contains(key) && fields.decodeNil(forKey: key) {
            body[keyPath: path] = try OpenAPIValueContainer()
        }
        self.body = body
    }

    package func encode(to encoder: any Encoder) throws {
        try body.encode(to: encoder)
    }
}
