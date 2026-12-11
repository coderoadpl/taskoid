import Foundation
import TaskoidAPI
import TaskoidStore

package struct WorkspaceRepository: Sendable {
    private let store: GRDBTaskoidStore
    package let engine: SyncEngine
    package let reads: WorkspaceReads
    private let clock: SyncClock
    private let timezone: String

    package init(
        store: GRDBTaskoidStore, transport: any WorkspaceReadTransport, timezone: String,
        clock: SyncClock = .init(), activeStore: ActiveStoreKey? = nil
    ) throws {
        self.store = store
        self.clock = clock
        self.timezone = timezone
        engine = try SyncEngine(store: store, transport: transport, clock: clock, activeStore: activeStore)
        reads = WorkspaceReads(store: store, transport: transport, activeStore: activeStore)
    }

    package static func live(connection: WorkspaceConnection, sessionID: UUID, appGroup: String) throws -> (PortfolioRepository, Self) {
        let store = try GRDBTaskoidStore.open(location: StoreLocation.resolve(appGroup: appGroup), identity: connection.identity)
        let host = Host.current().localizedName ?? "local"
        let hostSuffix = host.utf8.map { byte in
            (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) || [45, 46, 95].contains(byte) ? byte : 45
        }
        let transport = try HTTPSyncTransport(scope: connection.identity, workspaceSlug: connection.slug, sessionID: sessionID,
                                              host: "taskoid-mac-" + String(decoding: hostSuffix.prefix(243), as: UTF8.self),
                                              receiptBinding: store.installID)
        let activeStore = ActiveStoreKey(suiteName: appGroup)
        return try (PortfolioRepository(store: store, transport: transport, activeStore: activeStore),
                    Self(store: store, transport: transport, timezone: connection.timezone, activeStore: activeStore))
    }

    package func local() async throws -> WorkspaceContents {
        try await WorkspaceContents(store.workspaceProjection())
    }

    package func synchronize(poll: Bool) async throws {
        for attempt in 0...1 {
            do {
                if poll { try await engine.poll() } else { try await engine.sync() }
                return
            } catch SyncError.superseded where attempt == 0 {
                try Task.checkCancellation()
            }
        }
    }

    package func toggle(_ task: WorkspaceTask, replacing item: WorkspacePending? = nil) async throws {
        guard !task.pending else { throw SyncError.busy }
        if let item {
            guard item.isConflict, item.taskID == task.id, item.rejectedETag != task.etag,
                  item.kind == (task.isClosed ? .reopenTask : .completeTask) else { throw SyncError.invalidCommand }
        }
        try await engine.enqueue(task.isClosed ? .reopenTask(id: task.id, ifMatch: task.etag, body: .init()) :
                                  .completeTask(id: task.id, ifMatch: task.etag, body: .init()), replacing: item?.record,
                                 requiringNoPendingTaskWriteFor: task.id)
    }

    package func edit(_ task: WorkspaceTask, change: WorkspaceTaskEdit, replacing item: WorkspacePending? = nil) async throws {
        guard !change.isEmpty else { throw SyncError.invalidCommand }
        guard !task.pending else { throw SyncError.busy }
        if let item {
            guard item.isConflict, item.kind == .updateTask, item.taskID == task.id, let rejectedETag = item.rejectedETag,
                  rejectedETag != task.etag else { throw SyncError.invalidCommand }
        }
        try await engine.enqueue(change.command(for: task), replacing: item?.record, requiringNoPendingTaskWriteFor: task.id)
    }

    package func comment(_ task: WorkspaceTask, body: String) async throws {
        let body = try validatedText(body, maximum: 15_000)
        guard !body.contains("\0") else { throw SyncError.invalidCommand }
        try await engine.enqueue(.addComment(id: task.id, body: .init(body: body)))
    }

    package func capture(_ text: String, projectID: String?, replacing item: WorkspacePending? = nil, plain: Bool = false) async throws {
        let text = try validatedText(text, maximum: plain ? 500 : 2000)
        let command: SyncCommand
        if let item {
            guard item.record.state == .needsReview, case .quickCapture(let original) = try SyncCommand(item.record) else {
                throw SyncError.invalidCommand
            }
            command = plain ? .createTask(.init(title: text)) : .quickCapture(.init(
                text: text, referenceInstant: original.context.referenceInstant, timezone: original.context.timezone,
                locale: original.context.locale, projectId: original.context.projectId))
        } else {
            command = try .quickCapture(.init(text: text, referenceInstant: clock.now(), timezone: timezone,
                                              locale: Locale.current.language.languageCode?.identifier == "pl" ? .pl : .en,
                                              projectId: projectID))
        }
        try await engine.enqueue(command, replacing: item?.record)
    }

    package func discard(_ item: WorkspacePending) async throws {
        guard try await store.write({ try $0.discardUnsynced(item.record) }) else { throw SyncError.superseded }
    }
}

package struct WorkspaceContents: Sendable {
    package let projects: [ProjectRecord]
    package let statuses: [WorkspaceStatus]
    package let confirmedTasks: [WorkspaceTask]
    package let tasks: [WorkspaceTask]
    package let comments: [WorkspaceComment]
    package let pending: [WorkspacePending]
    package let accessEpoch: String?
    package let accessRevoked: Bool
    package let hasSnapshot: Bool

    init(_ snapshot: WorkspaceProjection) throws {
        projects = snapshot.projects
        statuses = try snapshot.statuses.map(WorkspaceStatus.init)
        comments = try snapshot.comments.map(WorkspaceComment.init)
        pending = snapshot.outbox.filter { $0.state != .acknowledged }.map(WorkspacePending.init)
        accessEpoch = snapshot.accessEpoch
        accessRevoked = snapshot.accessRevoked
        hasSnapshot = snapshot.hasSnapshot
        let projects = Set(snapshot.projects.map(\.id))
        let confirmed = try snapshot.tasks.filter { projects.contains($0.projectId) }.map(WorkspaceTask.init)
        confirmedTasks = confirmed
        var optimistic = Dictionary(uniqueKeysWithValues: confirmed.map { ($0.id, $0) })
        for row in snapshot.outbox where row.state == .queued || row.state == .attempted || row.state == .acknowledged {
            switch try? SyncCommand(row) {
            case let .updateTask(id, etag, body):
                guard var task = optimistic[id] else { continue }
                if task.etag == etag { try WorkspaceTaskEdit(body).apply(to: &task, statuses: statuses) }
                task.pending = true
                optimistic[id] = task
            case let .completeTask(id, etag, _), let .reopenTask(id, etag, _):
                guard var task = optimistic[id] else { continue }
                if task.etag == etag {
                    let choices = statuses.filter { $0.projectID == task.projectID && !$0.isArchived }
                    let category = row.kind == .completeTask ? "completed" : "unstarted"
                    let matching = choices.first { $0.category == category }
                    let open = choices.filter { !["completed", "cancelled"].contains($0.category) }
                    let target = matching ?? (row.kind == .reopenTask ? open.first(where: \.isDefault) ?? open.first : nil)
                    task.category = target?.category ?? category
                    task.statusID = target?.id
                }
                task.pending = true
                optimistic[id] = task
            default: break
            }
        }
        tasks = confirmed.compactMap { optimistic[$0.id] }
    }
}

package struct WorkspacePending: Identifiable, Sendable {
    let record: OutboxRecord
    package var id: String { record.clientMutationId }
    package var state: OutboxState { record.state }
    package var kind: OutboxKind { record.kind }
    package var isConflict: Bool { state == .blocked && record.blockReason == "rejected:precondition_failed" }
    package var isRetryable: Bool { state == .queued || state == .attempted }
    package var canDiscard: Bool { state == .blocked || state == .needsReview || state == .queued }
    package var canEditCapture: Bool { state == .needsReview && kind == .quickCapture && rawText != nil }
    package var rawText: String? { record.rawText }

    private var command: SyncCommand? { try? SyncCommand(record) }

    package var taskID: String? { command?.taskID }

    package var rejectedETag: String? {
        switch command {
        case .updateTask(_, let etag, _): etag
        case .completeTask(_, let etag, _), .reopenTask(_, let etag, _): etag
        default: nil
        }
    }

    package var proposedEdit: WorkspaceTaskEdit? {
        guard case .updateTask(_, _, let body) = command else { return nil }
        return try? .init(body)
    }

    package var copyText: String {
        if let rawText { return rawText }
        if case .addComment(_, let body) = command { return body.body }
        return String(decoding: record.payload, as: UTF8.self)
    }

    package var reason: String {
        if isConflict { return "The server has a newer version. Review it before submitting your changes again." }
        switch (state, record.blockReason) {
        case (.needsReview, _): return "The quick-add text needs your review before Taskoid can create the task."
        case (_, "access_lost"): return "Access to this workspace was revoked."
        case (_, "receipt_window_elapsed"): return "The safe retry window expired. Check the server before entering this change again."
        case (_, "receipt_binding_changed"): return "The original connection changed. This write cannot be retried safely."
        case (_, "rejected:forbidden"), (_, "rejected:insufficient_scope"): return "The server did not permit this change."
        case (_, "rejected:not_found"): return "The task or project is no longer available."
        case (_, "rejected:validation"): return "The server did not accept these fields."
        case (.blocked, _): return "The server rejected this change. Check the current task before trying again."
        case (.attempted, _): return "Sending or waiting for the original attempt to finish."
        default: return record.attempts > 0 ? "Waiting to retry the original request." : "Waiting to sync."
        }
    }
}
