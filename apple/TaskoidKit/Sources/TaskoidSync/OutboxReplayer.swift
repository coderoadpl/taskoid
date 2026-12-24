import Foundation
import TaskoidAPI
import TaskoidStore

package struct SyncClock: Sendable {
    private let wallTime: @Sendable () -> Date

    package init(now: @escaping @Sendable () -> Date = { .now }) {
        wallTime = now
    }

    func now() throws -> Date {
        let date = wallTime()
        guard (0...9_007_199_254_740).contains(date.timeIntervalSince1970) else { throw SyncError.invalidClock }
        return date
    }
}

struct OutboxReplayer: Sendable {
    static let replayWindowMilliseconds: Int64 = 86_400_000
    static let serverFailureLimit = 8
    private static let clockSkewTolerance: TimeInterval = 60

    private enum Outcome {
        case sent(SyncReceipt)
        case settled
        case postponed
    }

    let outbox: OutboxRepository
    let transport: any SyncTransport
    let clock: SyncClock
    let lease: OutboxLease
    let access: AccessGuard

    // The comments API returns no client mutation ID, so a lost response can only be recognised by when it could have landed.
    static func deliveryWindow(of entry: OutboxRecord) -> ClosedRange<Date>? {
        guard entry.receiptBinding != nil, let firstAttemptAt = entry.firstAttemptAt else { return nil }
        let first = Date(storeMilliseconds: firstAttemptAt)
        let last = Date(storeMilliseconds: firstAttemptAt + replayWindowMilliseconds)
        return first.addingTimeInterval(-clockSkewTolerance)...last.addingTimeInterval(clockSkewTolerance)
    }

    static func due(_ candidates: [OutboxRecord], now: Date) -> [OutboxRecord] {
        let now = now.storeMilliseconds
        return Array(candidates.prefix { ($0.retryAt ?? now) <= now })
    }

    func replay(_ candidates: [OutboxRecord], binding: String, accessEpoch: String?) async throws -> [String: SyncReceipt] {
        var receipts: [String: SyncReceipt] = [:]
        for candidate in Self.due(candidates, now: try clock.now()) {
            try Task.checkCancellation()
            guard let id = candidate.id,
                  let leaseClaim = try await outbox.claim(id: id, lease: lease, now: clock.now(), accessEpoch: accessEpoch,
                                                        checkOpen: access.checkOpen) else {
                throw SyncError.superseded
            }
            let claim = ClaimedEntry(id: id, token: leaseClaim, outbox: outbox)
            switch try await replay(claim, binding: binding) {
            case .sent(let receipt): receipts[candidate.clientMutationId] = receipt
            case .settled: continue
            case .postponed: return receipts
            }
        }
        return receipts
    }

    private func replay(_ claim: ClaimedEntry, binding: String) async throws -> Outcome {
        var sendStarted = false
        do {
            let entry = try await claim.current()
            guard try await canReplay(entry, claim: claim, binding: binding) else { return .settled }
            guard let command = try? SyncCommand(entry) else {
                try await claim.block(reason: "rejected:validation")
                return .settled
            }
            if case .quickCapture(let capture) = command, !entry.quickCreatePrepared {
                let quickReplay = QuickCaptureReplayer(transport: transport, access: access)
                guard try await quickReplay.prepare(capture, claim: claim) else { return .settled }
            }
            guard try await canReplay(claim.current(), claim: claim, binding: binding) else { return .settled }
            try Task.checkCancellation()
            try access.checkOpen()
            guard try await outbox.markSending(id: claim.id, claim: claim.token, now: clock.now(), receiptBinding: binding) else {
                throw SyncError.superseded
            }
            sendStarted = true
            let receipt = try await transport.send(command, idempotencyKey: entry.clientMutationId)
            guard try await outbox.acknowledge(id: claim.id, claim: claim.token, result: WireJSON.encode(receipt)) else {
                throw SyncError.superseded
            }
            return .sent(receipt)
        } catch is CancellationError {
            if !sendStarted {
                _ = try? await Task.detached {
                    try await outbox.release(id: claim.id, claim: claim.token, lastErrorCode: nil)
                }.value
            }
            throw CancellationError()
        } catch SyncError.quickAddUnresolved {
            guard try await outbox.needsReview(id: claim.id, claim: claim.token) else { throw SyncError.superseded }
            return .settled
        } catch let error as SyncError {
            switch error {
            case .busy, .superseded, .invalidClock: throw error
            default: break
            }
            if let code = Self.serverFailureCode(error) {
                return try await postpone(claim, code: code)
            }
            if Self.retryable(error) {
                _ = try await outbox.release(id: claim.id, claim: claim.token, lastErrorCode: Self.safeCode(error))
                throw error
            }
            let blocked = try await outbox.block(id: claim.id, claim: claim.token, reason: "rejected:\(Self.safeCode(error))")
            if AccessGuard.deniesAccess(error) { throw error }
            guard blocked else { throw SyncError.superseded }
            return .settled
        }
    }

    private func postpone(_ claim: ClaimedEntry, code: String) async throws -> Outcome {
        let failures = try await claim.current().serverFailures + 1
        guard failures < Self.serverFailureLimit else {
            try await claim.block(reason: "retry_exhausted")
            return .settled
        }
        let retryAt = try clock.now().addingTimeInterval(Self.backoff(afterFailures: failures))
        guard try await outbox.postpone(id: claim.id, claim: claim.token, lastErrorCode: code, until: retryAt) else {
            throw SyncError.superseded
        }
        return .postponed
    }

    static func backoff(afterFailures failures: Int) -> TimeInterval {
        min(30 * pow(2, Double(failures - 1)), 1_800)
    }

    private static func serverFailureCode(_ error: SyncError) -> String? {
        guard case .problem(let problem) = error, SyncCodes.retryable.contains(problem.code),
              !SyncCodes.accessLost.contains(problem.code) else { return nil }
        return problem.code
    }

    private func canReplay(_ entry: OutboxRecord, claim: ClaimedEntry, binding: String) async throws -> Bool {
        let now = try clock.now().storeMilliseconds
        if let sentBinding = entry.receiptBinding {
            guard let first = entry.firstAttemptAt, first >= 0, first <= now, now - first < Self.replayWindowMilliseconds else {
                try await claim.block(reason: "receipt_window_elapsed")
                return false
            }
            guard sentBinding == binding else {
                try await claim.block(reason: "receipt_binding_changed")
                return false
            }
        }
        guard let limit = entry.leaseUntil, now <= limit else { throw SyncError.superseded }
        return true
    }

    private static func retryable(_ error: SyncError) -> Bool {
        switch error {
        case .network, .httpDenial(status: 401), .invalidResponse, .signInRequired: true
        case .problem(let problem): SyncCodes.retryable.contains(problem.code)
        default: false
        }
    }

    private static func safeCode(_ error: SyncError) -> String {
        switch error {
        case .problem(.unknown): "internal"
        case .problem(let problem): problem.code
        case .invalidCommand: "validation"
        case .httpDenial(status: 401): "unauthorized"
        case .signInRequired: "auth_required"
        case .httpDenial(status: 403): "forbidden"
        case .network: "network"
        default: "internal"
        }
    }
}

struct ClaimedEntry: Sendable {
    let id: Int64
    let token: OutboxLeaseClaim
    let outbox: OutboxRepository

    func current() async throws -> OutboxRecord {
        guard let entry = try await outbox.entry(id: id, claimedBy: token) else { throw SyncError.superseded }
        return entry
    }

    func block(reason: String) async throws {
        guard try await outbox.block(id: id, claim: token, reason: reason) else { throw SyncError.superseded }
    }
}

struct QuickCaptureReplayer: Sendable {
    let transport: any SyncTransport
    let access: AccessGuard

    func prepare(_ capture: QuickCapture, claim: ClaimedEntry) async throws -> Bool {
        try Task.checkCancellation()
        try access.checkOpen()
        let preview = try await transport.previewQuick(capture.request(.preview))
        try Task.checkCancellation()
        if preview.requiresReview(acceptOneOff: capture.acceptsOneOff) {
            guard try await claim.outbox.needsReview(id: claim.id, claim: claim.token) else { throw SyncError.superseded }
            return false
        }
        guard try await claim.outbox.prepareQuickCreate(id: claim.id, claim: claim.token) else { throw SyncError.superseded }
        return true
    }
}
