import Foundation
import TaskoidAPI
import TaskoidStore

package enum SyncCodes {
    package static let retryable: Set<String> = ["idempotency_in_progress", "internal", "unavailable", "rate_limited", "unauthorized", "auth_required"]
    package static let accessLost: Set<String> = ["unauthorized", "auth_required", "workspace_not_found"]
    package static let ambiguousDenial: Set<String> = ["forbidden", "insufficient_scope", "not_found"]
}

struct AccessGuard: Sendable {
    let store: any TaskoidStore
    let transport: any SyncTransport
    let effects: SyncEffects
    let activeStore: ActiveStoreKey?

    func verify() async throws -> VerifiedScope {
        let scope = try await transport.verifyScope()
        guard scope.identity == store.identity else { throw SyncError.scopeMismatch }
        return scope
    }

    enum Phase {
        case verification, read, replay
    }

    func confirmsLoss(_ error: SyncError, phase: Phase) async -> Bool {
        switch error {
        case .scopeMismatch, .accessLost, .problem(.workspaceNotFound):
            return true
        default:
            guard Self.deniesAccess(error) else { return false }
            if phase == .verification { return true }
            if phase == .read {
                switch error {
                case .problem(.forbidden), .problem(.insufficientScope), .httpDenial(status: 403): return true
                default: break
                }
            }
            do {
                _ = try await verify()
                return false
            } catch let verification as SyncError {
                return verification == .scopeMismatch || verification == .accessLost || Self.deniesAccess(verification)
            } catch {
                return false
            }
        }
    }

    func purge(expectedEpoch: String?) async throws {
        let purged = try await store.write { transaction in
            guard try transaction.meta(.accessEpoch) == expectedEpoch else { return false }
            try transaction.purgeCachedContent()
            try transaction.blockPendingOutbox(reason: "access_lost")
            try transaction.setMeta(.accessRevoked, "true")
            try transaction.setMeta(.accessEpoch, UUID().uuidString)
            try transaction.setMeta(.projectionRevision, UUID().uuidString)
            try transaction.setMeta(.receiptBinding, nil)
            return true
        }
        guard purged else { return }
        if activeStore?.current == store.identity.key { activeStore?.clear() }
        await effects.accessRevoked()
        await effects.widgetsChanged()
    }

    static func deniesAccess(_ error: SyncError) -> Bool {
        switch error {
        case .httpDenial(status: 401), .httpDenial(status: 403): true
        case .problem(let problem): accessCode(problem.code)
        default: false
        }
    }

    private static func accessCode(_ code: String) -> Bool {
        SyncCodes.accessLost.contains(code) || SyncCodes.ambiguousDenial.contains(code)
    }
}

package struct UnsyncedChanges: Sendable {
    package struct Item: Sendable {
        package let id: String
        package let kind: OutboxKind
        package let state: OutboxState
        package let reason: String?
        package let copyText: String
    }

    package let items: [Item]

    init(entries: [OutboxRecord]) {
        items = entries.filter { $0.state != .acknowledged }.map {
            Item(id: $0.clientMutationId, kind: $0.kind, state: $0.state, reason: $0.blockReason,
                 copyText: $0.rawText ?? String(decoding: $0.payload, as: UTF8.self))
        }
    }
}
