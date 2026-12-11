import Foundation
import Observation
import TaskoidSync
import TaskoidSystem

@MainActor
@Observable
public final class PortfolioModel {
    enum LoadState: Equatable {
        case idle, loading, synced, offline, failed(String)
    }

    public var zoom: PortfolioZoom = .month {
        didSet { if oldValue != zoom { state = .loading } }
    }

    private(set) var state: LoadState = .idle
    private var selectedBar: PortfolioData.Bar?
    private(set) var selectedID: String?
    private(set) var inspection: EpicInspection?
    private(set) var inspectionError: String?
    private(set) var loadingInspection = false
    private(set) var loadingMoreTasks = false
    private(set) var loadingMoreLogs = false
    private(set) var refreshID = UUID()
    private var snapshot: PortfolioSnapshot?
    private var anchor: TimelineDay
    private var loadID = UUID()
    private var stopped = false
    private var selectionID = UUID()
    private let repository: PortfolioRepository
    private let weekStart: Int
    private let now: @Sendable () -> Date
    let timezone: TimeZone

    init(repository: PortfolioRepository, timezone: String, weekStart: Int, now: @escaping @Sendable () -> Date = { .now }) {
        self.repository = repository
        self.timezone = TimeZone(identifier: timezone) ?? .gmt
        self.weekStart = weekStart
        self.now = now
        anchor = TimelineDay(local: now(), zone: self.timezone)
    }

    var today: TimelineDay { TimelineDay(local: now(), zone: timezone) }
    var window: PortfolioWindow { .init(zoom: zoom, anchor: anchor, weekStart: weekStart) }
    var data: PortfolioData? {
        guard let snapshot, snapshot.days.contains(window.visible) else { return nil }
        return snapshot.data
    }
    var selected: PortfolioData.Bar? {
        guard let selectedID else { return nil }
        return data?.groups.lazy.flatMap(\.bars).first { $0.epicID == selectedID } ?? selectedBar
    }
    var inspectionRequest: UUID { selectionID }

    public func jumpToToday() { setAnchor(today) }
    public func refresh() {
        guard !stopped else { return }
        refreshID = UUID()
        state = .loading
        if selectedID != nil { beginInspectionRequest() }
    }

    func move(_ screens: Int) { setAnchor(window.neighboringAnchor(screens)) }

    private func setAnchor(_ newAnchor: TimelineDay) {
        let before = window
        anchor = newAnchor
        if before != window { state = .loading }
    }

    func load() async {
        guard !stopped else { return }
        let window = self.window
        let refresh = refreshID
        let id = UUID()
        loadID = id
        state = .loading

        func isCurrent() -> Bool {
            !Task.isCancelled && loadID == id && window == self.window && refresh == refreshID
        }

        do {
            if let cached = try await repository.cachedWindow(visible: window.visible), isCurrent() {
                snapshot = cached
            }
        } catch is CancellationError {
            return
        } catch {
            guard isCurrent() else { return }
            if (error as? SyncError) == .accessLost { clearRevokedData() }
        }

        guard isCurrent() else { return }
        do {
            let response = try await repository.load(visible: window.visible, expanded: window.expanded, slot: window.zoom.cacheSlot)
            guard isCurrent() else { return }
            if let snapshot = response.snapshot { self.snapshot = snapshot }
            state = response.offline ? .offline : .synced
        } catch is CancellationError {
            return
        } catch {
            guard isCurrent() else { return }
            if (error as? SyncError) == .accessLost { clearRevokedData() }
            state = .failed(ConnectionFeedback.message(for: error))
        }
    }

    func stopForSignOut() {
        stopped = true
        repository.endSession()
        loadID = UUID()
        clearRevokedData()
    }

    func clearRevokedData() {
        snapshot = nil
        select(nil)
    }

    func select(_ bar: PortfolioData.Bar?) {
        selectEpic(bar?.epicID, bar: bar)
    }

    func requireEpic(_ id: String) async throws {
        do {
            _ = try await repository.epicSummary(id: id)
        } catch SyncError.problem(.notFound) {
            throw DeepLinkRouter.NavigationError.unavailable
        } catch SyncError.accessLost {
            if !Task.isCancelled {
                loadID = UUID()
                clearRevokedData()
                state = .failed(ConnectionFeedback.message(for: SyncError.accessLost))
            }
            throw SyncError.accessLost
        }
    }

    func selectEpic(_ id: String?, bar: PortfolioData.Bar? = nil) {
        guard id != selectedID else { return }
        selectedID = id
        selectedBar = id == nil ? nil : bar
        inspection = nil
        beginInspectionRequest()
    }

    private func beginInspectionRequest() {
        selectionID = UUID()
        inspectionError = nil
        loadingInspection = selectedID != nil
        loadingMoreTasks = false
        loadingMoreLogs = false
    }

    func loadInspection() async {
        guard let id = selectedID else { return }
        let request = selectionID
        loadingInspection = true
        inspectionError = nil
        defer { if request == selectionID { loadingInspection = false } }
        do {
            let result = try await repository.inspect(epicID: id)
            guard !Task.isCancelled, request == selectionID else { return }
            inspection = result
        } catch {
            handleInspectionError(error, request: request)
        }
    }

    func loadMoreTasks() async {
        guard !loadingInspection, !loadingMoreTasks, let epicID = selectedID, let cursor = inspection?.tasks.nextCursor else { return }
        let request = selectionID
        loadingMoreTasks = true
        inspectionError = nil
        defer { if request == selectionID { loadingMoreTasks = false } }
        do {
            let page = try await repository.moreTasks(epicID: epicID, cursor: cursor)
            guard !Task.isCancelled, request == selectionID, let latest = inspection else { return }
            inspection = .init(summary: latest.summary, tasks: append(page, to: latest.tasks), workLogs: latest.workLogs)
        } catch {
            handleInspectionError(error, request: request)
        }
    }

    func loadMoreWorkLogs() async {
        guard !loadingInspection, !loadingMoreLogs, let epicID = selectedID, let cursor = inspection?.workLogs.nextCursor else { return }
        let request = selectionID
        loadingMoreLogs = true
        inspectionError = nil
        defer { if request == selectionID { loadingMoreLogs = false } }
        do {
            let page = try await repository.moreWorkLogs(epicID: epicID, cursor: cursor)
            guard !Task.isCancelled, request == selectionID, let latest = inspection else { return }
            inspection = .init(summary: latest.summary, tasks: latest.tasks, workLogs: append(page, to: latest.workLogs))
        } catch {
            handleInspectionError(error, request: request)
        }
    }

    private func append<Item: Identifiable & Sendable>(_ page: PortfolioPage<Item>, to current: PortfolioPage<Item>) -> PortfolioPage<Item> {
        var ids = Set(current.items.map(\.id))
        let items = current.items + page.items.filter { ids.insert($0.id).inserted }
        return .init(items: items, nextCursor: page.nextCursor == current.nextCursor ? nil : page.nextCursor)
    }

    private func handleInspectionError(_ error: any Error, request: UUID) {
        guard !(error is CancellationError), !Task.isCancelled, request == selectionID else { return }
        if (error as? SyncError) == .accessLost {
            loadID = UUID()
            clearRevokedData()
            state = .failed(ConnectionFeedback.message(for: error))
        } else {
            inspectionError = ConnectionFeedback.message(for: error)
        }
    }
}
