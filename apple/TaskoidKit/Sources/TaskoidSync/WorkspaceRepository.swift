import Foundation
import Synchronization
import TaskoidAPI
import TaskoidStore

package struct WorkspaceRepository: Sendable {
    private let store: GRDBTaskoidStore
    package let engine: SyncEngine
    package let reads: WorkspaceReads
    private let clock: SyncClock
    private let timezone: String
    let effects: SyncEffects
    private let activeStore: ActiveStoreKey?
    private var widgetBinding: WidgetStoreBinding?

    package init(
        store: GRDBTaskoidStore, transport: any WorkspaceReadTransport, timezone: String,
        clock: SyncClock = .init(), activeStore: ActiveStoreKey? = nil, effects: SyncEffects = .init()
    ) throws {
        self.store = store
        self.clock = clock
        self.timezone = timezone
        self.effects = effects
        self.activeStore = activeStore
        engine = try SyncEngine(store: store, transport: transport, clock: clock, activeStore: activeStore, effects: effects)
        reads = WorkspaceReads(store: store, transport: transport, activeStore: activeStore, effects: effects)
    }

    package var installID: String { store.installID }

    package struct OpenedStore: Sendable {
        package let store: GRDBTaskoidStore
        let location: StoreLocation
        let attributionHost: String
    }

    @concurrent
    package static func openStore(connection: WorkspaceConnection, appGroup: String?) async throws -> OpenedStore {
        let location = try appGroup.map { try StoreLocation.resolve(appGroup: $0) } ?? StoreLocation.local()
        #if os(iOS)
        let legacy = location.widgetsAvailable ? try StoreLocation.local() : nil
        #else
        let legacy: StoreLocation? = nil
        #endif
        let store = try await GRDBTaskoidStore.openInBackground(location: location, identity: connection.identity, migratingFrom: legacy)
        #if os(macOS)
        let host = Host.current().localizedName ?? "local"
        let hostSuffix = host.utf8.map { byte in
            (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) || [45, 46, 95].contains(byte) ? byte : 45
        }
        let attributionHost = "taskoid-mac-" + String(decoding: hostSuffix.prefix(243), as: UTF8.self)
        #else
        let attributionHost = "taskoid-ios-" + store.installID.prefix(8)
        #endif
        return OpenedStore(store: store, location: location, attributionHost: attributionHost)
    }

    package static func live(opened: OpenedStore, connection: WorkspaceConnection, sessionID: UUID, appGroup: String?,
                             effects: SyncEffects = .init(), makeEffects: (GRDBTaskoidStore) -> SyncEffects = { _ in .init() },
                             widgetsInvalidated: (@Sendable () async -> Void)? = nil,
                             credentials: ConnectionCredentials = .live(),
                             widgetsChanged: @escaping @Sendable () async -> Void) throws -> (PortfolioRepository, Self) {
        let (store, location, attributionHost) = (opened.store, opened.location, opened.attributionHost)
        let transport = try HTTPSyncTransport(scope: connection.identity, workspaceSlug: connection.slug, sessionID: sessionID,
                                              host: attributionHost,
                                              receiptBinding: store.installID,
                                              authorizer: credentials.authorizer(for: connection))
        let activeStore = location.widgetsAvailable ? appGroup.map(ActiveStoreKey.init(suiteName:)) : nil
        let binding = activeStore.map { WidgetStoreBinding(activeStore: $0, key: connection.identity.key, notify: widgetsChanged) }
        let liveEffects = effects.followed(by: makeEffects(store)).followed(by: SyncEffects(
            widgetsChanged: widgetsChanged, widgetsInvalidated: widgetsInvalidated, snapshotCommitted: {
                if binding?.publish() == true { await widgetsChanged() }
            }
        ))
        let portfolio = try PortfolioRepository(store: store, transport: transport, activeStore: activeStore, effects: liveEffects)
        var workspace = try Self(store: store, transport: transport, timezone: connection.timezone, activeStore: activeStore, effects: liveEffects)
        workspace.widgetBinding = binding
        return (portfolio, workspace)
    }

    package func selectWidgets() { widgetBinding?.select() }

    package func deselectWidgets() { widgetBinding?.deselect() }

    package func endSession() {
        deselectWidgets()
        engine.endSession()
        reads.endSession()
    }

    package func purgeForSignOut() async throws {
        endSession()
        if activeStore?.current == store.identity.key { activeStore?.clear() }
        do {
            try await store.write { transaction in
                try transaction.purgeCachedContent()
                try transaction.removeAcknowledgedOutbox()
                try transaction.setMeta(.receiptBinding, nil)
                try transaction.setMeta(.workspaceSlug, nil)
                try transaction.setMeta(.workspaceTimezone, nil)
                try transaction.setMeta(.actorId, nil)
                try transaction.startSession()
                try transaction.setMeta(.projectionRevision, UUID().uuidString)
            }
        } catch {
            await effects.widgetsInvalidated()
            throw error
        }
        await effects.widgetsInvalidated()
    }

    package func createLinkedTask(title: String, projectID: String?, due: WorkspaceDue?) async throws {
        let dueField: Components.Schemas.TasksCreateRequest.DuePayload? = switch due {
        case .date(let date): .case1(.init(kind: .date, date: date))
        case .instant(let date, let timezone): .case2(.init(kind: .instant, at: date, tz: timezone))
        case nil: nil
        }
        try await engine.enqueue(.createTask(.init(title: validatedText(title, maximum: 500), projectId: projectID, due: dueField)))
    }

    package func createSubtask(of parent: WorkspaceTask, title: String) async throws {
        try await engine.enqueue(.createTask(.init(title: validatedText(title, maximum: 500), parentId: parent.id,
                                                   projectId: parent.projectID)))
    }

    package func local() async throws -> WorkspaceContents {
        let projection = try await store.workspaceProjection()
        return try WorkspaceContents(projection, deliveredComments: store.deliveredCommentIDs)
    }

    package func isActiveWidgetStore(_ key: String) -> Bool {
        store.identity.key.rawValue == key && activeStore?.current == store.identity.key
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
        guard let command = try change.command(for: task) else { return try await settle(task, discarding: item) }
        try await engine.enqueue(command, replacing: item?.record, requiringNoPendingTaskWriteFor: task.id)
    }

    private func settle(_ task: WorkspaceTask, discarding item: WorkspacePending?) async throws {
        if let item { return try await discard(item, whileCurrent: task) }
        guard try await local().tasks.contains(task) else { throw SyncError.superseded }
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
            guard item.canEditCapture, case .quickCapture(let original) = try SyncCommand(item.record) else {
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

    package func retry(_ item: WorkspacePending) async throws {
        try await engine.retryUnsent(item.record)
    }

    package func discard(_ item: WorkspacePending, whileCurrent task: WorkspaceTask? = nil) async throws {
        let widgetsChanged = try await store.write { transaction in
            if let task, try !WorkspaceContents(transaction.workspaceProjection()).tasks.contains(task) { throw SyncError.superseded }
            guard try transaction.discardUnsynced(item.record) else { throw SyncError.superseded }
            guard item.kind == .completeTask else { return false }
            try transaction.setMeta(.projectionRevision, UUID().uuidString)
            return try transaction.rebuildTaskWidgets()
        }
        if widgetsChanged { await effects.widgetsChanged() }
        if item.kind.isConditionalTaskWrite { await effects.projectionChanged() }
    }
}

private final class WidgetStoreBinding: Sendable {
    private let selected = Mutex(false)
    private let activeStore: ActiveStoreKey
    private let key: StoreKey
    private let notify: @Sendable () async -> Void

    init(activeStore: ActiveStoreKey, key: StoreKey, notify: @escaping @Sendable () async -> Void) {
        self.activeStore = activeStore
        self.key = key
        self.notify = notify
    }

    func select() {
        selected.withLock { $0 = true }
        if publish() { Task { await notify() } }
    }

    func deselect() { selected.withLock { $0 = false } }

    func publish() -> Bool {
        selected.withLock { isSelected in
            guard isSelected, activeStore.current != key else { return false }
            activeStore.activate(key)
            return true
        }
    }
}

package struct WorkspaceContents: Sendable {
    package let projects: [ProjectRecord]
    package let statuses: [WorkspaceStatus]
    package let sections: [WorkspaceSection]
    package let labels: [WorkspaceLabel]
    package let epics: [WorkspaceEpic]
    package let confirmedEpics: [WorkspaceEpic]
    package let catalog: [WorkspaceProject]
    package let confirmedCatalog: [WorkspaceProject]
    package let unsentProjects: [WorkspaceUnsentItem]
    package let unsentEpics: [WorkspaceUnsentItem]
    package let confirmedTasks: [WorkspaceTask]
    package let tasks: [WorkspaceTask]
    package let unsentTasks: [WorkspaceUnsentTask]
    package let comments: [WorkspaceComment]
    package let pending: [WorkspacePending]
    package let accessEpoch: String?
    package let accessRevoked: Bool
    package let snapshotAt: Date?
    package let hasSnapshot: Bool

    package func normalProject(forTaskID id: String) -> ProjectRecord? {
        guard !accessRevoked, let task = confirmedTasks.first(where: { $0.id == id }),
              tasks.contains(where: { $0.id == id && $0.projectID == task.projectID }),
              let project = projects.first(where: { $0.id == task.projectID }),
              WidgetVisibility(projects: [project]).projectIDs.contains(project.id) else { return nil }
        return project
    }

    package func pendingWrite(_ kinds: Set<OutboxKind>, for entityID: String) -> WorkspacePending? {
        pending.last { kinds.contains($0.kind) && $0.entityID == entityID }
    }

    package func openRootTasks(inEpic id: String) -> [WorkspaceTask] {
        tasks.filter { $0.epicID == id && $0.parentID == nil && !$0.isClosed }
    }

    package func subject(of item: WorkspacePending) -> String? {
        if let body = item.proposedCommentBody { return body }
        guard let id = item.entityID else { return nil }
        if let project = confirmedCatalog.first(where: { $0.id == id }) { return "\(project.key) · \(project.name)" }
        if let epic = confirmedEpics.first(where: { $0.id == id }) { return "\(epic.ref) · \(epic.name)" }
        return comments.first { $0.id == id }?.body
    }

    package func project(matching reference: String, includeArchived: Bool = false) -> ProjectRecord? {
        struct Fields: Decodable { let key: String }
        return projects.first { project in
            (includeArchived || project.archivedAt == nil) &&
                (project.id == reference || (try? WireJSON.decode(Fields.self, from: project.json).key) == reference)
        }
    }

    init(_ snapshot: WorkspaceProjection, deliveredComments: [String: String] = [:]) throws {
        let overlay = try CatalogOverlay(projects: snapshot.projects, epics: snapshot.epics, outbox: snapshot.outbox)
        projects = overlay.projects
        statuses = try snapshot.statuses.map(WorkspaceStatus.init)
        sections = try snapshot.sections.map(WorkspaceSection.init)
        labels = snapshot.labels.map(WorkspaceLabel.init)
        confirmedEpics = try snapshot.epics.map(WorkspaceEpic.init)
        epics = try overlay.epics.map {
            var epic = try WorkspaceEpic($0)
            epic.pending = overlay.pendingIDs.contains(epic.id)
            return epic
        }
        confirmedCatalog = try snapshot.projects.map(WorkspaceProject.init)
        catalog = try overlay.projects.map {
            var project = try WorkspaceProject($0)
            project.pending = overlay.pendingIDs.contains(project.id)
            return project
        }
        let knownProjects = Set(snapshot.projects.map(\.id))
        let knownEpics = Set(snapshot.epics.map(\.id))
        let creations = snapshot.accessRevoked ? [] : snapshot.outbox.filter { row in
            guard let receipt = row.receipt else { return true }
            return !(receipt.projectID.map(knownProjects.contains) ?? false) && !(receipt.epicID.map(knownEpics.contains) ?? false)
        }
        unsentProjects = creations.filter { $0.kind == .createProject }.compactMap(WorkspaceUnsentItem.init)
        unsentEpics = creations.filter { $0.kind == .createEpic }.compactMap(WorkspaceUnsentItem.init)
        pending = snapshot.outbox.filter { $0.state != .acknowledged }.map(WorkspacePending.init(record:))
        accessEpoch = snapshot.accessEpoch
        accessRevoked = snapshot.accessRevoked
        snapshotAt = snapshot.snapshotAt.flatMap { try? DateTranscoding().decode($0) }
        hasSnapshot = snapshot.hasSnapshot
        let projects = Set(snapshot.projects.map(\.id))
        let confirmed = try snapshot.tasks.filter { projects.contains($0.projectId) }.map(WorkspaceTask.init)
        confirmedTasks = confirmed
        let visible = Set(confirmed.map(\.id))
        let commentIDs = deliveredComments.merging(snapshot.outbox.deliveredCommentIDs) { $1 }
        let mutationIDs = Dictionary(commentIDs.map { ($0.value, $0.key) }) { $1 }
        let confirmedComments = try snapshot.comments.map { try WorkspaceComment($0, clientMutationID: mutationIDs[$0.id]) }
        comments = WorkspaceComment.applying(snapshot.outbox, to: confirmedComments, actorID: snapshot.actorID) + Self.unconfirmedComments(in: snapshot.outbox, confirmed: confirmedComments)
            .filter { visible.contains($0.taskID) }
        unsentTasks = snapshot.accessRevoked ? [] :
            Self.unsentTasks(in: snapshot.outbox, projects: snapshot.projects, serverTaskIDs: Set(snapshot.tasks.map(\.id)))
        tasks = try Self.applyingPendingWrites(snapshot.outbox, to: confirmed, statuses: statuses)
    }

    private static func unconfirmedComments(in outbox: [OutboxRecord], confirmed: [WorkspaceComment]) -> [WorkspaceComment] {
        let confirmedIDs = Set(confirmed.map(\.id))
        return outbox.compactMap { row in
            if let sentID = row.receipt?.commentID, confirmedIDs.contains(sentID) { return nil }
            return WorkspaceComment(row)
        }
    }

    static func unsentTasks(in outbox: [OutboxRecord], projects: [ProjectRecord],
                            serverTaskIDs: Set<String>) -> [WorkspaceUnsentTask] {
        let open = projects.filter { $0.archivedAt == nil }
        let openIDs = Set(open.map(\.id))
        let inboxID = open.first(where: \.isInbox)?.id
        return outbox.compactMap { row in
            if let createdID = row.receipt?.taskID, serverTaskIDs.contains(createdID) { return nil }
            return WorkspaceUnsentTask(row, openProjectIDs: openIDs, inboxProjectID: inboxID)
        }
    }

    static func applyingPendingWrites(_ outbox: [OutboxRecord], to confirmed: [WorkspaceTask],
                                      statuses: [WorkspaceStatus]) throws -> [WorkspaceTask] {
        var optimistic = Dictionary(uniqueKeysWithValues: confirmed.map { ($0.id, $0) })
        for row in outbox where row.isInFlight {
            switch try? SyncCommand(row) {
            case let .updateTask(id, etag, body):
                guard var task = optimistic[id] else { continue }
                let before = task
                if task.etag == etag { try WorkspaceTaskEdit(body).apply(to: &task, statuses: statuses) }
                task.pending = true
                optimistic[id] = task
                guard task.projectID != before.projectID || task.epicID != before.epicID else { continue }
                for child in descendants(of: id, in: optimistic) {
                    var child = child
                    if child.projectID != task.projectID { child.move(to: task.projectID, statuses: statuses) }
                    child.epicID = task.epicID
                    child.pending = true
                    optimistic[child.id] = child
                }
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
            case let .transitionEpic(id, _, transition) where transition.openTasks == .detach:
                for task in optimistic.values where task.epicID == id && task.parentID == nil && !task.isClosed {
                    for var member in [task] + descendants(of: task.id, in: optimistic) {
                        member.epicID = nil
                        member.pending = true
                        optimistic[member.id] = member
                    }
                }
            default: break
            }
        }
        return confirmed.compactMap { optimistic[$0.id] }
    }

    private static func descendants(of id: String, in tasks: [String: WorkspaceTask]) -> [WorkspaceTask] {
        let children = Dictionary(grouping: tasks.values.filter { $0.parentID != nil }) { $0.parentID }
        var found: [String: WorkspaceTask] = [:]
        var queue = [id]
        while let parent = queue.popLast() {
            for child in children[parent] ?? [] where child.id != id && found[child.id] == nil {
                found[child.id] = child
                queue.append(child.id)
            }
        }
        return Array(found.values)
    }
}

private extension OutboxRecord {
    var receipt: SyncReceipt? {
        guard state == .acknowledged, let ackResult else { return nil }
        return try? WireJSON.decode(SyncReceipt.self, from: ackResult)
    }
}

extension [OutboxRecord] {
    var deliveredCommentIDs: [String: String] {
        reduce(into: [:]) { $0[$1.clientMutationId] = $1.receipt?.commentID }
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
    package var canRetryUnsent: Bool { record.canRetryUnsent }
    package var canEditCapture: Bool { (state == .needsReview || canRetryUnsent) && kind == .quickCapture && rawText != nil }
    package var rawText: String? { record.rawText }

    private var command: SyncCommand? { try? SyncCommand(record) }

    package var taskID: String? { command?.taskID }

    package var ifMatch: String? { command?.ifMatch }

    package var rejectedETag: String? { ifMatch }

    package var canReplace: Bool { record.isReplaceable }

    package var entityID: String? {
        switch command {
        case .updateComment(let id, _, _), .deleteComment(let id, _), .updateProject(let id, _, _), .updateEpic(let id, _, _),
             .transitionEpic(let id, _, _): id
        default: nil
        }
    }

    package var proposedCommentBody: String? {
        switch command {
        case .addComment(_, let body): body.body
        case .updateComment(_, _, let body): body.body
        default: nil
        }
    }

    package func projectDraft(over project: WorkspaceProject?) -> ProjectDraft? {
        switch command {
        case .createProject(let body): return ProjectDraft(body)
        case .updateProject(_, _, let body):
            guard var draft = project.map({ ProjectDraft($0) }) else { return nil }
            return (try? draft.apply(body)).map { draft }
        default: return nil
        }
    }

    package func epicDraft(over epic: WorkspaceEpic?) -> EpicDraft? {
        switch command {
        case .createEpic(let body): return EpicDraft(body)
        case .updateEpic(_, _, let body):
            guard var draft = epic.map({ EpicDraft($0) }) else { return nil }
            return (try? draft.apply(body)).map { draft }
        default: return nil
        }
    }

    package var proposedEdit: WorkspaceTaskEdit? {
        guard case .updateTask(_, _, let body) = command else { return nil }
        return try? .init(body)
    }

    package var createdTitle: String? {
        switch command {
        case .createTask(let body): body.title
        case .createProject(let body): body.name
        case .createEpic(let body): body.name
        default: nil
        }
    }

    package var copyText: String { copyText(bundle: .main) }

    package func copyText(bundle: Bundle) -> String {
        if let rawText { return rawText }
        if let createdTitle { return createdTitle }
        if let proposedCommentBody { return proposedCommentBody }
        if let text = command?.readableUpdate(bundle: bundle) { return text }
        return String(decoding: record.payload, as: UTF8.self)
    }

    package var reason: String {
        if isConflict { return String(localized: "The server has a newer version. Review it before submitting your changes again.") }
        switch (state, record.blockReason) {
        case (.needsReview, _): return String(localized: "The quick-add text needs your review before Taskoid can create the task.")
        case (_, "access_lost"): return String(localized: "Access to this workspace was revoked.")
        case (_, "receipt_window_elapsed"): return String(localized: "The safe retry window expired. Check the server before entering this change again.")
        case (_, "receipt_binding_changed"): return String(localized: "The original connection changed. This write cannot be retried safely.")
        case (_, "rejected:forbidden"), (_, "rejected:insufficient_scope"): return String(localized: "The server did not permit this change.")
        case (_, "rejected:not_found"): return String(localized: "The task or project is no longer available.")
        case (_, "rejected:conflict") where kind == .createProject || kind == .updateProject:
            return String(localized: "Another project already uses this key, or this parent project cannot be used.")
        case (_, "rejected:conflict") where kind == .transitionEpic:
            return String(localized: "The epic still has open tasks. Choose what happens to them and try again.")
        case (_, "rejected:validation"): return String(localized: "The server did not accept these fields.")
        case (_, "retry_exhausted") where canRetryUnsent:
            return String(localized: "Taskoid could not prepare this change. It has not been sent. Retry it or edit the quick-add text.")
        case (_, "retry_exhausted"): return String(localized: "The server kept failing to apply this change. Check the current task before entering it again.")
        case (.blocked, _): return String(localized: "The server rejected this change. Check the current task before trying again.")
        case (.attempted, _): return String(localized: "Sending or waiting for the original attempt to finish.")
        default: return record.attempts > 0 ? String(localized: "Waiting to retry the original request.") : String(localized: "Waiting to sync.")
        }
    }
}
