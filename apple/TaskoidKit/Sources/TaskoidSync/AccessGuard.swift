import Foundation
import Synchronization
import TaskoidAPI
import TaskoidStore

package enum SyncCodes {
    package static let retryable: Set<String> = ["idempotency_in_progress", "internal", "unavailable", "rate_limited", "unauthorized", "auth_required"]
    package static let accessLost: Set<String> = ["unauthorized", "auth_required", "workspace_not_found"]
    package static let ambiguousDenial: Set<String> = ["forbidden", "insufficient_scope", "not_found"]
}

final class AccessGuard: Sendable {
    let store: any TaskoidStore
    let transport: any ScopedTransport
    let effects: SyncEffects
    let activeStore: ActiveStoreKey?
    private let closed = Mutex(false)

    init(store: any TaskoidStore, transport: any ScopedTransport, effects: SyncEffects, activeStore: ActiveStoreKey?) {
        self.store = store
        self.transport = transport
        self.effects = effects
        self.activeStore = activeStore
    }

    func close() { closed.withLock { $0 = true } }

    func checkOpen() throws {
        guard !closed.withLock({ $0 }) else { throw CancellationError() }
    }

    func verify() async throws -> VerifiedScope {
        try checkOpen()
        let scope = try await transport.verifyScope()
        try checkOpen()
        guard scope.identity == store.identity else { throw SyncError.scopeMismatch }
        return scope
    }

    func acceptVerifiedBinding(_ binding: String, previous: [MetaKey: String]) async throws -> String? {
        try checkOpen()
        let expectedEpoch = previous[.accessEpoch]
        guard previous[.receiptBinding] != binding else { return expectedEpoch }
        let epoch = UUID().uuidString
        try await store.write { transaction in
            try self.checkOpen()
            guard try transaction.meta(.accessEpoch) == expectedEpoch else { throw SyncError.superseded }
            try transaction.setMeta(.accessEpoch, epoch)
            try transaction.setMeta(.receiptBinding, binding)
        }
        return epoch
    }

    enum Phase {
        case verification, read, replay
    }

    func purgeIfAccessLost(_ error: SyncError, phase: Phase, expectedEpoch: String?) async throws {
        try await Task {
            guard await confirmsLoss(error, phase: phase) else { return }
            if error == .accessLost, try await store.meta()[.accessRevoked] != nil { throw error }
            guard try await purge(expectedEpoch: expectedEpoch) else { throw SyncError.superseded }
            throw SyncError.accessLost
        }.value
    }

    private func confirmsLoss(_ error: SyncError, phase: Phase) async -> Bool {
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

    private func purge(expectedEpoch: String?) async throws -> Bool {
        do {
            let purged = try await store.write { transaction in
                try self.checkOpen()
                guard try transaction.meta(.accessEpoch) == expectedEpoch else { return false }
                try transaction.purgeCachedContent()
                try transaction.blockPendingOutbox(reason: "access_lost")
                try transaction.setMeta(.accessRevoked, "true")
                try transaction.setMeta(.accessEpoch, UUID().uuidString)
                try transaction.setMeta(.projectionRevision, UUID().uuidString)
                try transaction.setMeta(.receiptBinding, nil)
                return true
            }
            guard purged else { return false }
        } catch {
            try checkOpen()
            if let meta = try? await store.meta(), meta[.accessEpoch] != expectedEpoch { return false }
            await invalidateActiveStore()
            throw error
        }
        await invalidateActiveStore()
        return true
    }

    private func invalidateActiveStore() async {
        if activeStore?.current == store.identity.key { activeStore?.clear() }
        await effects.accessRevoked()
        await effects.widgetsInvalidated()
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
