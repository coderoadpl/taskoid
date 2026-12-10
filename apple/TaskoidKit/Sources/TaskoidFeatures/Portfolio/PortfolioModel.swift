import Foundation
import Observation
import TaskoidSync

@MainActor
@Observable
public final class PortfolioModel {
    enum LoadState: Equatable {
        case idle, loading, synced, offline, failed(String)
    }

    public var zoom: PortfolioZoom = .month {
        didSet { if oldValue != zoom { data = nil } }
    }

    private(set) var state: LoadState = .idle
    private(set) var data: PortfolioData?
    private(set) var selected: PortfolioData.Bar?
    private(set) var inspection: EpicInspection?
    private(set) var inspectionError: String?
    private(set) var loadingMoreTasks = false
    private(set) var loadingMoreLogs = false
    private(set) var refreshID = UUID()
    private var anchor: TimelineDay
    private var loadID = UUID()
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
    var selectedID: String? { selected?.epicID }
    var inspectionRequest: UUID { selectionID }

    public func jumpToToday() { setAnchor(today) }
    public func refresh() { refreshID = UUID() }

    func move(_ screens: Int) { setAnchor(window.neighboringAnchor(screens)) }

    private func setAnchor(_ newAnchor: TimelineDay) {
        let before = window
        anchor = newAnchor
        if before != window { data = nil }
    }

    func load() async {
        let window = self.window
        let refresh = refreshID
        let id = UUID()
        loadID = id
        state = .loading
        do {
            let response = try await repository.load(visible: window.visible, expanded: window.expanded, slot: window.zoom.cacheSlot)
            guard !Task.isCancelled, loadID == id, window == self.window, refresh == refreshID else { return }
            data = response.data
            state = response.offline ? .offline : .synced
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled, loadID == id, window == self.window, refresh == refreshID else { return }
            data = nil
            state = .failed(ConnectionFeedback.message(for: error))
            if let error = error as? SyncError, error == .accessLost || error == .superseded { select(nil) }
        }
    }

    func select(_ bar: PortfolioData.Bar?) {
        guard bar?.epicID != selectedID else { return }
        selected = bar?.epicID == nil ? nil : bar
        selectionID = UUID()
        inspection = nil
        inspectionError = nil
        loadingMoreTasks = false
        loadingMoreLogs = false
    }

    func loadInspection() async {
        guard let id = selectedID else { return }
        let request = selectionID
        inspectionError = nil
        do {
            let result = try await repository.inspect(epicID: id)
            guard !Task.isCancelled, request == selectionID else { return }
            inspection = result
        } catch {
            handleInspectionError(error, request: request)
        }
    }

    func loadMoreTasks() async {
        guard !loadingMoreTasks, let epicID = selectedID, let cursor = inspection?.tasks.nextCursor else { return }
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
        guard !loadingMoreLogs, let epicID = selectedID, let cursor = inspection?.workLogs.nextCursor else { return }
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
        if let error = error as? SyncError, error == .accessLost || error == .superseded {
            data = nil
            state = .failed(ConnectionFeedback.message(for: error))
            select(nil)
        } else {
            inspectionError = ConnectionFeedback.message(for: error)
        }
    }
}
