import Foundation
import Network
import Observation
import TaskoidStore
import TaskoidSync
import TaskoidSystem

@MainActor
@Observable
public final class QuickAddModel {
    enum Phase: Equatable {
        case idle, loading, ready(QuickPreview), offline, failed(String), accessLost
    }

    enum SaveState: Equatable {
        case savedLocally, synced, needsReview
    }

    var text = "" {
        didSet {
            guard !oldValue.utf8.elementsEqual(text.utf8) else { return }
            saved = nil
            lastSavedID = nil
            confirmationShown = false
            capture = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : makeCapture(text)
            refreshPreview()
        }
    }
    private(set) var phase: Phase = .idle
    private(set) var isSaving = false
    private(set) var confirmationShown = false
    private(set) var saved: SaveState?
    private(set) var saveError: String?
    private(set) var networkAvailable = true
    private(set) var pendingCaptureCount = 0
    private(set) var reviewCaptureCount = 0
    private static let inputLimit = SharePayloadExtractor.textLimit
    private var capture: QuickCapture?
    private var lastSavedID: String?
    private var stopped = false
    private let engine: SyncEngine?
    private let extensionWriter: ExtensionCaptureWriter?
    private let makeCapture: (String) -> QuickCapture
    private let debounce: Duration
    @ObservationIgnored private var previewTask: Task<Void, Never>?
    @ObservationIgnored private var replayTask: Task<Void, Never>?
    @ObservationIgnored private var replayRequested = false
    @ObservationIgnored private var monitor: NWPathMonitor?
    @ObservationIgnored private var monitorID: UUID?

    var isMonitoringNetwork: Bool { monitor != nil }

    init(engine: SyncEngine? = nil, extensionWriter: ExtensionCaptureWriter? = nil, debounce: Duration = .milliseconds(250),
         now: @escaping () -> Date = { .now }, timezone: @escaping () -> String = { TimeZone.current.identifier },
         isPolish: @escaping () -> Bool = { Locale.current.language.languageCode == .polish }) {
        self.engine = engine
        self.extensionWriter = extensionWriter
        networkAvailable = engine != nil
        self.debounce = debounce
        makeCapture = { text in
            QuickCapture(text: text, referenceInstant: now(), timezone: timezone(), locale: isPolish() ? .pl : .en)
        }
    }

    private struct ShareWorkspaceUnavailable: LocalizedError {
        var errorDescription: String? { String(localized: "Open Taskoid and sync a workspace before sharing to it.") }
    }

    struct ShareWorkspaceBusy: LocalizedError {
        var errorDescription: String? { String(localized: "Taskoid is still updating its data. Try sharing again in a moment.") }
    }

    public static func shareCapture(appGroup: String, loadPayload: @MainActor () async throws -> SharePayload) async throws -> QuickAddModel {
        guard !appGroup.isEmpty, let location = StoreLocation.shared(appGroup: appGroup) else { throw ShareWorkspaceUnavailable() }
        return try await shareCapture(location: location, activeStore: .init(suiteName: appGroup), loadPayload: loadPayload)
    }

    static func shareCapture(location: StoreLocation, activeStore: ActiveStoreKey,
                             loadPayload: @MainActor () async throws -> SharePayload) async throws -> QuickAddModel {
        let writer: ExtensionCaptureWriter
        do {
            writer = try await ExtensionCaptureWriter.resolving(location: location, activeStore: activeStore)
        } catch ExtensionCaptureWriter.Failure.storeBusy {
            throw ShareWorkspaceBusy()
        } catch {
            throw ShareWorkspaceUnavailable()
        }
        let payload = try await loadPayload()
        try Task.checkCancellation()
        let model = QuickAddModel(extensionWriter: writer)
        model.text = payload.text
        return model
    }

    var isShareCapture: Bool { extensionWriter != nil }
    var shareWorkspaceSlug: String? { extensionWriter?.workspaceSlug }

    var isOffline: Bool { !networkAvailable || phase == .offline }
    var referenceInstant: Date? { capture?.referenceInstant }
    var referenceTimezone: TimeZone { capture.flatMap { TimeZone(identifier: $0.timezone) } ?? .current }
    var canSubmit: Bool {
        guard let capture, capture.text.utf16.count <= Self.inputLimit, !isSaving, !stopped else { return false }
        switch phase {
        case .offline, .failed: return true
        case .ready(let preview): return preview.blockers.allSatisfy(\.code.isRecurrence)
        default: return false
        }
    }

    func start() {
        guard engine != nil, monitor == nil, !stopped else { return }
        let monitor = NWPathMonitor()
        self.monitor = monitor
        let id = UUID()
        monitorID = id
        monitor.pathUpdateHandler = { [weak self] path in
            let available = path.status == .satisfied
            Task { @MainActor in
                guard let self, self.monitorID == id else { return }
                self.setNetworkAvailable(available)
                if available { self.scheduleReplay() }
            }
        }
        monitor.start(queue: DispatchQueue(label: "taskoid.quick-add.network"))
    }

    func pauseMonitoring() {
        monitorID = nil
        monitor?.cancel()
        monitor = nil
        replayTask?.cancel()
        replayTask = nil
        replayRequested = false
    }

    func stop() {
        stopped = true
        pauseMonitoring()
        previewTask?.cancel()
    }

    isolated deinit { stop() }

    func setNetworkAvailable(_ available: Bool) {
        guard engine != nil, !stopped, networkAvailable != available else { return }
        networkAvailable = available
        if !available {
            replayTask?.cancel()
            replayTask = nil
        }
        refreshPreview()
    }

    func refreshPreview() {
        previewTask?.cancel()
        saveError = nil
        confirmationShown = false
        guard !stopped, phase != .accessLost else { return }
        guard let capture else { phase = .idle; return }
        guard capture.text.utf16.count <= Self.inputLimit else { phase = .failed(String(localized: "Use up to 2,000 characters.")); return }
        guard let engine, networkAvailable else { phase = .offline; return }
        phase = .loading
        previewTask = Task { [weak self, engine, debounce] in
            do {
                try await Task.sleep(for: debounce)
                let preview: QuickPreview
                do {
                    preview = try await engine.quickPreview(capture)
                } catch SyncError.superseded {
                    preview = try await engine.quickPreview(capture)
                }
                try Task.checkCancellation()
                self?.phase = .ready(preview)
            } catch {
                guard !Task.isCancelled else { return }
                await self?.handlePreviewError(error)
            }
        }
    }

    @discardableResult
    func submit(acceptOneOff: Bool = false) async -> Bool {
        guard canSubmit, let capture else { return false }
        let needsConfirmation: Bool
        if case .ready(let preview) = phase { needsConfirmation = !preview.blockers.isEmpty } else { needsConfirmation = false }
        if needsConfirmation && !acceptOneOff {
            confirmationShown = true
            return false
        }
        guard !acceptOneOff || (needsConfirmation && confirmationShown) else { return false }
        isSaving = true
        saveError = nil
        defer { isSaving = false }
        do {
            let command = acceptOneOff ? capture.asOneOff() : capture
            let queued: OutboxRecord
            if let engine {
                queued = try await engine.enqueue(.quickCapture(command))
            } else if let extensionWriter {
                queued = try await command.enqueueFromExtension(extensionWriter)
            } else {
                return false
            }
            guard !stopped else { return false }
            text = ""
            lastSavedID = queued.clientMutationId
            saved = .savedLocally
            await refreshUnsynced()
            if monitor != nil { scheduleReplay() }
            return true
        } catch SyncError.accessLost {
            markAccessLost()
            await refreshUnsynced()
        } catch ExtensionCaptureWriter.Failure.workspaceUnavailable {
            markAccessLost()
        } catch ExtensionCaptureWriter.Failure.storeBusy {
            saveError = String(localized: "Taskoid is busy updating its data. Your text is still here, so try saving again.")
        } catch {
            saveError = String(localized: "Could not save this capture. Your text is still here.")
        }
        return false
    }

    func waitForPreview() async { await previewTask?.value }

    func refreshUnsynced() async {
        let savedID = lastSavedID
        guard let engine, let changes = try? await engine.unsyncedChanges(), !stopped else { return }
        let captures = changes.items.filter { $0.kind == .quickCapture }
        pendingCaptureCount = captures.count { $0.state == .queued || $0.state == .attempted }
        reviewCaptureCount = captures.count { $0.state == .needsReview || $0.state == .blocked }
        guard let savedID, lastSavedID == savedID else { return }
        let item = captures.first { $0.id == savedID }
        if item == nil { saved = .synced }
        if item?.state == .needsReview || item?.state == .blocked { saved = .needsReview }
    }

    func replayPending() async throws -> Bool {
        guard let engine, !stopped, networkAvailable else { return false }
        do {
            guard try await engine.hasPendingQuickCaptures() else {
                await refreshUnsynced()
                return false
            }
            try await engine.sync()
            if phase == .offline { refreshPreview() }
            await refreshUnsynced()
            return try await engine.hasPendingQuickCaptures()
        } catch SyncError.accessLost {
            markAccessLost()
            await refreshUnsynced()
            return false
        } catch {
            await refreshUnsynced()
            throw error
        }
    }

    private func scheduleReplay() {
        guard !stopped, networkAvailable else { return }
        replayRequested = true
        guard replayTask == nil else { return }
        replayTask = Task { [weak self] in
            var delay: Duration = .seconds(15)
            while !Task.isCancelled {
                self?.replayRequested = false
                do {
                    let pending = try await self?.replayPending() == true
                    if self?.replayRequested == true { continue }
                    guard pending else { break }
                    delay = .seconds(15)
                } catch {
                    delay = min(delay * 2, .seconds(120))
                }
                do { try await Task.sleep(for: delay) } catch { break }
            }
            if !Task.isCancelled { self?.replayTask = nil }
        }
    }

    private func handlePreviewError(_ error: any Error) async {
        switch error {
        case SyncError.network, SyncError.problem(.unavailable), SyncError.problem(.tailnetIdentityUnavailable):
            phase = .offline
        case SyncError.accessLost:
            markAccessLost()
            await refreshUnsynced()
        default: phase = .failed(ConnectionFeedback.message(for: error))
        }
    }

    private func markAccessLost() {
        previewTask?.cancel()
        confirmationShown = false
        phase = .accessLost
        if saved == .savedLocally { saved = .needsReview }
    }
}
