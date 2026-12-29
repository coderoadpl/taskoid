import Foundation
import TaskoidAPI
import TaskoidStore

package struct SyncEffects: Sendable {
    let widgetsChanged: @Sendable () async -> Void
    let widgetsInvalidated: @Sendable () async -> Void
    let snapshotCommitted: @Sendable () async -> Void
    let accessRevoked: @Sendable () async -> Void
    let projectionChanged: @Sendable () async -> Void

    package init(
        widgetsChanged: @escaping @Sendable () async -> Void = {},
        widgetsInvalidated: (@Sendable () async -> Void)? = nil,
        snapshotCommitted: @escaping @Sendable () async -> Void = {},
        accessRevoked: @escaping @Sendable () async -> Void = {},
        projectionChanged: @escaping @Sendable () async -> Void = {}
    ) {
        self.widgetsChanged = widgetsChanged
        self.widgetsInvalidated = widgetsInvalidated ?? widgetsChanged
        self.snapshotCommitted = snapshotCommitted
        self.accessRevoked = accessRevoked
        self.projectionChanged = projectionChanged
    }

    package func followed(by next: SyncEffects) -> SyncEffects {
        SyncEffects(
            widgetsChanged: { await widgetsChanged(); await next.widgetsChanged() },
            widgetsInvalidated: { await widgetsInvalidated(); await next.widgetsInvalidated() },
            snapshotCommitted: { await snapshotCommitted(); await next.snapshotCommitted() },
            accessRevoked: { await accessRevoked(); await next.accessRevoked() },
            projectionChanged: { await projectionChanged(); await next.projectionChanged() }
        )
    }
}

package struct SyncReport: Sendable {
    package let cursor: String
    package let receipts: [String: SyncReceipt]
}

package actor SyncEngine {
    private let store: any TaskoidStore
    private let transport: any SyncTransport
    private let clock: SyncClock
    private let access: AccessGuard
    private let effects: SyncEffects
    private let replay: OutboxReplayer
    private enum Mode { case sync, poll, linkRefresh, backgroundRefresh }

    private var running = false
    private var needsSnapshot = false
    private var nextLinkRefresh: ContinuousClock.Instant?

    package init(
        store: any TaskoidStore,
        transport: any SyncTransport,
        clock: SyncClock = .init(),
        activeStore: ActiveStoreKey? = nil,
        effects: SyncEffects = .init()
    ) throws {
        guard store.identity == transport.scope else { throw SyncError.scopeMismatch }
        self.store = store
        self.transport = transport
        self.clock = clock
        self.effects = effects
        access = AccessGuard(store: store, transport: transport, effects: effects, activeStore: activeStore)
        replay = OutboxReplayer(outbox: store.outbox, transport: transport, clock: clock,
                                lease: .init(owner: UUID().uuidString, duration: 90), access: access)
    }

    private var bareVerificationDenials = 0
    package var accessUnconfirmed: Bool { bareVerificationDenials >= 3 }

    private func verifyAccess() async throws -> VerifiedScope {
        do {
            let scope = try await access.verify()
            bareVerificationDenials = 0
            return scope
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            if let error = error as? SyncError, case .httpDenial(let status) = error, status == 401 || status == 403 {
                bareVerificationDenials = min(3, bareVerificationDenials + 1)
            } else if let error = error as? SyncError, error == .network || error == .problem(.unavailable) {
                // A failed connection supplies no new evidence about workspace access.
            } else {
                bareVerificationDenials = 0
            }
            throw error
        }
    }

    nonisolated func endSession() { access.close() }

    @discardableResult
    package func enqueue(
        _ command: SyncCommand, optimisticTask: TaskRecord? = nil, mutationID: UUID = UUID(), replacing reviewed: OutboxRecord? = nil,
        requiringNoPendingTaskWriteFor taskID: String? = nil
    ) async throws -> OutboxRecord {
        let now = try clock.now()
        let entry = try command.entry(createdAt: now, mutationID: mutationID)
        let (record, widgetsChanged, projectionChanged) = try await store.write { transaction in
            try access.checkOpen()
            guard try transaction.meta(.accessRevoked) == nil else { throw SyncError.accessLost }
            if let taskID, try transaction.hasPendingConditionalWrite(id: taskID) {
                throw SyncError.busy
            }
            if let reviewed { try transaction.discard(replaceable: reviewed) }
            let record = try transaction.enqueue(entry)
            guard let optimisticTask, try transaction.meta(.cursorSeq) != nil else { return (record, false, record.kind.isConditionalTaskWrite) }
            try transaction.upsert(optimisticTask)
            try transaction.setMeta(.projectionRevision, UUID().uuidString)
            try transaction.setMeta(.snapshotRequired, "true")
            let timezone = try transaction.meta(.workspaceTimezone) ?? "UTC"
            let visibility = WidgetVisibility(projects: try transaction.projects())
            let completed = try transaction.pendingCompletionIDs()
            let tasks = visibility.tasks(from: try transaction.tasks()).filter { !completed.contains($0.id) }
            let widgets = WidgetRows.tasks(tasks, timezone: timezone)
            var changed = try transaction.rewriteProjectWidgets(WidgetRows.projectTasks(tasks))
            for (kind, rows) in widgets {
                if try transaction.rewriteWidgets(kind, rows: rows) { changed = true }
            }
            return (record, changed, true)
        }
        if widgetsChanged { await effects.widgetsChanged() }
        if projectionChanged { await effects.projectionChanged() }
        return record
    }

    func retryUnsent(_ record: OutboxRecord) async throws {
        guard record.canRetryUnsent else { throw SyncError.invalidCommand }
        // Replacing and enqueueing are one transaction; a stale selection cannot
        // replace a row that was claimed or sent in the meantime.
        try await enqueue(SyncCommand(record), replacing: record)
    }

    package func submit(
        for entityID: String? = nil, replacing reviewed: OutboxRecord? = nil,
        command: @escaping @Sendable (StoreTransaction) throws -> SyncCommand?
    ) async throws {
        let now = try clock.now()
        try await store.write { transaction in
            try access.checkOpen()
            guard try transaction.meta(.accessRevoked) == nil else { throw SyncError.accessLost }
            if let reviewed { try transaction.discard(replaceable: reviewed) }
            if let entityID, try transaction.hasPendingConditionalWrite(id: entityID) { throw SyncError.busy }
            guard let command = try command(transaction) else { return }
            if let reviewed, reviewed.blockReason == "rejected:precondition_failed", try SyncCommand(reviewed).ifMatch == command.ifMatch {
                throw SyncError.superseded
            }
            try transaction.enqueue(command.entry(createdAt: now, mutationID: UUID()))
        }
    }

    private func rememberActor(_ actorID: String?, known: String?) async throws {
        guard let actorID, actorID != known else { return }
        try await store.write { transaction in
            try access.checkOpen()
            try transaction.setMeta(.actorId, actorID)
        }
    }

    package func quickPreview(_ capture: QuickCapture) async throws -> QuickPreview {
        let meta = try await store.meta()
        let epoch = meta[.accessEpoch]
        var phase = AccessGuard.Phase.verification
        do {
            _ = try await verifyAccess()
            try Task.checkCancellation()
            phase = .replay
            let result = try await transport.previewQuick(capture.request(.preview))
            try Task.checkCancellation()
            if meta[.accessRevoked] != nil {
                try await store.write { transaction in
                    try access.checkOpen()
                    guard try transaction.meta(.accessEpoch) == epoch else { throw SyncError.superseded }
                    try transaction.setMeta(.accessRevoked, nil)
                }
            } else {
                let current = try await store.meta()
                guard current[.accessRevoked] == nil else { throw SyncError.accessLost }
                guard current[.accessEpoch] == epoch else { throw SyncError.superseded }
            }
            return result
        } catch let error as SyncError {
            try await access.purgeIfAccessLost(error, phase: phase, expectedEpoch: epoch)
            try Task.checkCancellation()
            throw error
        }
    }

    package func hasPendingQuickCaptures() async throws -> Bool {
        try await store.outbox.entries().contains {
            $0.kind == .quickCapture && [.queued, .attempted, .acknowledged].contains($0.state)
        }
    }

    package func unsyncedChanges() async throws -> UnsyncedChanges {
        try await UnsyncedChanges(entries: store.outbox.entries())
    }

    @discardableResult
    package func sync(portfolio: PortfolioQuery? = nil) async throws -> SyncReport {
        guard let report = try await execute(.sync, portfolio: portfolio) else { throw SyncError.superseded }
        return report
    }

    @discardableResult
    package func poll(portfolio: PortfolioQuery? = nil) async throws -> SyncReport? {
        try await execute(.poll, portfolio: portfolio)
    }

    package func refreshForDeepLink() async throws {
        _ = try await execute(.linkRefresh, portfolio: nil)
    }

    package func isBackgroundRefreshAllowed() async throws -> Bool {
        try access.checkOpen()
        let revoked = try await store.meta()[.accessRevoked] != nil
        try access.checkOpen()
        return !revoked
    }

    package func refreshInBackground() async throws -> Bool {
        try await execute(.backgroundRefresh, portfolio: nil) != nil
    }

    private func execute(_ mode: Mode, portfolio: PortfolioQuery?) async throws -> SyncReport? {
        try Task.checkCancellation()
        guard !running else { throw SyncError.busy }
        if mode == .linkRefresh {
            let now = ContinuousClock.now
            if let nextLinkRefresh, now < nextLinkRefresh { return nil }
            nextLinkRefresh = now.advanced(by: .seconds(30))
        }
        running = true
        defer { running = false }
        let meta = try await store.meta()
        if mode == .backgroundRefresh, meta[.accessRevoked] != nil { return nil }
        try Task.checkCancellation()
        var accessEpoch = meta[.accessEpoch]
        var revision = meta[.projectionRevision]
        var phase = AccessGuard.Phase.verification
        var feedAvailable = !needsSnapshot && mode != .linkRefresh
        do {
            let scope = try await verifyAccess()
            try Task.checkCancellation()
            try await rememberActor(scope.actorID, known: meta[.actorId])
            phase = .read
            var receipts: [String: SyncReceipt] = [:]
            if mode != .linkRefresh {
                let binding = transport.receiptBinding
                let epochs = try await access.acceptVerifiedBinding(binding, previous: meta)
                accessEpoch = epochs.access
                let candidates = try await OutboxReplayer.due(store.outbox.replayCandidates(), now: clock.now())
                let canCheckBackgroundChanges = mode == .backgroundRefresh && revision != nil
                    && accessEpoch == meta[.accessEpoch] && meta[.accessRevoked] == nil
                let canSkipSnapshot = (mode == .poll || canCheckBackgroundChanges) && candidates.isEmpty && !needsSnapshot
                if let cursor = meta[.cursorSeq], mode == .poll || canSkipSnapshot || !candidates.isEmpty {
                    do {
                        try Task.checkCancellation()
                        try access.checkOpen()
                        let changed = try await transport.hasChanges(since: cursor)
                        try Task.checkCancellation()
                        try access.checkOpen()
                        if !changed, canSkipSnapshot, try await !store.outbox.hasAcknowledgedEntries() {
                            let checkedAt = try DateTranscoding().encode(clock.now())
                            try await store.write { [revision, accessEpoch] transaction in
                                try access.checkOpen()
                                guard try transaction.meta(.cursorSeq) == cursor,
                                      try transaction.meta(.projectionRevision) == revision,
                                      try transaction.meta(.accessEpoch) == accessEpoch,
                                      try transaction.meta(.accessRevoked) == nil else { throw SyncError.superseded }
                                try transaction.setMeta(.snapshotAt, checkedAt)
                            }
                            return nil
                        }
                    } catch SyncError.problem(.cursorExpired) {
                        revision = try await resetProjection(expectedCursor: cursor, accessEpoch: accessEpoch, preserveReminders: true)
                    } catch let error as SyncError where ChangeFeed.isUnavailable(error) {
                        feedAvailable = false
                    }
                }
                try Task.checkCancellation()
                try access.checkOpen()
                needsSnapshot = true
                phase = .replay
                receipts = try await replay.replay(candidates, binding: binding, epochs: epochs)
                phase = .read
            }
            if feedAvailable, let feed = transport as? any ChangeFeedTransport, let base = meta[.cursorSeq],
               revision == meta[.projectionRevision], accessEpoch == meta[.accessEpoch], meta[.accessRevoked] == nil,
               meta[.awaitingSnapshotAfterCursorExpiry] == nil, meta[.snapshotRequired] == nil,
               let cursor = try await applyChanges(from: feed, since: base, scope: scope, portfolio: portfolio,
                                                   expectedRevision: revision, accessEpoch: accessEpoch) {
                needsSnapshot = false
                return SyncReport(cursor: cursor, receipts: receipts)
            }
            let cursor = try await refresh(scope: scope, portfolio: portfolio, expectedRevision: revision,
                                           accessEpoch: accessEpoch, reconcileOutbox: mode != .linkRefresh)
            needsSnapshot = false
            return SyncReport(cursor: cursor, receipts: receipts)
        } catch let error as SyncError {
            needsSnapshot = true
            try await access.purgeIfAccessLost(error, phase: phase, expectedEpoch: accessEpoch)
            if phase == .read && AccessGuard.deniesAccess(error) {
                _ = try await Task { [accessEpoch] in
                    try await resetProjection(expectedCursor: meta[.cursorSeq], accessEpoch: accessEpoch, preserveReminders: false)
                }.value
            }
            throw error
        }
    }

    private func resetProjection(expectedCursor: String?, accessEpoch: String?, preserveReminders: Bool) async throws -> String {
        let revision = UUID().uuidString
        try await store.write { transaction in
            try access.checkOpen()
            guard try transaction.meta(.cursorSeq) == expectedCursor,
                  try transaction.meta(.accessEpoch) == accessEpoch else { throw SyncError.superseded }
            try transaction.purgeCachedContent(clearReminderSchedule: false)
            try transaction.setMeta(.projectionRevision, revision)
            if preserveReminders { try transaction.setMeta(.awaitingSnapshotAfterCursorExpiry, "true") }
        }
        await effects.widgetsChanged()
        if !preserveReminders { await effects.projectionChanged() }
        return revision
    }

    private func refresh(
        scope: VerifiedScope, portfolio: PortfolioQuery?, expectedRevision: String?, accessEpoch: String?, reconcileOutbox: Bool
    ) async throws -> String {
        try Task.checkCancellation()
        let acknowledged = reconcileOutbox ? try await settledOutboxIDs() : []
        try Task.checkCancellation()
        try access.checkOpen()
        let snapshot = try await transport.snapshot()
        try Task.checkCancellation()
        try access.checkOpen()
        let overview = try await transport.overview()
        try Task.checkCancellation()
        try access.checkOpen()
        let timeline: SyncPortfolio?
        if let portfolio { timeline = try await transport.portfolio(portfolio) } else { timeline = nil }
        let update = try SnapshotProjection(snapshot: snapshot, overview: overview, portfolio: timeline, query: portfolio,
                                            scope: scope, now: clock.now())
        try Task.checkCancellation()
        let widgetsChanged = try await store.write { transaction in
            try access.checkOpen()
            guard try transaction.meta(.projectionRevision) == expectedRevision,
                  try transaction.meta(.accessEpoch) == accessEpoch else { throw SyncError.superseded }
            try transaction.replaceProjection(update.records, cursorSeq: update.cursor, snapshotAt: update.fetchedAt, clearWidgets: false)
            return try transaction.finishProjection(scope: scope, acknowledged: acknowledged, readModels: update.readModels,
                                                    presentation: update.presentation, projects: update.records.projects,
                                                    tasks: update.records.tasks)
        }
        try await announce(widgetsChanged: widgetsChanged)
        return update.cursor
    }

    private func applyChanges(
        from feed: any ChangeFeedTransport, since base: String, scope: VerifiedScope, portfolio: PortfolioQuery?,
        expectedRevision: String?, accessEpoch: String?
    ) async throws -> String? {
        try Task.checkCancellation()
        let acknowledged = try await settledOutboxIDs()
        let cached = try await store.tasks()
        try Task.checkCancellation()
        try access.checkOpen()
        guard let delta = try await ChangeFeed.pull(feed, since: base, cached: cached) else { return nil }
        try access.checkOpen()
        let overview = try await transport.overview()
        try Task.checkCancellation()
        try access.checkOpen()
        let timeline: SyncPortfolio?
        if let portfolio { timeline = try await transport.portfolio(portfolio) } else { timeline = nil }
        let now = try clock.now()
        let fetchedAt = try DateTranscoding().encode(now)
        let readModels = try SnapshotProjection.readModels(overview: overview, portfolio: timeline, query: portfolio, now: now)
        try Task.checkCancellation()
        let widgetsChanged: Bool
        do {
            widgetsChanged = try await store.write { transaction in
                try access.checkOpen()
                guard try transaction.meta(.projectionRevision) == expectedRevision,
                      try transaction.meta(.accessEpoch) == accessEpoch else { throw SyncError.superseded }
                guard try transaction.meta(.cursorSeq) == delta.base, try transaction.meta(.snapshotRequired) == nil,
                      try transaction.meta(.awaitingSnapshotAfterCursorExpiry) == nil else { throw ChangeFeed.Unsupported() }
                try delta.apply(to: transaction)
                try transaction.setMeta(.cursorSeq, delta.head)
                try transaction.setMeta(.snapshotAt, fetchedAt)
                let projects = try transaction.projects()
                let tasks = try transaction.tasks()
                let presentation = try ProjectionWidgets(projects: projects, tasks: tasks, epics: transaction.epics(),
                                                         overview: overview, timezone: scope.timezone)
                return try transaction.finishProjection(scope: scope, acknowledged: acknowledged, readModels: readModels,
                                                        presentation: presentation, projects: projects, tasks: tasks)
            }
        } catch is ChangeFeed.Unsupported {
            return nil
        }
        try await announce(widgetsChanged: widgetsChanged)
        return delta.head
    }

    private func settledOutboxIDs() async throws -> [Int64] {
        let acknowledged = try await store.outbox.entries().filter { $0.state == .acknowledged }
        store.recordDeliveredComments(acknowledged.deliveredCommentIDs)
        return acknowledged.compactMap(\.id)
    }

    private func announce(widgetsChanged: Bool) async throws {
        try access.checkOpen()
        if widgetsChanged { await effects.widgetsChanged() }
        try access.checkOpen()
        await effects.snapshotCommitted()
    }
}

private extension StoreTransaction {
    func discard(replaceable record: OutboxRecord) throws {
        guard record.isReplaceable, try discardUnsynced(record) else { throw SyncError.superseded }
    }

    func finishProjection(
        scope: VerifiedScope, acknowledged: [Int64], readModels: [ReadModelRecord], presentation: ProjectionWidgets,
        projects: [ProjectRecord], tasks: [TaskRecord]
    ) throws -> Bool {
        try setMeta(.projectionRevision, UUID().uuidString)
        try setMeta(.accessEpoch, UUID().uuidString)
        try setMeta(.workspaceSlug, scope.workspaceSlug)
        let timezoneChanged = try meta(.workspaceTimezone) != scope.timezone
        try setMeta(.workspaceTimezone, scope.timezone)
        try setMeta(.accessRevoked, nil)
        if !acknowledged.isEmpty { try removeAcknowledgedOutbox(ids: acknowledged) }
        for model in readModels { try putReadModel(model) }
        let widgetsChanged = try writeWidgets(presentation, projects: projects, tasks: tasks, timezone: scope.timezone)
        return widgetsChanged || timezoneChanged
    }
}

extension OutboxRecord {
    var canRetryUnsent: Bool {
        state == .blocked && blockReason == "retry_exhausted" && receiptBinding == nil
    }

    var isReplaceable: Bool {
        switch state {
        case .needsReview: true
        case .queued: receiptBinding == nil
        case .blocked: receiptBinding == nil || blockReason?.hasPrefix("rejected:") == true
        case .attempted, .acknowledged: false
        }
    }
}
