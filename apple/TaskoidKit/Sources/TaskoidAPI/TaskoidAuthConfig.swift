import Foundation

package enum TaskoidSignInPolicy: Equatable, Sendable, Decodable {
    case open
    case togetherOnly

    package init(from decoder: any Decoder) throws {
        self = try decoder.singleValueContainer().decode(String.self) == "open" ? .open : .togetherOnly
    }
}

package struct TaskoidSignInConfig: Equatable, Sendable, Decodable {
    package static let dormant = Self(policy: .open, together: false)

    package let policy: TaskoidSignInPolicy
    package let together: Bool

    package init(policy: TaskoidSignInPolicy, together: Bool) {
        self.policy = policy
        self.together = together
    }

    private enum Key: String, CodingKey { case policy, together }

    package init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: Key.self)
        policy = try container.decodeIfPresent(TaskoidSignInPolicy.self, forKey: .policy) ?? .open
        together = try container.decodeIfPresent(Bool.self, forKey: .together) ?? false
    }
}

package struct TaskoidAuthConfig: Equatable, Sendable, Decodable {
    package let googleEnabled: Bool
    package let signIn: TaskoidSignInConfig

    package init(googleEnabled: Bool, signIn: TaskoidSignInConfig) {
        self.googleEnabled = googleEnabled
        self.signIn = signIn
    }

    private enum Key: String, CodingKey { case googleEnabled, signIn }

    package init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: Key.self)
        googleEnabled = try container.decodeIfPresent(Bool.self, forKey: .googleEnabled) ?? false
        signIn = try container.decodeIfPresent(TaskoidSignInConfig.self, forKey: .signIn) ?? .dormant
    }

    private struct Envelope: Decodable {
        let ok: Bool
        let data: TaskoidAuthConfig
    }

    package static func decode(status: Int, body: Data) throws -> Self {
        if (200...299).contains(status) {
            guard let envelope = try? JSONDecoder().decode(Envelope.self, from: body), envelope.ok else {
                throw TaskoidProtocolError.invalidSuccessEnvelope
            }
            return envelope.data
        }
        guard let problem = try? JSONDecoder().decode(Components.Schemas.Problem.self, from: body),
              !problem.ok, problem.status == status else {
            throw TaskoidProtocolError.invalidProblem(status: status)
        }
        throw TaskoidProblemError(problem: problem)
    }

    package static func fetch(origin: URL, session: URLSession) async throws -> Self {
        var request = URLRequest(url: origin.appending(path: "api/config"))
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let (body, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw TaskoidProtocolError.invalidSuccessEnvelope }
        return try decode(status: http.statusCode, body: body)
    }
}
