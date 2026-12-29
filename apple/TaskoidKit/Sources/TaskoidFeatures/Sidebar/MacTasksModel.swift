import Foundation
import Observation
import TaskoidStore
import TaskoidSync
import TaskoidSystem

@MainActor
@Observable
public final class MacTasksModel {
    enum Sheet: Identifiable {
        case palette, search, quickAdd(WorkspacePending?), task(String, WorkspacePending?), schedule(String), workLog(String), unsynced
        case project(id: String?, parentID: String? = nil, review: WorkspacePending? = nil)
        case epic(id: String?, review: WorkspacePending? = nil)

        var id: String {
            switch self {
            case .palette: "palette"
            case .search: "search"
            case .quickAdd(let review): "quick-add-\(review?.id ?? "new")"
            case .task(let id, let review): "task-\(id)-\(review?.id ?? "detail")"
            case .schedule(let id): "schedule-\(id)"
            case .workLog(let id): "worklog-\(id)"
            case .unsynced: "unsynced"
            case let .project(id, parentID, review): "project-\(id ?? "new")-\(parentID ?? "root")-\(review?.id ?? "form")"
            case let .epic(id, review): "epic-\(id ?? "new")-\(review?.id ?? "form")"
            }
        }
    }

    public var destination: WorkspaceDestination = .portfolio {
        didSet { if destination != oldValue { selectedTaskID = nil; filter = .all } }
    }
    public var showsSheet: Bool { sheet != nil }
    public var unsyncedCount: Int { pendings.count }
    public var canSearch: Bool { contents?.hasSnapshot == true && contents?.accessRevoked == false }

    public func dismissSheet() { sheet = nil }
    public var title: String {
        if case .project(let id) = destination { return contents?.projects.first { $0.id == id }?.name ?? String(localized: "Project") }
        return destination.title
    }

    private(set) var contents: WorkspaceContents? {
        didSet { contentsRevision &+= 1 }
    }
    private(set) var overview: WorkspaceOverview?
    private(set) var overviewError: String?
    private(set) var connectionMessage: String?
    public private(set) var accessUnconfirmed = false
    public var accessConfirmationMessage: String? { accessUnconfirmed ? connectionMessage : nil }
    private(set) var writing = false
    private(set) var syncing = false
    var actionError: String?
    var sheet: Sheet? {
        didSet { if oldValue?.id != sheet?.id { actionError = nil } }
    }
    var selectedTaskID: String?
    var filter = ProjectList.Filter.all
    var board = false

    private struct DerivedKey: Equatable {
        let revision: Int
        let destination: WorkspaceDestination
        let filter: ProjectList.Filter
        let today: TimelineDay
    }

    @ObservationIgnored private(set) var contentsRevision = 0
    @ObservationIgnored private var groupsCache: (key: DerivedKey, groups: [TaskGroup])?
    @ObservationIgnored private var selectedCache: (key: DerivedKey, id: String, task: WorkspaceTask?)?
    @ObservationIgnored private var statusCache: (revision: Int, index: [String: WorkspaceStatus])?

    let timezone: TimeZone
    let repository: WorkspaceRepository
    private let now: @Sendable () -> Date
    private let onRevoked: @MainActor () -> Void
    private let syncActivity: SyncActivity
    private let busyRetryDelay: Duration
    private var reloadID = UUID()
    @ObservationIgnored private var activeReload: Task<Bool, Never>?
    @ObservationIgnored var onWaitForRunningSync: (@MainActor () -> Void)?
    @ObservationIgnored var onWaitForSupersedingReload: (@MainActor () -> Void)?
    @ObservationIgnored var readLocal: (@MainActor () async throws -> WorkspaceContents)?
    private(set) var needsSync = false
    private var stopped = false
    @ObservationIgnored private var syncTask: Task<Void, Never>?
    @ObservationIgnored private var backgroundRefreshTask: Task<Bool, any Error>?
    @ObservationIgnored private var mutationTail: Task<Bool, Never>?
    @ObservationIgnored private var queuedMutationCount = 0

    let reminders: ReminderScheduler?

    init(repository: WorkspaceRepository, timezone: String, now: @escaping @Sendable () -> Date = { .now },
         reminders: ReminderScheduler? = nil, syncActivity: SyncActivity = .none, busyRetryDelay: Duration = .milliseconds(500),
         onRevoked: @escaping @MainActor () -> Void = {}) {
        self.repository = repository
        self.timezone = TimeZone(identifier: timezone) ?? .gmt
        self.now = now
        self.reminders = reminders
        self.syncActivity = syncActivity
        self.busyRetryDelay = busyRetryDelay
        self.onRevoked = onRevoked
    }

    var pendings: [WorkspacePending] { contents?.pending ?? [] }
    var conflict: WorkspacePending? { pendings.first { $0.isConflict } }
    var activeProjects: [WorkspaceProject] {
        (contents?.catalog ?? []).filter { !$0.isArchived && !$0.isInbox }
    }
    var projectKeys: Set<String> { Set((contents?.catalog ?? []).map(\.key)) }

    var taskGroups: [TaskGroup] {
        guard let contents else { return [] }
        let days = TaskDays(now: now(), timezone: timezone)
        let key = DerivedKey(revision: contentsRevision, destination: destination, filter: filter, today: days.today)
        if let cached = groupsCache, cached.key == key { return cached.groups }
        let groups = groups(in: contents, days: days)
        groupsCache = (key, groups)
        return groups
    }

    var selectedTask: WorkspaceTask? {
        let groups = taskGroups
        guard let selectedTaskID, !groups.isEmpty, let key = groupsCache?.key else { return nil }
        if let cached = selectedCache, cached.key == key, cached.id == selectedTaskID { return cached.task }
        let task = groups.lazy.flatMap(\.tasks).first { $0.id == selectedTaskID }
        selectedCache = (key, selectedTaskID, task)
        return task
    }

    var statusByID: [String: WorkspaceStatus] {
        let statuses = contents?.statuses ?? []
        if let cached = statusCache, cached.revision == contentsRevision { return cached.index }
        let index = Dictionary(uniqueKeysWithValues: statuses.map { ($0.id, $0) })
        statusCache = (contentsRevision, index)
        return index
    }

    private func groups(in contents: WorkspaceContents, days: TaskDays) -> [TaskGroup] {
        switch destination {
        case .inbox: return Inbox.groups(in: contents)
        case .today: return Today.groups(in: contents, days: days)
        case .upcoming: return Upcoming.groups(in: contents, days: days)
        case .project(let id):
            let tasks = ProjectList.tasks(in: contents, projectID: id, filter: filter)
            let unsent = ProjectList.unsentTasks(in: contents, projectID: id, filter: filter)
            return tasks.isEmpty && unsent.isEmpty ? [] : [.init(id: id, title: title, tasks: tasks, unsent: unsent)]
        default: return []
        }
    }

    func task(_ id: String) -> WorkspaceTask? { contents?.tasks.first { $0.id == id } }
    func searchTasks(_ query: String) async -> [WorkspaceTask] {
        guard canSearch, let contents else { return [] }
        return await TaskSearch.tasks(matching: query, in: contents)
    }

    func confirmedProject(_ id: String?) -> WorkspaceProject? { contents?.confirmedCatalog.first { $0.id == id } }
    func confirmedEpic(_ id: String?) -> WorkspaceEpic? { contents?.confirmedEpics.first { $0.id == id } }
    func write(_ kinds: Set<OutboxKind>, for id: String) -> WorkspacePending? { contents?.pendingWrite(kinds, for: id) }

    func serverTask(_ id: String) -> WorkspaceTask? { contents?.confirmedTasks.first { $0.id == id } }
    func statuses(for projectID: String) -> [WorkspaceStatus] {
        (contents?.statuses ?? []).filter { $0.projectID == projectID && !$0.isArchived }
    }

    @discardableResult
    public func dispatch(_ action: WorkspaceAction) -> Bool {
        switch action {
        case .navigate(let target): destination = target
        case .quickAdd:
            guard contents?.accessRevoked != true else { return false }
            sheet = .quickAdd(nil)
        case .palette: sheet = .palette
        case .search:
            guard canSearch else { return false }
            sheet = .search
        case .unsynced: sheet = .unsynced
        case .previous, .next:
            let rows = taskGroups.flatMap(\.tasks)
            guard !rows.isEmpty else { return false }
            let offset = action == .next ? 1 : -1
            let index = rows.firstIndex { $0.id == selectedTaskID }.map { max(0, min(rows.count - 1, $0 + offset)) }
            selectedTaskID = rows[index ?? (offset > 0 ? 0 : rows.count - 1)].id
        case .toggleComplete:
            guard let task = selectedTask else { return false }
            return toggle(task.id)
        case .edit:
            guard let task = selectedTask else { return false }
            inspect(task.id)
        case .task(let id):
            guard canSearch, serverTask(id) != nil else { return false }
            inspect(id)
        }
        return true
    }

    func openDeepLink(_ link: DeepLink, portfolio: PortfolioModel) async throws {
        switch link {
        case .view(let view):
            destination = WorkspaceDestination(view)
            sheet = nil
        case .task(let reference):
            let task = try await linkedItem { contents in
                contents?.confirmedTasks.first { $0.id == reference || $0.ref == reference }
            }
            if let project = contents?.project(matching: task.projectID) {
                destination = project.isInbox ? .inbox : .project(project.id)
            }
            inspect(task.id)
        case .scopedTask(let id, let storeKey):
            guard repository.isActiveWidgetStore(storeKey), await reload(),
                  repository.isActiveWidgetStore(storeKey), let project = contents?.normalProject(forTaskID: id) else {
                throw DeepLinkRouter.NavigationError.unavailable
            }
            try Task.checkCancellation()
            destination = project.isInbox ? .inbox : .project(project.id)
            inspect(id)
        case .project(let reference):
            let project = try await linkedItem { $0?.project(matching: reference) }
            destination = project.isInbox ? .inbox : .project(project.id)
            sheet = nil
        case .epic(let id):
            try await portfolio.requireEpic(id)
            try Task.checkCancellation()
            destination = .portfolio
            sheet = nil
            portfolio.selectEpic(id)
        case .workLog(let id):
            guard contents?.accessRevoked != true else { throw DeepLinkRouter.NavigationError.unavailable }
            sheet = .workLog(id)
        case .add: throw DeepLinkRouter.NavigationError.unavailable
        }
    }

    func submitLinkedCapture(_ input: LinkedCaptureInput, isCurrent: () -> Bool) async throws {
        let local = try await repository.local()
        guard isCurrent(), !Task.isCancelled else { throw CancellationError() }
        guard !local.accessRevoked else { throw SyncError.accessLost }
        let (title, projectID, due) = try input.prepare(in: local, timezone: timezone)
        try await repository.createLinkedTask(title: title, projectID: projectID, due: due)
        await reload()
        startSync(poll: false)
    }

    private func linkedItem<T>(_ lookup: (WorkspaceContents?) -> T?) async throws -> T {
        var refreshed = false
        for _ in 0..<Self.linkRefreshAttempts {
            await reload()
            try Task.checkCancellation()
            if contents?.accessRevoked == true { throw DeepLinkRouter.NavigationError.unavailable }
            if let item = lookup(contents) { return item }
            if refreshed { break }
            do {
                try await repository.engine.refreshForDeepLink()
                refreshed = true
            } catch SyncError.busy {
                try await waitForRunningSync()
            } catch {
                try Task.checkCancellation()
                refreshed = true
            }
        }
        throw DeepLinkRouter.NavigationError.unavailable
    }

    private static let linkRefreshAttempts = 40

    private func waitForRunningSync() async throws {
        onWaitForRunningSync?()
        if let syncTask {
            await syncTask.value
        } else if let backgroundRefreshTask {
            _ = await backgroundRefreshTask.result
        } else {
            try await Task.sleep(for: .milliseconds(250))
        }
        try Task.checkCancellation()
    }

    func runPaletteAction(_ action: WorkspaceAction) {
        guard case .palette = sheet, dispatch(action) else { return }
        if case .palette = sheet { sheet = nil }
    }

    func inspect(_ id: String, review: WorkspacePending? = nil) {
        selectedTaskID = id
        sheet = .task(id, review)
    }

    func inspectWorkLog(_ id: String) {
        guard contents?.accessRevoked != true else { return }
        sheet = .workLog(id)
    }

    func reviewUnsent(_ id: String) {
        guard let item = pendings.first(where: { $0.id == id }) else { return }
        sheet = catalogReview(of: item) ?? .unsynced
    }

    func catalogReview(of item: WorkspacePending) -> Sheet? {
        guard item.canReplace, contents?.accessRevoked == false else { return nil }
        switch item.kind {
        case .createProject: return .project(id: nil, review: item)
        case .createEpic: return .epic(id: nil, review: item)
        case .updateProject: return confirmedProject(item.entityID).map { .project(id: $0.id, review: item) }
        case .updateEpic, .transitionEpic: return confirmedEpic(item.entityID).map { .epic(id: $0.id, review: item) }
        default: return nil
        }
    }

    func commentedTask(of item: WorkspacePending) -> String? {
        guard item.kind == .updateComment || item.kind == .deleteComment,
              let comment = contents?.comments.first(where: { $0.id == item.entityID }), task(comment.taskID) != nil else { return nil }
        return comment.taskID
    }

    @discardableResult
    func toggle(_ id: String) -> Bool {
        guard let task = task(id), !task.pending else { return false }
        guard task.isClosed || !hasOpenSubtasks(id) else {
            actionError = String(localized: "Finish the open subtasks before completing this task.")
            return false
        }
        enqueueMutation { try await self.repository.toggle(task) }
        return true
    }

    func schedule(_ id: String) {
        guard let task = task(id), !task.pending else { return }
        sheet = .schedule(id)
    }

    func move(_ id: String, to status: WorkspaceStatus) {
        guard let task = task(id), task.projectID == status.projectID,
              statuses(for: task.projectID).contains(status), task.statusID != status.id,
              !task.pending else { return }
        enqueueMutation { try await self.repository.edit(task, change: .init(statusID: status.id)) }
    }

    public func runPolling(cadence: @escaping @MainActor @Sendable () -> PollingCadence) async {
        let poller = Poller(probe: { [weak self] in
            guard let self else { throw CancellationError() }
            try await self.pollOnce()
        })
        try? await poller.run { await cadence().pollerCadence }
    }

    func pollNow() {
        startSync(poll: true)
    }

    func flushPendingChanges() {
        guard syncTask == nil, needsSync || pendings.contains(where: \.isRetryable) else { return }
        startSync(poll: false)
    }

    public func retryAccessConfirmation() async {
        await synchronize(waitForCurrent: true)
    }

    func synchronize(poll: Bool = false, waitForCurrent: Bool = false) async {
        guard !Task.isCancelled else { return }
        let inFlight = syncTask != nil
        guard let task = startSync(poll: poll), !inFlight || waitForCurrent else { return }
        await task.value
    }

    private func pollOnce() async throws {
        guard !stopped else { throw CancellationError() }
        await reload()
        await synchronize(poll: true)
        guard !stopped else { throw CancellationError() }
        if connectionMessage != nil { throw PollFailure() }
    }

    @discardableResult
    private func startSync(poll: Bool) -> Task<Void, Never>? {
        guard !stopped else { return nil }
        if let syncTask {
            if !poll { needsSync = true }
            return syncTask
        }
        var expired = false
        let end = syncActivity.begin { [weak self] in
            expired = true
            self?.syncTask?.cancel()
        }
        guard !expired else {
            if !poll { needsSync = true }
            end()
            return nil
        }
        syncing = true
        let task = Task {
            defer { end() }
            await runSync(poll: poll)
        }
        syncTask = task
        return task
    }

    func refreshInBackground() async throws -> Bool {
        try Task.checkCancellation()
        guard !stopped, backgroundRefreshTask == nil else { return false }
        let task = Task {
            defer { backgroundRefreshTask = nil }
            return try await repository.engine.refreshInBackground()
        }
        backgroundRefreshTask = task
        return try await withTaskCancellationHandler {
            try await task.value
        } onCancel: {
            task.cancel()
        }
    }

    func stopForSignOut() async {
        stopped = true
        repository.endSession()
        let sync = syncTask
        let background = backgroundRefreshTask
        sync?.cancel()
        background?.cancel()
        reloadID = UUID()
        activeReload = nil
        contents = nil
        overview = nil
        sheet = nil
        selectedTaskID = nil
        await sync?.value
        _ = await background?.result
    }

    private func runSync(poll: Bool) async {
        defer {
            syncing = false
            syncTask = nil
        }
        var polling = poll && !needsSync
        repeat {
            needsSync = false
            do {
                try await repository.synchronize(poll: polling)
                connectionMessage = nil
            } catch is CancellationError {
                if !polling { needsSync = true }
                return
            } catch SyncError.superseded {
            } catch SyncError.busy {
                connectionMessage = nil
                if !polling {
                    needsSync = true
                    do { try await Task.sleep(for: busyRetryDelay) } catch { return }
                }
            } catch {
                connectionMessage = ConnectionFeedback.message(for: error)
            }
            accessUnconfirmed = await repository.engine.accessUnconfirmed
            await reload()
            accessUnconfirmed = accessUnconfirmed && contents?.accessRevoked != true
            if accessUnconfirmed, contents?.hasSnapshot != true {
                connectionMessage = String(localized: "Access could not be confirmed. No offline copy is available yet. Your unsent changes are kept.")
            } else if accessUnconfirmed {
                let lastSync: String
                if let date = contents?.snapshotAt {
                    lastSync = String(localized: "Last synced: \(date.formatted(date: .abbreviated, time: .shortened)).")
                } else {
                    lastSync = String(localized: "Last sync time is unknown.")
                }
                connectionMessage = String(localized: "Access could not be confirmed. You are viewing the offline copy, which may be out of date. Your unsent changes are kept.") + " " + lastSync
            }
            if destination == .overview { await loadCachedOverview() }
            polling = false
        } while needsSync && !stopped && !Task.isCancelled
    }

    @discardableResult
    func reload() async -> Bool {
        guard !stopped else { return false }
        let request = UUID()
        reloadID = request
        let readLocal = self.readLocal
        let task = Task { [weak self] () -> Bool in
            guard let self else { return false }
            do {
                let next: WorkspaceContents = if let readLocal {
                    try await readLocal()
                } else {
                    try await repository.local()
                }
                guard !stopped, request == reloadID else { return false }
                let previouslyRevoked = contents?.accessRevoked == true
                contents = next
                if next.accessRevoked {
                    overview = nil
                    if case .task = sheet { sheet = nil }
                    if case .quickAdd = sheet { sheet = nil }
                    if case .search = sheet { sheet = nil }
                    if case .workLog = sheet { sheet = nil }
                    if case .schedule = sheet { sheet = nil }
                    if case .project = sheet { sheet = nil }
                    if case .epic = sheet { sheet = nil }
                    if !previouslyRevoked { onRevoked() }
                } else if case .task(let id, _) = sheet, task(id) == nil {
                    sheet = nil
                }
                if case .schedule(let id) = sheet, task(id) == nil { sheet = nil }
                if case .project(let id?, _, _) = sheet, confirmedProject(id) == nil { sheet = nil }
                if case .epic(let id?, _) = sheet, confirmedEpic(id) == nil { sheet = nil }
                if case .project(let id) = destination, next.project(matching: id) == nil {
                    destination = .projects
                }
                return true
            } catch {
                guard !stopped, request == reloadID else { return false }
                contents = nil
                overview = nil
                connectionMessage = ConnectionFeedback.message(for: error)
                return false
            }
        }
        activeReload = task
        let updated = await task.value
        if updated || stopped || Task.isCancelled { return updated && !Task.isCancelled }
        while !stopped && !Task.isCancelled, let latest = activeReload, latest != task {
            onWaitForSupersedingReload?()
            if await latest.value { return !stopped && !Task.isCancelled }
            if activeReload == latest { return false }
        }
        return false
    }

    func loadCachedOverview() async {
        guard !stopped else { return }
        do {
            let value = try await repository.reads.cachedOverview()
            if !stopped, !Task.isCancelled, contents?.accessRevoked != true { overview = value }
        } catch SyncError.accessLost {
            overview = nil
        } catch { return }
    }

    func loadOverview() async {
        overviewError = nil
        await loadCachedOverview()
        guard !Task.isCancelled else { return }
        do {
            let value = try await repository.reads.overview()
            guard !Task.isCancelled, contents?.accessRevoked != true else { return }
            overview = value
        } catch is CancellationError {
            return
        } catch SyncError.superseded {
            await loadCachedOverview()
        } catch {
            guard !Task.isCancelled else { return }
            overviewError = ConnectionFeedback.message(for: error)
            if (error as? SyncError) == .accessLost { await reload() }
        }
    }

    @discardableResult
    func mutate(sync: Bool = true, _ mutation: @escaping @MainActor () async throws -> Void) async -> Bool {
        await enqueueMutation(sync: sync, mutation).value
    }

    func saveTaskEdit(_ task: WorkspaceTask, change: WorkspaceTaskEdit, replacing item: WorkspacePending? = nil,
                      sync: Bool = true) async -> Bool {
        let saved = await mutate(sync: sync) {
            try await self.repository.edit(task, change: change, replacing: item)
        }
        if saved, case .change(.some) = change.due, let reminders {
            Task {
                guard !stopped else { return }
                _ = try? await reminders.ensureAuthorizedForDueEdit()
            }
        }
        return saved
    }

    @discardableResult
    private func enqueueMutation(sync: Bool = true, _ mutation: @escaping @MainActor () async throws -> Void) -> Task<Bool, Never> {
        let previous = mutationTail
        queuedMutationCount += 1
        writing = true
        let next = Task {
            _ = await previous?.value
            let succeeded = await performMutation(sync: sync, mutation)
            queuedMutationCount -= 1
            if queuedMutationCount == 0 {
                mutationTail = nil
                writing = false
            }
            return succeeded
        }
        mutationTail = next
        return next
    }

    private func performMutation(sync: Bool, _ mutation: () async throws -> Void) async -> Bool {
        actionError = nil
        do {
            try await mutation()
            await reload()
            if sync { startSync(poll: false) }
            return true
        } catch {
            actionError = switch error as? SyncError {
            case .invalidCommand: String(localized: "This change is incomplete or no longer applies. Check the fields and try again.")
            case .superseded: String(localized: "This entry changed while you were reviewing it. The list has been refreshed.")
            default: ConnectionFeedback.message(for: error)
            }
            await reload()
            return false
        }
    }
}

private struct PollFailure: Error {}
