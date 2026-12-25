import Foundation
import Synchronization
@testable import TaskoidSync

final class TransientTokenStore: OAuthTokenStore {
    private struct State {
        var grant: OAuthGrant?
        var readFailures = 0
        var saveFailures = 0
        var reads = 0
        var saves: [OAuthGrant] = []
        var deletes = 0
    }

    private let state: Mutex<State>

    init(_ grant: OAuthGrant? = nil, readFailures: Int = 0, saveFailures: Int = 0) {
        state = Mutex(State(grant: grant, readFailures: readFailures, saveFailures: saveFailures))
    }

    var stored: OAuthGrant? { state.withLock { $0.grant } }
    var reads: Int { state.withLock { $0.reads } }
    var saves: [OAuthGrant] { state.withLock { $0.saves } }
    var deletes: Int { state.withLock { $0.deletes } }

    func failReads(_ count: Int) { state.withLock { $0.readFailures = count } }
    func failSaves(_ count: Int) { state.withLock { $0.saveFailures = count } }

    func load(issuer: URL) throws -> OAuthGrant? {
        try state.withLock { state in
            state.reads += 1
            if state.readFailures > 0 {
                state.readFailures -= 1
                throw OAuthFailure.keychain(-25_308)
            }
            return state.grant?.endpoints.issuer == issuer ? state.grant : nil
        }
    }

    func save(_ grant: OAuthGrant) throws {
        try state.withLock { state in try Self.save(grant, in: &state) }
    }

    func updateExisting(_ grant: OAuthGrant) throws {
        try state.withLock { state in
            state.reads += 1
            if state.readFailures > 0 {
                state.readFailures -= 1
                throw OAuthFailure.keychain(-25_308)
            }
            guard let saved = state.grant, saved.endpoints.issuer == grant.endpoints.issuer, saved.id == grant.id else {
                throw OAuthFailure.signInRequired
            }
            try Self.save(grant, in: &state)
        }
    }

    private static func save(_ grant: OAuthGrant, in state: inout State) throws {
        state.saves.append(grant)
        if state.saveFailures > 0 {
            state.saveFailures -= 1
            throw OAuthFailure.keychain(-25_308)
        }
        state.grant = grant
    }

    func delete(issuer: URL) throws {
        state.withLock { state in
            state.deletes += 1
            if state.grant?.endpoints.issuer == issuer { state.grant = nil }
        }
    }
}
