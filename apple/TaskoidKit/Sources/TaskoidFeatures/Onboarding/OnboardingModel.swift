import Foundation
import Observation
import TaskoidStore
import TaskoidSync
import TaskoidSystem

@MainActor
@Observable
public final class OnboardingModel {
    enum Phase: Equatable {
        case entry, checking, verified(WorkspaceConnection), failed(String)
        case signInAvailable(OAuthEndpoints), signingIn
    }

    typealias Authenticate = @Sendable (URL) async throws -> URL
    typealias SignInOAuth = @Sendable (OAuthEndpoints, Authenticate, ConnectionCredentials) async throws -> WorkspaceConnection
    static let oauthCallbackScheme = TaskoidOAuthClient.callbackScheme

    var origin = "" {
        didSet {
            if oldValue != origin { resetVerification() }
        }
    }

    private(set) var phase: Phase = .entry
    private(set) var browserSignIn: URL?
    private(set) var committing = false
    private let discover: @Sendable (URL) async throws -> WorkspaceConnection
    private let signInOptions: @Sendable (URL) async throws -> SignInOptions
    private let probeOAuth: @Sendable (URL) async throws -> OAuthAvailability
    private let signInOAuth: SignInOAuth
    private let stageCredentials: @Sendable () -> ConnectionCredentials
    private var verificationID = UUID()
    @ObservationIgnored private var staged: ConnectionCredentials?
    @ObservationIgnored private(set) var discarding: Task<Void, Never>?

    init(discover: @escaping @Sendable (URL) async throws -> WorkspaceConnection = { try await WorkspaceConnection.discover($0) },
         signInOptions: @escaping @Sendable (URL) async throws -> SignInOptions = { try await SignInOptions.discover($0) },
         probeOAuth: @escaping @Sendable (URL) async throws -> OAuthAvailability = { try await OAuthDiscovery.probe(origin: $0) },
         signInOAuth: @escaping SignInOAuth = OnboardingModel.signInWithOAuth,
         stageCredentials: @escaping @Sendable () -> ConnectionCredentials = { .staged() }) {
        self.discover = discover
        self.signInOptions = signInOptions
        self.probeOAuth = probeOAuth
        self.signInOAuth = signInOAuth
        self.stageCredentials = stageCredentials
    }

    nonisolated static func signInWithOAuth(_ endpoints: OAuthEndpoints, authenticate: Authenticate,
                                            credentials: ConnectionCredentials) async throws -> WorkspaceConnection {
        let session = try await OAuthSession.signIn(endpoints: endpoints, authenticate: authenticate, store: credentials)
        do {
            return try await WorkspaceConnection.discover(endpoints.issuer, oauth: session)
        } catch {
            await session.signOut()
            throw error
        }
    }

    var verifiedAttempt: UUID? {
        guard case .verified = phase else { return nil }
        return verificationID
    }

    func resetVerification() {
        guard !committing else { return }
        verificationID = UUID()
        phase = .entry
        browserSignIn = nil
        discardStagedCredentials()
    }

    private func discardStagedCredentials() {
        guard let discarded = staged else { return }
        staged = nil
        discarding = Task { await discarded.discard() }
    }

    func verify() async {
        guard !committing else { return }
        resetVerification()
        let id = verificationID
        phase = .checking
        var validated: URL?
        do {
            let url = try WorkspaceConnection.validateOrigin(origin)
            validated = url
            let connection = try await discover(url)
            guard id == verificationID else { return }
            try Task.checkCancellation()
            guard connection.origin == url else { throw SyncError.scopeMismatch }
            phase = .verified(connection)
        } catch {
            guard id == verificationID else { return }
            guard !Task.isCancelled else {
                phase = .entry
                return
            }
            if Self.needsSignIn(error), let endpoints = await oauthEndpoints() {
                guard id == verificationID, !Task.isCancelled else { return }
                phase = .signInAvailable(endpoints)
                return
            }
            guard id == verificationID else { return }
            var options = SignInOptions.dormant
            if let validated, SignInGuidance.consultsServer(after: error) {
                options = (try? await signInOptions(validated)) ?? .dormant
                guard id == verificationID else { return }
                guard !Task.isCancelled else {
                    phase = .entry
                    return
                }
            }
            let guidance = SignInGuidance(after: error, options: options, origin: validated)
            browserSignIn = guidance.browserSignIn
            phase = .failed(guidance.message)
        }
    }

    func signIn(authenticate: @escaping Authenticate) async {
        guard case let .signInAvailable(endpoints) = phase else { return }
        let id = UUID()
        verificationID = id
        phase = .signingIn
        let credentials = stageCredentials()
        do {
            let connection = try await signInOAuth(endpoints, authenticate, credentials)
            guard id == verificationID else { throw CancellationError() }
            guard connection.origin == endpoints.issuer, connection.authorization == .oauth else { throw SyncError.scopeMismatch }
            staged = credentials
            phase = .verified(connection)
        } catch {
            if id == verificationID {
                phase = error is CancellationError ? .signInAvailable(endpoints) : .failed(ConnectionFeedback.message(for: error))
            }
            await credentials.discard()
        }
    }

    private func oauthEndpoints() async -> OAuthEndpoints? {
        guard let url = try? WorkspaceConnection.validateOrigin(origin),
              case let .available(endpoints)? = try? await probeOAuth(url) else { return nil }
        return endpoints
    }

    private static func needsSignIn(_ error: any Error) -> Bool {
        switch error as? SyncError {
        case .httpDenial(status: 401), .problem(.unauthorized), .problem(.authRequired), .signInRequired: true
        default: false
        }
    }

    func pin(
        _ attempt: UUID,
        using save: @MainActor (WorkspaceConnection, ConnectionCredentials?, _ beginCommit: @MainActor () throws -> Void) async throws -> Void
    ) async -> Bool {
        guard attempt == verificationID, case let .verified(connection) = phase else { return false }
        let credentials = staged
        staged = nil
        do {
            try await save(connection, credentials) {
                guard attempt == verificationID else { throw CancellationError() }
                committing = true
            }
            committing = false
            resetVerification()
            return true
        } catch {
            committing = false
            if attempt == verificationID { phase = .failed(ConnectionFeedback.message(for: error)) }
            await credentials?.discard()
            return false
        }
    }
}

@MainActor
@Observable
public final class MacWorkspaceModel {
    public enum StartupState: Equatable, Sendable {
        case idle, loading, ready, failed(String)
    }

    public enum SignOutResult: Equatable, Sendable {
        case notStarted, signedOut, dataLeftOnDevice
    }

    typealias Prepared = (PortfolioRepository, WorkspaceRepository?, ReminderScheduler?)
    typealias Assemble = @MainActor (WorkspaceConnection, ConnectionCredentials) async throws -> Prepared

    static let key = "taskoid.workspace.connection.v1"

    public let onboarding: OnboardingModel
    public let deepLinkRouter = DeepLinkRouter()
    public private(set) var linkedCapture: LinkedCapture?
    public private(set) var portfolio: PortfolioModel?
    public private(set) var tasks: MacTasksModel?
    public private(set) var startup: StartupState = .idle
    public private(set) var signOutInProgress = false
    private var checkingUnsentChanges = false
    private var pendingCleanup: [PendingCleanup] = []
    private var unreadableConnectionLeftData = false
    private var unreadableCleanupRecord = false
    public var connectionSettingsPresented = false {
        didSet { if oldValue && !connectionSettingsPresented { endOnboarding() } }
    }
    private var connection: WorkspaceConnection?
    private let defaults: UserDefaults
    public private(set) var quickAdd: QuickAddModel?
    private let makeWorkspace: Assemble
    private let liveCredentials: @Sendable () -> ConnectionCredentials
    private let traces: WorkspaceTraces
    private let readUnsyncedChanges: @MainActor (WorkspaceRepository) async throws -> UnsyncedChanges
    private let monitorQuickAdd: Bool
    private let backgroundRefreshInvalidated: @MainActor @Sendable () -> Void
    private let syncActivity: SyncActivity
    private let signOutCredentials: @Sendable (WorkspaceConnection) async -> Void
    private var quickAddForegroundActive = false
    @ObservationIgnored private var pollingCadence: (@MainActor @Sendable () -> PollingCadence)?
    @ObservationIgnored private var pollingTask: Task<Void, Never>?
    @ObservationIgnored private var startupTask: Task<Void, Never>?
    @ObservationIgnored private var restoreID = UUID()
    @ObservationIgnored private var cleanupTask: Task<Void, Never>?
    @ObservationIgnored private var cleanupRequestedDuringSignOut = false
    @ObservationIgnored private var storedConnection: WorkspaceConnection?
    @ObservationIgnored private var credentials: ConnectionCredentials?
    @ObservationIgnored private var syncRequestedDuringStartup = false
    private(set) var pinInProgress = false

    public convenience init(defaults: UserDefaults = .standard, appGroup: String? = nil, localReminders: Bool = false,
                            backgroundRefreshInvalidated: @escaping @MainActor @Sendable () -> Void = {},
                            syncActivity: SyncActivity = .none,
                            widgetsInvalidated: (@Sendable () async -> Void)? = nil,
                            widgetsChanged: @escaping @Sendable () async -> Void = {}) {
        let center = localReminders ? UserNotificationCenterClient() : nil
        self.init(defaults: defaults, onboarding: OnboardingModel(), monitorQuickAdd: true,
                  backgroundRefreshInvalidated: backgroundRefreshInvalidated, syncActivity: syncActivity,
                  traces: WorkspaceTraces(center: center, activeStore: appGroup.map(ActiveStoreKey.init(suiteName:)),
                                          widgetsInvalidated: widgetsInvalidated),
                  assemble: { connection, credentials in
            let opened = try await WorkspaceRepository.openStore(connection: connection, appGroup: appGroup)
            var scheduler: ReminderScheduler?
            let (portfolio, tasks) = try WorkspaceRepository.live(
                opened: opened, connection: connection, sessionID: UUID(), appGroup: appGroup,
                effects: .init(accessRevoked: { await backgroundRefreshInvalidated() }),
                makeEffects: { store in
                    scheduler = center.map { ReminderScheduler(store: store, center: $0) }
                    return scheduler?.syncEffects() ?? .init()
                }, widgetsInvalidated: widgetsInvalidated, credentials: credentials, widgetsChanged: widgetsChanged
            )
            return (portfolio, tasks, scheduler)
        })
    }

    convenience init(defaults: UserDefaults, onboarding: OnboardingModel, makeRepository: @escaping (WorkspaceConnection) throws -> PortfolioRepository) {
        self.init(defaults: defaults, onboarding: onboarding, makeWorkspace: { (try makeRepository($0), nil) })
    }

    convenience init(
        defaults: UserDefaults, onboarding: OnboardingModel,
        makeWorkspace: @escaping (WorkspaceConnection) throws -> (PortfolioRepository, WorkspaceRepository?)
    ) {
        self.init(defaults: defaults, onboarding: onboarding, monitorQuickAdd: false, assemble: { connection, _ in
            let (portfolio, tasks) = try makeWorkspace(connection)
            return (portfolio, tasks, nil)
        })
    }

    init(defaults: UserDefaults, onboarding: OnboardingModel, monitorQuickAdd: Bool,
         backgroundRefreshInvalidated: @escaping @MainActor @Sendable () -> Void = {},
         syncActivity: SyncActivity = .none,
         signOutCredentials: @escaping @Sendable (WorkspaceConnection) async -> Void = {
             await OAuthSession.signOut(origin: $0.origin, grantID: $0.grantID)
         },
         liveCredentials: @escaping @Sendable () -> ConnectionCredentials = { .live() },
         traces: WorkspaceTraces = .none,
         readUnsyncedChanges: @escaping @MainActor (WorkspaceRepository) async throws -> UnsyncedChanges = {
             try await $0.engine.unsyncedChanges()
         },
         assemble: @escaping Assemble) {
        self.defaults = defaults
        self.signOutCredentials = signOutCredentials
        self.onboarding = onboarding
        self.makeWorkspace = assemble
        self.monitorQuickAdd = monitorQuickAdd
        self.backgroundRefreshInvalidated = backgroundRefreshInvalidated
        self.syncActivity = syncActivity
        self.liveCredentials = liveCredentials
        self.traces = traces
        self.readUnsyncedChanges = readUnsyncedChanges
        if let pending = defaults.data(forKey: PendingCleanup.key) {
            do {
                pendingCleanup = try JSONDecoder().decode([PendingCleanup].self, from: pending)
            } catch {
                unreadableCleanupRecord = true
            }
        }
        var interruptedSignOut: WorkspaceConnection?
        if let stored = defaults.data(forKey: Self.key) {
            do {
                let connection = try JSONDecoder().decode(WorkspaceConnection.self, from: stored)
                if pendingCleanup.contains(where: { $0.connection.mayShareStore(with: connection) }) {
                    interruptedSignOut = connection
                } else {
                    onboarding.origin = connection.origin.absoluteString
                    storedConnection = connection
                    restore(connection)
                }
            } catch {
                startup = .failed(ConnectionFeedback.message(for: error))
            }
        }
        startCleanup(finishing: interruptedSignOut)
    }

    public var startupError: String? {
        guard case .failed(let message) = startup else { return nil }
        return message
    }

    public var isStarting: Bool { startup == .loading }
    public var requiresOnboarding: Bool { portfolio == nil && startup == .idle }
    public var canRetryStartup: Bool { startupError != nil && storedConnection != nil && connection == nil && !signOutInProgress && !pinInProgress }

    public var canSignOut: Bool { !requiresOnboarding }
    public var canLeaveWorkspace: Bool { !signOutInProgress && !pinInProgress && !checkingUnsentChanges }

    public var offlineDataNotice: String? {
        var notices = pendingCleanup.compactMap(\.notice)
        if unreadableCleanupRecord {
            notices.append(String(localized: "Taskoid could not read the pending cleanup record, so some offline data may still be on this device. Taskoid cannot identify that data for cleanup. If you recently installed an older version, update Taskoid before signing out or changing connections."))
        }
        if unreadableConnectionLeftData {
            notices.append(String(localized: "Taskoid could not read which workspace was connected, so its offline data may still be on this device. Reminders and widgets are cleared. To remove the data, connect to that workspace again and sign out. If you signed in to it with Taskoid, also revoke the old sign-in under Connected apps in Taskoid settings on the web."))
        }
        return notices.isEmpty ? nil : notices.joined(separator: "\n\n")
    }

    public var canFinishCleanup: Bool { pendingCleanup.contains { $0.notice != nil } }

    public struct LeavePrompt: Equatable, Sendable {
        public let warning: String?
    }

    public func signOutPrompt() async -> LeavePrompt? {
        guard canSignOut else { return nil }
        return await leavePrompt()
    }

    func switchPrompt() async -> LeavePrompt? {
        guard case .verified(let pinned) = onboarding.phase else { return nil }
        guard canSignOut, (connection ?? storedConnection)?.identity != pinned.identity else { return LeavePrompt(warning: nil) }
        guard let prompt = await leavePrompt(), onboarding.phase == .verified(pinned) else { return nil }
        return prompt
    }

    private func leavePrompt() async -> LeavePrompt? {
        guard canLeaveWorkspace else { return nil }
        checkingUnsentChanges = true
        defer { checkingUnsentChanges = false }
        let left = connection ?? storedConnection
        await waitUntilStarted()
        let warning = await unsentChangesWarning()
        guard canSignOut, !signOutInProgress, !pinInProgress, (connection ?? storedConnection)?.identity == left?.identity else { return nil }
        let notices = [warning, manualRevocationNotice].compactMap { $0 }
        return LeavePrompt(warning: notices.isEmpty ? nil : notices.joined(separator: "\n\n"))
    }

    private var manualRevocationNotice: String? {
        guard (connection ?? storedConnection)?.authorization == .oauth else { return nil }
        return String(localized: "If Taskoid cannot read the saved sign-in, cannot reach the server, or is interrupted during sign-out or a workspace switch, remove the old sign-in under Connected apps in Taskoid settings on the web.")
    }

    private func unsentChangesWarning() async -> String? {
        guard let repository = tasks?.repository,
              let items = try? await readUnsyncedChanges(repository).items else {
            return String(localized: "Taskoid could not check for unsent changes. If there are any, they stay on this device. Connect to this workspace again to send or review them.")
        }
        let waiting = items.count { $0.state == .queued || $0.state == .attempted }
        let stuck = items.count - waiting
        var warnings: [String] = []
        if waiting > 0 {
            warnings.append(String(localized: "Unsent changes: \(waiting). They stay on this device until you connect to this workspace again. Then they are sent, or shown under Unsynced."))
        }
        if stuck > 0 {
            warnings.append(String(localized: "Changes Taskoid cannot send on its own: \(stuck). They stay on this device. To review them, connect to this workspace again and open Unsynced."))
        }
        return warnings.isEmpty ? nil : warnings.joined(separator: "\n\n")
    }

    public func retryStartup() {
        guard canRetryStartup, let storedConnection else { return }
        restore(storedConnection)
    }

    public func waitUntilStarted() async {
        await startupTask?.value
    }

    private func restore(_ stored: WorkspaceConnection) {
        startup = .loading
        let id = UUID()
        restoreID = id
        let credentials = currentCredentials()
        let cleanup = cleanupTask
        startupTask = Task { [weak self] in
            await cleanup?.value
            guard let self else { return }
            defer { startupTask = nil }
            do {
                let prepared = try await makeWorkspace(stored, credentials)
                guard id == restoreID, connection == nil else { return }
                let admitted = try admit(prepared, for: stored)
                if admitted != stored { defaults.set(try JSONEncoder().encode(admitted), forKey: Self.key) }
                install(admitted, prepared: prepared, now: { .now }, restoring: true)
                if syncRequestedDuringStartup { tasks?.pollNow() }
            } catch {
                guard id == restoreID else { return }
                startup = .failed(ConnectionFeedback.message(for: error))
            }
            syncRequestedDuringStartup = false
        }
    }

    private func currentCredentials() -> ConnectionCredentials {
        let current = credentials ?? liveCredentials()
        credentials = current
        return current
    }

    private func admit(_ prepared: Prepared, for connection: WorkspaceConnection) throws -> WorkspaceConnection {
        let installID = prepared.1?.installID
        guard connection.mayUseStore(installID) else { throw StoreMismatch() }
        var admitted = connection
        admitted.storeInstallID = installID ?? connection.storeInstallID
        guard !pendingCleanup.contains(where: { $0.connection.mayShareStore(with: admitted) }) else { throw CleanupPending() }
        return admitted
    }

    public var workspaceName: String? { connection?.name }
    public var workspaceSlug: String? { connection?.slug }
    public var originAddress: String? { connection?.origin.absoluteString }
    package var reminderStoreKey: StoreKey? { connection?.identity.key }

    public func dismissLinkedCapture() { linkedCapture = nil }

    private var backgroundRefreshTasks: MacTasksModel? {
        guard !signOutInProgress, !pinInProgress else { return nil }
        return tasks
    }

    public func isConnectedForBackgroundRefresh() async throws -> Bool {
        await waitUntilStarted()
        guard let tasks = backgroundRefreshTasks else { return false }
        let allowed = try await tasks.repository.engine.isBackgroundRefreshAllowed()
        return allowed && backgroundRefreshTasks === tasks
    }

    public func refreshIfConnected() async throws -> Bool {
        await waitUntilStarted()
        guard let tasks = backgroundRefreshTasks else { return false }
        return try await tasks.refreshInBackground()
    }

    public func startPolling(cadence: @escaping @MainActor @Sendable () -> PollingCadence) {
        pollingCadence = cadence
        restartPolling()
    }

    public func synchronizeNow() {
        if isStarting { syncRequestedDuringStartup = true }
        tasks?.pollNow()
        finishPendingCleanup()
    }

    public func flushPendingChanges() {
        tasks?.flushPendingChanges()
    }

    private func restartPolling() {
        pollingTask?.cancel()
        pollingTask = nil
        guard let pollingCadence, let tasks else { return }
        pollingTask = Task { await tasks.runPolling(cadence: pollingCadence) }
    }

    public func captureSaved() async { await tasks?.reload() }

    public func showEpic(_ id: String) {
        guard let portfolio, let tasks, tasks.contents?.accessRevoked != true else { return }
        tasks.destination = .portfolio
        portfolio.selectEpic(id)
    }

    public func setQuickAddForegroundActive(_ active: Bool) {
        quickAddForegroundActive = active
        updateQuickAddMonitor()
    }

    private func updateQuickAddMonitor() {
        if monitorQuickAdd && quickAddForegroundActive && !signOutInProgress { quickAdd?.start() }
        else { quickAdd?.pauseMonitoring() }
    }

    @discardableResult
    public func receiveDeepLink(_ url: URL, formPresented: Bool = false) -> Task<Void, Never>? {
        let deferred = isStarting
        let receivedTasks = tasks
        return receiveDeepLink(url, formPresented: formPresented) { [weak self] link in
            guard let self, let tasks, let portfolio else { throw DeepLinkRouter.NavigationError.connectWorkspace }
            guard deferred || tasks === receivedTasks else { throw CancellationError() }
            try await tasks.openDeepLink(link, portfolio: portfolio)
            try Task.checkCancellation()
            guard self.tasks === tasks else { throw CancellationError() }
        }
    }

    func receiveDeepLink(_ url: URL, formPresented: Bool,
                         navigate: @escaping @MainActor (DeepLink) async throws -> Void) -> Task<Void, Never>? {
        guard !signOutInProgress else { return nil }
        return deepLinkRouter.receive(url) { [weak self] link in
            await self?.waitUntilStarted()
            try Task.checkCancellation()
            guard let self else { throw CancellationError() }
            if case .add(let capture) = link {
                guard !formPresented, !connectionSettingsPresented, linkedCapture == nil, tasks?.showsSheet != true else {
                    throw DeepLinkRouter.NavigationError.formOpen
                }
                linkedCapture = LinkedCapture(fields: capture, workspace: connection?.identity)
                return
            }
            try await navigate(link)
            try Task.checkCancellation()
            dismissLinkedCapture()
        }
    }

    @discardableResult
    public func disconnect() async -> SignOutResult {
        guard !signOutInProgress, !pinInProgress else { return .notStarted }
        signOutInProgress = true
        backgroundRefreshInvalidated()
        defer {
            signOutInProgress = false
            if cleanupRequestedDuringSignOut { finishPendingCleanup() }
        }
        restoreID = UUID()
        await waitUntilStarted()
        await cleanupTask?.value

        let ended = connection ?? storedConnection
        let unreadable = ended == nil && startupError != nil
        if let ended {
            tasks?.repository.deselectWidgets()
            traces.hide(ended)
            setPendingCleanup(pendingCleanup.filter { !$0.covers(ended) } + [.init(connection: ended, cause: .signOutStarted)])
        }
        dismissLinkedCapture()
        onboarding.resetVerification()
        await stopSession()
        var leftBehind: PendingCleanup.Cause?
        if let ended {
            do throws(OfflineDataPurgeFailure) { try await purgeLocalData(of: ended) } catch { leftBehind = error.cause }
        }
        await tasks?.reminders?.purgeCachedContent()
        await traces.clear()
        credentials?.end()
        credentials = nil
        defaults.removeObject(forKey: Self.key)
        if let ended { settleCleanup(of: ended, leftBehind: leftBehind) }
        unreadableConnectionLeftData = unreadable
        closeSession()
        startup = .idle
        storedConnection = nil
        onboarding.origin = ""
        if let ended, ended.authorization == .oauth { await signOutCredentials(ended) }
        return unreadable || leftBehind != nil ? .dataLeftOnDevice : .signedOut
    }

    private func stopSession() async {
        deepLinkRouter.cancelNavigation()
        if let notice = deepLinkRouter.notice { deepLinkRouter.dismiss(notice) }
        portfolio?.stopForSignOut()
        quickAdd?.stop()
        await tasks?.stopForSignOut()
    }

    private func closeSession() {
        connection = nil
        portfolio = nil
        tasks = nil
        quickAdd = nil
        restartPolling()
    }

    private func purgeLocalData(of ended: WorkspaceConnection) async throws(OfflineDataPurgeFailure) {
        if connection != nil {
            do {
                try await tasks?.repository.purgeForSignOut()
                return
            } catch {}
        }
        try await reopenAndPurge(ended)
    }

    private func reopenAndPurge(_ ended: WorkspaceConnection) async throws(OfflineDataPurgeFailure) {
        do {
            let (_, repository, reminders) = try await makeWorkspace(ended, .ended())
            guard ended.mayUseStore(repository?.installID) else { throw OfflineDataPurgeFailure(cause: .unavailable) }
            try await repository?.purgeForSignOut()
            await reminders?.purgeCachedContent()
        } catch {
            throw OfflineDataPurgeFailure(cause: .init(error))
        }
    }

    private func setPendingCleanup(_ pending: [PendingCleanup]) {
        pendingCleanup = pending
        if pending.isEmpty {
            defaults.removeObject(forKey: PendingCleanup.key)
        } else if let encoded = try? JSONEncoder().encode(pending) {
            defaults.set(encoded, forKey: PendingCleanup.key)
        }
    }

    private func settleCleanup(of ended: WorkspaceConnection, leftBehind cause: PendingCleanup.Cause?) {
        setPendingCleanup(pendingCleanup.compactMap { entry in
            guard entry.covers(ended) else { return entry }
            return cause.map { PendingCleanup(connection: entry.connection, cause: $0) }
        })
    }

    @discardableResult
    public func finishPendingCleanup() -> Task<Void, Never>? {
        if let cleanupTask { return cleanupTask }
        cleanupRequestedDuringSignOut = signOutInProgress
        guard !signOutInProgress else { return nil }
        return startCleanup(finishing: nil)
    }

    @discardableResult
    private func startCleanup(finishing interruptedSignOut: WorkspaceConnection?) -> Task<Void, Never>? {
        guard !pendingCleanup.isEmpty else { return nil }
        if let interruptedSignOut { traces.hide(interruptedSignOut) }
        let startup = startupTask
        let task = Task {
            await startup?.value
            defer { cleanupTask = nil }
            if let interruptedSignOut { await finishSignOut(of: interruptedSignOut) }
            for pending in pendingCleanup where pending.connection.identity != connection?.identity {
                var cause: PendingCleanup.Cause?
                do throws(OfflineDataPurgeFailure) { try await reopenAndPurge(pending.connection) } catch { cause = error.cause }
                settleCleanup(of: pending.connection, leftBehind: cause)
            }
        }
        cleanupTask = task
        return task
    }

    private func finishSignOut(of ended: WorkspaceConnection) async {
        await traces.clear()
        if ended.authorization == .oauth { await signOutCredentials(ended) }
        defaults.removeObject(forKey: Self.key)
    }

    func submitLinkedCapture(_ capture: LinkedCapture, input: LinkedCaptureInput) async throws {
        func isCurrent() -> Bool {
            guard let boundWorkspace = capture.workspace else { return false }
            return boundWorkspace == connection?.identity && linkedCapture?.id == capture.id
        }
        guard let tasks, isCurrent() else { throw CancellationError() }
        try await tasks.submitLinkedCapture(input) { self.tasks === tasks && isCurrent() }
        if isCurrent() { dismissLinkedCapture() }
    }

    public func prepareOnboarding() {
        onboarding.origin = originAddress ?? onboarding.origin
        onboarding.resetVerification()
    }

    public func endOnboarding() { onboarding.resetVerification() }

    @discardableResult
    func pinWorkspace() async -> Bool {
        guard !signOutInProgress, !pinInProgress, let attempt = onboarding.verifiedAttempt else { return false }
        pinInProgress = true
        defer { pinInProgress = false }
        await waitUntilStarted()
        await finishPendingCleanup()?.value
        return await onboarding.pin(attempt) { verified, staged, beginCommit in
            var pinned = verified
            pinned.grantID = staged?.grantID
            let next = staged ?? liveCredentials()
            let ended = connection ?? storedConnection
            if let ended, ended.identity == pinned.identity { pinned.storeInstallID = ended.storeInstallID }
            let prepared: Prepared
            (pinned, prepared) = try await open(pinned, credentials: next)
            let encoded = try JSONEncoder().encode(pinned)
            try beginCommit()

            let replacedGrant: OAuthGrant?
            if let ended {
                replacedGrant = try await leave(ended, for: pinned, committing: next)
            } else {
                if startupError != nil {
                    unreadableConnectionLeftData = true
                    await traces.clear()
                }
                replacedGrant = try next.commit(replacing: credentials)
            }
            credentials = next
            defaults.set(encoded, forKey: Self.key)
            install(pinned, prepared: prepared, now: { .now })

            if let replacedGrant { await next.revoke(replacedGrant) }
            let grantStaysInUse = pinned.authorization == .oauth && pinned.origin == ended?.origin
            if let ended, ended.authorization == .oauth, !grantStaysInUse { await signOutCredentials(ended) }
        }
    }

    private func open(_ pinned: WorkspaceConnection,
                      credentials: ConnectionCredentials) async throws -> (WorkspaceConnection, Prepared) {
        do {
            let prepared = try await makeWorkspace(pinned, credentials)
            return try (admit(prepared, for: pinned), prepared)
        } catch let error as StoreMismatch {
            throw error
        } catch {
            throw pendingCleanup.contains { $0.connection.identity == pinned.identity } ? CleanupPending() : error
        }
    }

    private func leave(_ ended: WorkspaceConnection, for pinned: WorkspaceConnection,
                       committing next: ConnectionCredentials) async throws -> OAuthGrant? {
        backgroundRefreshInvalidated()
        await stopSession()
        do {
            if ended.identity != pinned.identity {
                try await purgeLocalData(of: ended)
                await tasks?.reminders?.purgeCachedContent()
            }
            return try next.commit(replacing: credentials)
        } catch {
            await resume(ended)
            throw error
        }
    }

    private func resume(_ ended: WorkspaceConnection) async {
        do {
            let prepared = try await makeWorkspace(ended, currentCredentials())
            install(try admit(prepared, for: ended), prepared: prepared, now: { .now }, restoring: true)
        } catch {
            closeSession()
            storedConnection = ended
            startup = .failed(ConnectionFeedback.message(for: error))
        }
    }

    func install(_ pinned: WorkspaceConnection, persist: Bool, now: @escaping @Sendable () -> Date = { .now }) async throws {
        await waitUntilStarted()
        guard connection == nil else { throw SyncError.busy }
        let prepared = try await makeWorkspace(pinned, currentCredentials())
        guard connection == nil else { throw SyncError.busy }
        let admitted = try admit(prepared, for: pinned)
        if persist { defaults.set(try JSONEncoder().encode(admitted), forKey: Self.key) }
        install(admitted, prepared: prepared, now: now)
    }

    func install(_ pinned: WorkspaceConnection, prepared: Prepared, now: @escaping @Sendable () -> Date, restoring: Bool = false) {
        let (repository, taskRepository, scheduler) = prepared
        if connection?.withoutBindings != pinned.withoutBindings && !restoring {
            deepLinkRouter.cancelNavigation()
            dismissLinkedCapture()
        }
        let timeline = PortfolioModel(repository: repository, timezone: pinned.timezone, weekStart: pinned.weekStart, now: now)
        portfolio = timeline
        tasks?.repository.deselectWidgets()
        taskRepository?.selectWidgets()
        tasks = taskRepository.map { repository in
            MacTasksModel(repository: repository, timezone: pinned.timezone, now: now, reminders: scheduler,
                          syncActivity: syncActivity, onRevoked: { @MainActor [weak timeline] in
                timeline?.clearRevokedData()
                timeline?.refresh()
            })
        }
        let draft = connection?.identity == pinned.identity ? quickAdd?.text : nil
        quickAdd?.stop()
        quickAdd = taskRepository.map { QuickAddModel(engine: $0.engine, now: now) }
        if let draft { quickAdd?.text = draft }
        updateQuickAddMonitor()
        connection = pinned
        storedConnection = pinned
        startup = .ready
        restartPolling()
    }
}

#if DEBUG
extension MacWorkspaceModel {
    public static func uiTestFixture(environment: [String: String], defaults: UserDefaults) throws -> MacWorkspaceModel {
        try makeUITestFixture(environment: environment, defaults: defaults).workspace
    }

    public static func iosWorkspaceTestFixture(environment: [String: String], offline: Bool) async throws -> MacWorkspaceModel {
        guard let defaults = UserDefaults(suiteName: "taskoid-ios-workspace-\(UUID())") else { throw SyncError.invalidCommand }
        let (workspace, transport) = try makeUITestFixture(environment: environment, defaults: defaults)
        guard let tasks = workspace.tasks else { throw SyncError.invalidCommand }
        try await tasks.repository.synchronize(poll: false)
        if offline { await transport.goOffline() }
        await tasks.reload()
        return workspace
    }

    private static func makeUITestFixture(environment: [String: String], defaults: UserDefaults) throws
        -> (workspace: MacWorkspaceModel, transport: WorkspaceUITestTransport) {
        let id = UUID().uuidString
        guard let origin = URL(string: "https://taskoid.example.test"),
              let snapshot = environment["TASKOID_TEST_SNAPSHOT"],
              let conflict = environment["TASKOID_TEST_CONFLICT"],
              let overview = environment["TASKOID_TEST_OVERVIEW"] else { throw SyncError.invalidCommand }
        let pinned = WorkspaceConnection(origin: origin, principalID: "test-owner", workspaceID: "test-workspace",
                                         slug: "ui-tests", name: "Test workspace", timezone: "UTC", weekStart: 1)
        let folder = FileManager.default.temporaryDirectory.appending(component: "taskoid-ui-test-\(id)")
        let path = folder.appending(component: "store.sqlite")
        let store = try GRDBTaskoidStore.open(at: path, identity: pinned.identity)
        let transport = try WorkspaceUITestTransport(scope: pinned.identity, snapshot: Data(snapshot.utf8),
                                                     afterConflict: Data(conflict.utf8), overview: Data(overview.utf8))
        let now: @Sendable () -> Date = { Date(timeIntervalSince1970: 1_767_312_000) }
        let makeWorkspace: (WorkspaceConnection) throws -> (PortfolioRepository, WorkspaceRepository?) = { _ in
            try (PortfolioRepository(store: store, transport: transport),
                 WorkspaceRepository(store: store, transport: transport, timezone: pinned.timezone, clock: .init(now: now)))
        }
        let model = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(discover: { _ in pinned }),
                                      makeWorkspace: makeWorkspace)
        let (portfolio, tasks) = try makeWorkspace(pinned)
        model.install(pinned, prepared: (portfolio, tasks, nil), now: now)
        return (model, transport)
    }
}
#endif

enum ConnectionFeedback {
    static func message(for error: any Error) -> String {
        if error is OfflineDataPurgeFailure {
            return String(localized: "Taskoid could not clear the offline data of the connected workspace, so it did not switch. Try again, or sign out first.")
        }
        if error is CleanupPending {
            return String(localized: "Taskoid did not connect, because old offline data from this workspace is still on this device and could not be removed. Try again. If a newer version of Taskoid saved the data, update Taskoid first.")
        }
        if error is StoreMismatch {
            return String(localized: "Taskoid could not open the offline data this workspace uses on this device. Try again. If that does not help, sign out and connect again. Unsent changes stay on this device.")
        }
        if let failure = error as? OAuthFailure { return message(for: failure) }
        guard let error = error as? SyncError else { return String(localized: "Taskoid could not open or update its local data.") }
        switch error {
        case .invalidOrigin: return String(localized: "Enter a server origin, without credentials, a path, or a query.")
        case .httpsRequired: return String(localized: "Use an HTTPS origin. Debug builds allow HTTP only on loopback.")
        case .network, .problem(.unavailable): return String(localized: "The server is unreachable. Check your Tailscale connection and the server address.")
        case .problem(.tailnetIdentityUnavailable): return String(localized: "The server could not verify your Tailscale identity. Try again when the service is available.")
        case .problem(.signInDenied): return String(localized: "This Together account is not the owner of this Taskoid server. Sign in with the owner's account.")
        case .problem(.signInUnavailable): return String(localized: "Together sign-in is unavailable on this server. Its operator has to restore it before anyone can sign in.")
        case .httpDenial: return String(localized: "The server response could not confirm workspace access. Try again or check the connection settings.")
        case .accessLost, .scopeMismatch, .problem(.unauthorized), .problem(.authRequired), .problem(.forbidden),
             .problem(.insufficientScope), .problem(.workspaceNotFound):
            return String(localized: "The server did not grant access to this workspace. Check the Tailscale owner and pinned connection.")
        case .credentialsUnavailable: return String(localized: "Taskoid cannot read your sign-in from the Keychain right now. Unlock your device or Keychain, then try again. Your offline data and unsent changes are kept.")
        case .signInRequired: return String(localized: "Your Taskoid sign-in has ended. Open the connection settings and sign in again.")
        case .busy: return String(localized: "This task has a change waiting to sync.")
        case .superseded: return String(localized: "Workspace access changed during the request. Refresh to try again.")
        default: return String(localized: "Taskoid could not read this data from the server. Try again.")
        }
    }

    private static func message(for failure: OAuthFailure) -> String {
        switch failure {
        case .authorizationDenied: String(localized: "Sign-in was declined in the browser.")
        case .serverUnavailable: String(localized: "The server is unreachable. Check your connection and the server address.")
        case .signInRequired: String(localized: "Your Taskoid sign-in has ended. Sign in again.")
        case .keychain: String(localized: "Taskoid could not keep the sign-in in the Keychain.")
        case .invalidCallback, .stateMismatch, .issuerMismatch, .insecureEndpoint, .invalidMetadata, .unsupportedServer:
            String(localized: "Taskoid could not verify the sign-in response. Try again.")
        default: String(localized: "Sign-in did not complete. Try again.")
        }
    }
}

struct SignInGuidance: Equatable {
    static var togetherOnlyMessage: String {
        String(localized: "This server accepts only Together sign-in in a browser. The app connects through the server's Tailscale address; enter that address instead.")
    }

    let message: String
    let browserSignIn: URL?

    init(message: String, browserSignIn: URL?) {
        self.message = message
        self.browserSignIn = browserSignIn
    }

    init(after error: any Error, options: SignInOptions, origin: URL?) {
        let fallback = ConnectionFeedback.message(for: error)
        guard Self.consultsServer(after: error), options != .dormant, let origin else {
            self.init(message: fallback, browserSignIn: nil)
            return
        }
        let browserSignIn = try? options.browserSignInURL(origin: origin)
        self.init(message: options.policy == .togetherOnly ? Self.togetherOnlyMessage : fallback, browserSignIn: browserSignIn)
    }

    static func consultsServer(after error: any Error) -> Bool {
        switch error as? SyncError {
        case .accessLost, .httpDenial, .problem(.unauthorized), .problem(.authRequired), .problem(.forbidden),
             .problem(.insufficientScope):
            true
        default:
            false
        }
    }
}
