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
            if let taskID, try transaction.hasPendingConditionalTaskWrite(id: taskID) {
                throw SyncError.busy
            }
            if let reviewed {
                guard reviewed.state == .needsReview || reviewed.blockReason == "rejected:precondition_failed",
                      try transaction.discardUnsynced(reviewed) else { throw SyncError.superseded }
            }
            let record = try transaction.enqueue(entry)
            guard let optimisticTask, try transaction.meta(.cursorSeq) != nil else { return (record, false, record.kind.isConditionalTaskWrite) }
            try transaction.upsert(optimisticTask)
            try transaction.setMeta(.projectionRevision, UUID().uuidString)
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

    package func quickPreview(_ capture: QuickCapture) async throws -> QuickPreview {
        let meta = try await store.meta()
        let epoch = meta[.accessEpoch]
        var phase = AccessGuard.Phase.verification
        do {
            _ = try await access.verify()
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
        do {
            let scope = try await access.verify()
            try Task.checkCancellation()
            phase = .read
            var receipts: [String: SyncReceipt] = [:]
            if mode != .linkRefresh {
                let binding = transport.receiptBinding
                accessEpoch = try await access.acceptVerifiedBinding(binding, previous: meta)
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
                        if !changed, canSkipSnapshot, try await !store.outbox.hasAcknowledgedEntries() { return nil }
                    } catch SyncError.problem(.cursorExpired) {
                        revision = try await resetProjection(expectedCursor: cursor, accessEpoch: accessEpoch, preserveReminders: true)
                    }
                }
                try Task.checkCancellation()
                try access.checkOpen()
                needsSnapshot = true
                phase = .replay
                receipts = try await replay.replay(candidates, binding: binding, accessEpoch: accessEpoch)
                phase = .read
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
        let acknowledged = reconcileOutbox ? try await store.outbox.entries().filter { $0.state == .acknowledged }.compactMap(\.id) : []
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
            try transaction.setMeta(.projectionRevision, UUID().uuidString)
            try transaction.setMeta(.accessEpoch, UUID().uuidString)
            try transaction.setMeta(.workspaceSlug, scope.workspaceSlug)
            let timezoneChanged = try transaction.meta(.workspaceTimezone) != scope.timezone
            try transaction.setMeta(.workspaceTimezone, scope.timezone)
            try transaction.setMeta(.accessRevoked, nil)
            if !acknowledged.isEmpty { try transaction.removeAcknowledgedOutbox(ids: acknowledged) }
            for model in update.readModels { try transaction.putReadModel(model) }
            let completed = try transaction.pendingCompletionIDs()
            let tasks = WidgetVisibility(projects: update.records.projects).tasks(from: update.records.tasks)
                .filter { !completed.contains($0.id) }
            let widgets = completed.isEmpty ? update.widgets : update.widgets.merging(
                WidgetRows.tasks(tasks, timezone: scope.timezone), uniquingKeysWith: { _, current in current }
            )
            let projectWidgets = completed.isEmpty ? update.projectWidgets : WidgetRows.projectTasks(tasks)
            var widgetsChanged = try transaction.rewriteProjectWidgets(projectWidgets)
            if try transaction.rewriteProjectCatalog(update.projectCatalog) { widgetsChanged = true }
            for kind in WidgetKind.allCases {
                let rows = widgets[kind] ?? []
                let visible = kind == .needsDecision ? rows.filter { !completed.contains($0.entityId) } : rows
                if try transaction.rewriteWidgets(kind, rows: visible) { widgetsChanged = true }
            }
            return widgetsChanged || timezoneChanged
        }
        try access.checkOpen()
        if widgetsChanged { await effects.widgetsChanged() }
        try access.checkOpen()
        await effects.snapshotCommitted()
        return update.cursor
    }
}
