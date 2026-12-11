import Foundation
import Network
import Observation
import TaskoidSync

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
    private static let inputLimit = 2_000
    private var capture: QuickCapture?
    private var lastSavedID: String?
    private var stopped = false
    private let engine: SyncEngine
    private let makeCapture: (String) -> QuickCapture
    private let debounce: Duration
    @ObservationIgnored private var previewTask: Task<Void, Never>?
    @ObservationIgnored private var replayTask: Task<Void, Never>?
    @ObservationIgnored private var replayRequested = false
    @ObservationIgnored private var monitor: NWPathMonitor?

    init(engine: SyncEngine, debounce: Duration = .milliseconds(250),
         now: @escaping () -> Date = { .now }, timezone: @escaping () -> String = { TimeZone.current.identifier },
         isPolish: @escaping () -> Bool = { Locale.current.language.languageCode == .polish }) {
        self.engine = engine
        self.debounce = debounce
        makeCapture = { text in
            QuickCapture(text: text, referenceInstant: now(), timezone: timezone(), locale: isPolish() ? .pl : .en)
        }
    }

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
        guard monitor == nil, !stopped else { return }
        let monitor = NWPathMonitor()
        self.monitor = monitor
        monitor.pathUpdateHandler = { [weak self] path in
            let available = path.status == .satisfied
            Task { @MainActor in
                self?.setNetworkAvailable(available)
                if available { self?.scheduleReplay() }
            }
        }
        monitor.start(queue: DispatchQueue(label: "taskoid.quick-add.network"))
    }

    func stop() {
        stopped = true
        monitor?.cancel()
        monitor = nil
        previewTask?.cancel()
        replayTask?.cancel()
    }

    isolated deinit { stop() }

    func setNetworkAvailable(_ available: Bool) {
        guard !stopped, networkAvailable != available else { return }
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
        guard capture.text.utf16.count <= Self.inputLimit else { phase = .failed("Use up to 2,000 characters."); return }
        guard networkAvailable else { phase = .offline; return }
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

    func submit(acceptOneOff: Bool = false) async {
        guard canSubmit, let capture else { return }
        let needsConfirmation: Bool
        if case .ready(let preview) = phase { needsConfirmation = !preview.blockers.isEmpty } else { needsConfirmation = false }
        if needsConfirmation && !acceptOneOff {
            confirmationShown = true
            return
        }
        guard !acceptOneOff || (needsConfirmation && confirmationShown) else { return }
        isSaving = true
        saveError = nil
        defer { isSaving = false }
        do {
            let queued = try await engine.enqueue(.quickCapture(acceptOneOff ? capture.asOneOff() : capture))
            guard !stopped else { return }
            text = ""
            lastSavedID = queued.clientMutationId
            saved = .savedLocally
            await refreshUnsynced()
            if monitor != nil { scheduleReplay() }
        } catch SyncError.accessLost {
            markAccessLost()
            await refreshUnsynced()
        } catch {
            saveError = "Could not save this capture on this Mac. Your text is still here."
        }
    }

    func waitForPreview() async { await previewTask?.value }

    func refreshUnsynced() async {
        let savedID = lastSavedID
        guard let changes = try? await engine.unsyncedChanges(), !stopped else { return }
        let captures = changes.items.filter { $0.kind == .quickCapture }
        pendingCaptureCount = captures.count { $0.state == .queued || $0.state == .attempted }
        reviewCaptureCount = captures.count { $0.state == .needsReview || $0.state == .blocked }
        guard let savedID, lastSavedID == savedID else { return }
        let item = captures.first { $0.id == savedID }
        if item == nil { saved = .synced }
        if item?.state == .needsReview || item?.state == .blocked { saved = .needsReview }
    }

    func replayPending() async throws -> Bool {
        guard !stopped, networkAvailable else { return false }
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
