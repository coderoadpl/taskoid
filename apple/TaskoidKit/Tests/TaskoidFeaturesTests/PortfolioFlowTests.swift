import Foundation
import SwiftUI
import Synchronization
import TaskoidStore
import TaskoidSync
import TaskoidSystem
import Testing
@testable import TaskoidFeatures

@MainActor
struct PortfolioFlowTests {
    @Test func rendersPersistedCacheWhenThePortfolioTransportGoesOffline() async throws {
        let fixture = try FlowFixture()
        defer { fixture.removeFiles() }
        let transport = StubPortfolioTransport(scope: fixture.connection.identity)
        let model = try fixture.model(transport: transport)
        await model.load()
        #expect(model.state == .synced)
        #expect(await transport.portfolioRequests == [.init(from: "2026-11-01", through: "2027-01-31")])

        await transport.setFailure(.network, whileVerifying: false)
        let relaunched = try fixture.model(transport: transport)
        await relaunched.load()
        #expect(relaunched.state == .offline)
        let layout = PortfolioLayout(window: relaunched.window, width: 620, today: relaunched.today, data: relaunched.data)
        #expect(layout.hitTest(point: .init(x: 200, y: 50))?.epicID == "epic")
        #expect(CompactPortfolioSection.sections(in: layout).first?.bars.first?.source.name == "Release")

        await transport.setFailure(.network, whileVerifying: true)
        relaunched.move(1)
        #expect(relaunched.state == .loading && relaunched.data != nil)
        await relaunched.load()
        #expect(relaunched.state == .offline && relaunched.data != nil)
        relaunched.move(1)
        #expect(relaunched.state == .loading && relaunched.data == nil)
        await relaunched.load()
        #expect(relaunched.state == .offline && relaunched.data == nil)
        relaunched.jumpToToday()
        #expect(relaunched.window.visible.from == "2026-12-01")
    }

    @Test func compactRowsWithoutEpicsKeepDistinctIDsAcrossWindows() throws {
        let january = try #require(TimelineDay(iso: "2026-01-03"))
        let february = try #require(TimelineDay(iso: "2026-02-03"))
        let data = PortfolioData(timezone: "UTC", groups: [.init(id: "project", key: "P", name: "Project", bars: [
            .init(epicID: nil, ref: nil, name: "Unplanned", start: january.iso, end: january.iso, endSource: "projected",
                  percent: nil, blocked: false, ticks: []),
            .init(epicID: nil, ref: nil, name: "Unplanned", start: february.iso, end: february.iso, endSource: "projected",
                  percent: nil, blocked: false, ticks: []),
        ])])
        let quarter = PortfolioLayout(window: .init(zoom: .quarter, anchor: january, weekStart: 1), width: 1, today: january, data: data)
        let month = PortfolioLayout(window: .init(zoom: .month, anchor: february, weekStart: 1), width: 1, today: january, data: data)
        let rows = try #require(CompactPortfolioSection.sections(in: quarter).first).bars
        let visible = try #require(CompactPortfolioSection.sections(in: month).first).bars
        #expect(Set(rows.map(\.compactID)).count == 2)
        #expect(visible.map(\.compactID) == Array(rows.map(\.compactID).suffix(1)))
    }

    @Test func zoomShowsPersistedCacheBeforeStartingTheNetworkRead() async throws {
        let fixture = try FlowFixture()
        defer { fixture.removeFiles() }
        let transport = StubPortfolioTransport(scope: fixture.connection.identity)
        let original = try fixture.model(transport: transport)
        await original.load()
        #expect(original.state == .synced)

        let relaunched = try fixture.model(transport: transport)
        relaunched.zoom = .week
        #expect(relaunched.state == .loading && relaunched.data == nil)
        await transport.beforeNextPortfolioRead {
            await MainActor.run {
                #expect(relaunched.state == .loading)
                #expect(relaunched.data?.groups.first?.bars.first?.epicID == "epic")
            }
        }
        await transport.setFailure(.network, whileVerifying: false)
        await relaunched.load()
        #expect(relaunched.state == .offline && relaunched.data != nil)
    }

    @Test func supersededPortfolioReadRetriesWithoutClosingTheInspector() async throws {
        let fixture = try FlowFixture()
        defer { fixture.removeFiles() }
        let transport = StubPortfolioTransport(scope: fixture.connection.identity)
        let model = try fixture.model(transport: transport)
        await model.load()
        model.select(try #require(model.data?.groups.first?.bars.first))
        await model.loadInspection()

        let store = try fixture.store()
        await transport.beforeNextPortfolioRead {
            try await store.write { transaction in
                try transaction.setMeta(.accessEpoch, UUID().uuidString)
            }
            await MainActor.run {
                #expect(model.state == .loading)
                #expect(model.data != nil && model.selectedID == "epic")
                #expect(model.inspection?.workLogs.items.map(\.id) == ["work-log"])
            }
        }
        await model.load()
        #expect(await transport.portfolioRequests.count == 3)
        #expect(model.state == .synced && model.data != nil && model.selectedID == "epic")
        #expect(model.inspection?.workLogs.items.map(\.id) == ["work-log"])
        #expect(model.inspectionError == nil)

        await transport.setFailure(.superseded, whileVerifying: false)
        await model.load()
        #expect(await transport.portfolioRequests.count == 5)
        #expect(model.state == .failed(ConnectionFeedback.message(for: SyncError.superseded)))
        #expect(model.data != nil && model.selectedID == "epic" && model.inspection != nil)
    }

    @Test func iosRoutesTabsAndEpicAndDoesNotSaveIncomingCapture() async throws {
        let fixture = try FlowFixture()
        defer { fixture.removeFiles() }
        let suite = "taskoid-ios-routing-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let transport = StubPortfolioTransport(scope: fixture.connection.identity)
        let workspace = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel()) { _ in
            try fixture.repository(transport: transport)
        }
        try await workspace.install(fixture.connection, persist: true)
        let navigation = IOSWorkspaceNavigation(workspace: workspace)
        let portfolio = try #require(workspace.portfolio)
        #expect(navigation.tab == .portfolio)
        #expect(!navigation.onboardingPresented)
        #expect(IOSWorkspaceTab.allCases == [.portfolio, .overview, .inbox, .projects, .settings])
        for (view, tab) in [(DeepLink.View.inbox, IOSWorkspaceTab.inbox), (.portfolio, .portfolio), (.overview, .overview)] {
            await navigation.receive(try #require(DeepLink.view(view).url))?.value
            #expect(navigation.tab == tab)
        }
        let epicID = "epc_01arz3ndektsv4rrffq69g5fav"
        await navigation.receive(try #require(DeepLink.epic(epicID).url))?.value
        #expect(navigation.tab == .portfolio && portfolio.selectedID == epicID)
        #expect(await transport.inspectorRequests == ["summary:\(epicID)"])

        let fields = DeepLink.Capture(title: "Review release", project: "APP", due: "2026-12-11")
        await navigation.receive(try #require(DeepLink.add(fields).url))?.value
        #expect(workspace.linkedCapture?.fields == fields)
        #expect(try await fixture.store().outbox.entries().isEmpty)
        #expect(try navigation.receive(#require(URL(string: "taskoid://view/unrecognized"))) == nil)
        #expect(workspace.deepLinkRouter.notice != nil && workspace.linkedCapture?.fields == fields)
        #expect(navigation.tab == .portfolio && portfolio.selectedID == epicID)
    }

    @Test func signOutPurgesTheWorkspaceOnDiskAndReplaysOneOfflineCreateAfterReconnecting() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let store = fixture.store
        let identity = store.identity
        let connection = WorkspaceConnection(origin: try #require(URL(string: identity.origin)), principalID: identity.principalId,
                                             workspaceID: identity.workspaceId, slug: "acme", name: "Fixture", timezone: "UTC", weekStart: 1)
        let suite = "taskoid-sign-out-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let activeStore = ActiveStoreKey(suiteName: suite)
        let center = InMemoryNotificationCenterClient(status: .authorized)
        let scheduler = ReminderScheduler(store: store, center: center, now: { WorkspaceFixture.now.addingTimeInterval(-3600) })
        let reloads = Mutex(0)
        let effects = scheduler.syncEffects(chaining: .init(widgetsChanged: { reloads.withLock { $0 += 1 } }))
        let transport = StubPortfolioTransport(scope: identity, projectName: "Confidential project")
        let portfolioRepository = try PortfolioRepository(store: store, transport: transport)
        let workspace = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(), monitorQuickAdd: false, assemble: { _ in
            try (portfolioRepository, WorkspaceRepository(store: store, transport: fixture.transport, timezone: "UTC",
                                                         clock: .init { WorkspaceFixture.now }, activeStore: activeStore, effects: effects), scheduler)
        })
        let now = try Date.ISO8601FormatStyle().parse("2026-12-10T12:00:00Z")
        try await workspace.install(connection, persist: true, now: { now })
        let navigation = IOSWorkspaceNavigation(workspace: workspace)
        let portfolio = try #require(workspace.portfolio)
        let tasks = try #require(workspace.tasks)
        let window = portfolio.window
        activeStore.activate(identity.key)
        try await tasks.repository.synchronize(poll: false)
        await portfolio.load()
        portfolio.select(try #require(portfolio.data?.groups.first?.bars.first))
        await portfolio.loadInspection()
        #expect(portfolio.inspection != nil)
        let before = try await store.workspaceProjection()
        let meta = try await store.meta()
        let epoch = try #require(meta[.accessEpoch])
        #expect(meta[.receiptBinding] != nil && meta[.cursorSeq] != nil)
        #expect(before.tasks.contains { $0.title == "Sensitive title" } && !before.comments.isEmpty)
        #expect(try await portfolioRepository.cachedWindow(visible: window.visible) != nil)
        #expect(try await store.readModel(kind: "overview", key: "") != nil)
        #expect(try await !store.widgetSnapshot(.today).rows.isEmpty)
        #expect(await !center.pendingNotificationRequests().isEmpty)
        let reloadsBefore = reloads.withLock { $0 }

        let readStarted = AsyncStream<Void>.makeStream()
        let readResume = AsyncStream<Void>.makeStream()
        defer { readResume.continuation.finish() }
        await transport.beforeNextPortfolioRead {
            readStarted.continuation.finish()
            for await _ in readResume.stream { }
        }
        let staleRead = Task { try await portfolioRepository.load(visible: window.visible, expanded: window.expanded, slot: .month) }
        for await _ in readStarted.stream { }

        let syncStarted = AsyncStream<Void>.makeStream()
        let syncResume = AsyncStream<Void>.makeStream()
        defer { syncResume.continuation.finish() }
        await fixture.transport.onNextOverview {
            syncStarted.continuation.finish()
            for await _ in syncResume.stream { }
            #expect(Task.isCancelled)
        }
        navigation.select(.settings)
        let sync = Task { await navigation.syncNow() }
        for await _ in syncStarted.stream { }

        await fixture.transport.setVerification(.network)
        try await tasks.repository.createLinkedTask(title: "Created offline", projectID: nil, due: nil)
        let entry = try #require(try await store.outbox.entries().first)
        #expect(entry.kind == .createTask && entry.state == .queued)
        #expect(await fixture.transport.attempts.isEmpty)
        await navigation.signOut()
        await sync.value
        readResume.continuation.finish()
        await #expect(throws: CancellationError.self) { try await staleRead.value }
        #expect(await transport.portfolioRequests.count == 2)
        #expect(navigation.tab == .portfolio && defaults.data(forKey: MacWorkspaceModel.key) == nil)
        #expect(workspace.portfolio == nil && workspace.tasks == nil && portfolio.data == nil && portfolio.inspection == nil)
        #expect(tasks.contents == nil && !tasks.syncing)
        #expect(activeStore.current == nil && reloads.withLock { $0 } == reloadsBefore + 1)
        #expect(await center.pendingNotificationRequests().isEmpty)
        #expect(await center.deliveredPurges == 1)

        let reopened = try GRDBTaskoidStore.open(at: store.databaseURL, identity: identity,
                                                 options: .init(observesSuspensionNotifications: false))
        defer { try? reopened.close() }
        let after = try await reopened.workspaceProjection()
        #expect(after.projects.isEmpty && after.statuses.isEmpty && after.tasks.isEmpty && after.comments.isEmpty)
        #expect(!after.hasSnapshot && after.accessEpoch != epoch)
        let signedOutMeta = try await reopened.meta()
        #expect(signedOutMeta[.cursorSeq] == nil && signedOutMeta[.receiptBinding] == nil)
        let cached = try PortfolioRepository(store: reopened, transport: transport)
        #expect(try await cached.cachedWindow(visible: window.visible) == nil)
        #expect(try await reopened.readModel(kind: "portfolio-window-v1", key: "month") == nil)
        #expect(try await reopened.readModel(kind: "overview", key: "") == nil)
        for kind in WidgetKind.allCases {
            #expect(try await reopened.widgetSnapshot(kind).rows.isEmpty)
        }
        #expect(try await reopened.outbox.entries().map(\.clientMutationId) == [entry.clientMutationId])

        HTTPPortfolioFixture.replayPosts.withLock { $0.removeAll() }
        defer { HTTPPortfolioFixture.replayPosts.withLock { $0.removeAll() } }
        let session = HTTPPortfolioFixture.session()
        defer { session.invalidateAndCancel() }
        let replay = try HTTPSyncTransport(scope: identity, workspaceSlug: connection.slug, sessionID: UUID(), host: "test", session: session)
        let reconnected = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel()) { _ in
            try (PortfolioRepository(store: reopened, transport: replay),
                 WorkspaceRepository(store: reopened, transport: replay, timezone: "UTC", clock: .init { WorkspaceFixture.now }))
        }
        try await reconnected.install(connection, persist: true)
        let repository = try #require(reconnected.tasks?.repository)
        try await repository.synchronize(poll: false)
        #expect(try await reopened.outbox.entries().isEmpty)
        #expect(HTTPPortfolioFixture.replayPosts.withLock { $0 } == [entry.clientMutationId])
    }

    @Test func verifiedAccessLossPurgesSensitiveCacheAndPreventsSubsequentOfflineReuse() async throws {
        let fixture = try FlowFixture()
        defer { fixture.removeFiles() }
        let transport = StubPortfolioTransport(scope: fixture.connection.identity, projectName: "Confidential project")
        let model = try fixture.model(transport: transport)
        await model.load()
        #expect(model.data?.groups.first?.name == "Confidential project")
        model.select(try #require(model.data?.groups.first?.bars.first))
        await model.loadInspection()
        #expect(model.inspection != nil)
        await transport.setFailure(.httpDenial(status: 403), whileVerifying: true)
        await model.load()
        #expect(model.data == nil && model.selectedID == nil && model.inspection == nil)
        let store = try fixture.store()
        #expect(try await store.readModel(kind: "portfolio-window-v1", key: "month") == nil)
        #expect(try await store.meta()[.accessRevoked] == "true")
        await transport.setFailure(.network, whileVerifying: true)
        let restarted = try fixture.model(transport: transport)
        await restarted.load()
        let compact = PortfolioLayout(window: restarted.window, width: 1, today: restarted.today, data: restarted.data)
        #expect(CompactPortfolioSection.sections(in: compact).isEmpty)
    }

    @Test func selectionLoadsEpicDetailTasksAndWorkLogsAndPagesByEpicID() async throws {
        let fixture = try FlowFixture()
        defer { fixture.removeFiles() }
        let transport = StubPortfolioTransport(scope: fixture.connection.identity)
        let model = try fixture.model(transport: transport)
        await model.load()
        model.select(try #require(model.data?.groups.first?.bars.first))
        #expect(model.selectedID == "epic")
        await model.loadInspection()
        let inspection = try #require(model.inspection)
        #expect(inspection.summary.ref == "E-1")
        #expect(inspection.tasks.items.map(\.title) == ["Verify the release"])
        #expect(inspection.workLogs.items.map(\.id) == ["work-log"])
        #expect(await transport.inspectorRequests == ["summary:epic", "tasks:epic:first", "worklogs:epic:first"])
        await model.loadMoreWorkLogs()
        #expect(await transport.inspectorRequests.contains("worklogs:epic:next"))
        #expect(model.inspection?.workLogs.items.map(\.id) == ["work-log", "work-log-2"])
        #expect(model.inspection?.workLogs.nextCursor == nil)
        model.select(nil)
        #expect(model.selectedID == nil && model.inspection == nil)
    }

    @Test func refreshRequestsNewDetailAndWorkLogsForTheOpenInspector() async throws {
        let fixture = try FlowFixture()
        defer { fixture.removeFiles() }
        let transport = StubPortfolioTransport(scope: fixture.connection.identity)
        let model = try fixture.model(transport: transport)
        await model.load()
        model.select(try #require(model.data?.groups.first?.bars.first))
        await model.loadInspection()
        let previousRequest = model.inspectionRequest
        #expect(model.inspection?.summary.name == "Release")
        #expect(model.inspection?.workLogs.items.map(\.id) == ["work-log"])

        await transport.updateInspection()
        model.refresh()
        #expect(model.inspectionRequest != previousRequest)
        #expect(model.selectedID == "epic" && model.loadingInspection)
        #expect(model.inspection?.summary.name == "Release")
        #expect(model.inspection?.workLogs.items.map(\.id) == ["work-log"])
        await model.loadInspection()
        #expect(model.selectedID == "epic" && !model.loadingInspection)
        #expect(model.inspection?.summary.name == "Updated release")
        #expect(model.inspection?.workLogs.items.map(\.id) == ["work-log-updated"])
    }

    @Test func openThreadUsesTheExactHTTPSURLAndRejectsOtherSchemes() throws {
        let recorder = ActionRecorder()
        let actions = WorkLogActions(links: recorder, pasteboard: recorder)
        let url = "https://app.t3.codes/threads/env%2Fname/thread?return=%2Fportfolio"
        #expect(actions.perform(.url(url)))
        #expect(recorder.opened == [try #require(URL(string: url))])
        #expect(!actions.perform(.url("file:///Applications/Terminal.app")))
        #expect(!actions.perform(.url("https://user:pass@app.t3.codes/threads/environment/thread")))
        #expect(recorder.opened.count == 1 && recorder.copied.isEmpty)
    }

    @Test func swiftUILinkAdapterPassesOnlyValidatedURLsToTheEnvironmentAction() throws {
        let recorder = ActionRecorder()
        let action = OpenURLAction { url in
            _ = recorder.open(url)
            return .handled
        }
        let actions = WorkLogActions(links: SwiftUILinkOpener(action: action, rejected: { Issue.record("HTTPS link rejected") }),
                                     pasteboard: recorder)
        let url = "https://app.t3.codes/threads/env/thread"
        #expect(actions.perform(.url(url)))
        #expect(!actions.perform(.url("taskoid://add?title=No")))
        #expect(actions.perform(.terminal(["tool", "resume", "session-1"])))
        #expect(recorder.opened == [try #require(URL(string: url))])
        #expect(recorder.copied == ["tool resume session-1"])
    }

    @Test func workLogActionTitlesDistinguishResumeCommandsFromCopiedIDsAndLinks() {
        #expect(WorkLogActions.buttonTitle(for: .terminal(["codex", "resume", "session-1"])) == "Copy resume command")
        #expect(WorkLogActions.buttonTitle(for: .copy("thread-id", label: "T3 Code thread id")) == "Copy ID")
        #expect(WorkLogActions.buttonTitle(for: .copy("https://app.t3.codes/threads/env/thread", label: "Thread link")) == "Copy link")
    }

    @Test func terminalAndCopyUseOnlyThePasteboard() {
        let recorder = ActionRecorder()
        let actions = WorkLogActions(links: recorder, pasteboard: recorder)
        #expect(actions.perform(.terminal(["codex", "resume", "session-1"])))
        #expect(actions.perform(.terminal(["tool", "A B", "", "x'; $(whoami)"])))
        #expect(actions.perform(.copy("thread-id", label: "Thread ID")))
        #expect(!actions.perform(.terminal([])))
        #expect(recorder.opened.isEmpty)
        #expect(recorder.copied == ["codex resume session-1", "tool 'A B' '' 'x'\\''; $(whoami)'", "thread-id"])
    }

    @Test func onboardingChecksMeWithoutATenantThenPinsTheVerifiedWorkspace() async throws {
        let fixture = try FlowFixture()
        defer { fixture.removeFiles() }
        let session = HTTPPortfolioFixture.session()
        defer { session.invalidateAndCancel() }
        let onboarding = OnboardingModel { try await WorkspaceConnection.discover($0, session: session) }
        let defaults = try #require(UserDefaults(suiteName: "TaskoidTest.\(UUID().uuidString)"))
        defer { defaults.removeObject(forKey: MacWorkspaceModel.key) }
        let transport = StubPortfolioTransport(scope: fixture.connection.identity)
        let makeRepository: (WorkspaceConnection) throws -> PortfolioRepository = { connection in
            #expect(connection == fixture.connection)
            return try fixture.repository(transport: transport)
        }
        let workspace = MacWorkspaceModel(defaults: defaults, onboarding: onboarding, makeRepository: makeRepository)
        onboarding.origin = "http://taskoid.invalid"
        await onboarding.verify()
        #expect(onboarding.phase == .failed("Use an HTTPS origin. Debug builds allow HTTP only on loopback."))
        await workspace.pinWorkspace()
        #expect(workspace.portfolio == nil && defaults.data(forKey: MacWorkspaceModel.key) == nil)
        onboarding.origin = "  HTTPS://TASKOID.invalid:443/  "
        await onboarding.verify()
        #expect(onboarding.phase == .verified(fixture.connection))
        #expect(defaults.data(forKey: MacWorkspaceModel.key) == nil)
        await workspace.pinWorkspace()
        #expect(workspace.workspaceSlug == "pinned" && workspace.portfolio != nil)
        let relaunched = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(), makeRepository: makeRepository)
        #expect(relaunched.isStarting && !relaunched.requiresOnboarding)
        await relaunched.waitUntilStarted()
        #expect(relaunched.startup == .ready)
        #expect(relaunched.originAddress == "https://taskoid.invalid")
        #expect(relaunched.workspaceName == "Pinned Workspace" && relaunched.portfolio != nil)
    }

    @Test func httpTransportSendsPinnedTenantAndEpicIDOnWorkLogReads() async throws {
        let fixture = try FlowFixture()
        defer { fixture.removeFiles() }
        let session = HTTPPortfolioFixture.session()
        defer { session.invalidateAndCancel() }
        let transport = try HTTPSyncTransport(scope: fixture.connection.identity, workspaceSlug: fixture.connection.slug,
                                               sessionID: UUID(), host: "test", session: session)
        let page = try await transport.epicWorkLogs(epicID: "epic/with+space ", cursor: "cursor-next")
        #expect(page.items.isEmpty && page.nextCursor == nil)
    }
}

@MainActor
private final class ActionRecorder: LinkOpener, PasteboardWriter {
    private(set) var opened: [URL] = []
    private(set) var copied: [String] = []

    func open(_ url: URL) -> Bool {
        opened.append(url)
        return true
    }

    func write(_ value: String) -> Bool {
        copied.append(value)
        return true
    }
}

private struct FlowFixture {
    let directory = FileManager.default.temporaryDirectory.appending(path: "Taskoid-Portfolio-\(UUID().uuidString)")
    let connection: WorkspaceConnection

    init() throws {
        connection = .init(origin: try #require(URL(string: "https://taskoid.invalid")), principalID: "person",
                           workspaceID: "workspace", slug: "pinned", name: "Pinned Workspace", timezone: "UTC", weekStart: 1)
    }

    func removeFiles() { try? FileManager.default.removeItem(at: directory) }

    func store() throws -> GRDBTaskoidStore {
        try .open(at: directory.appending(path: "portfolio.sqlite"), identity: connection.identity)
    }

    func repository(transport: StubPortfolioTransport) throws -> PortfolioRepository {
        try .init(store: store(), transport: transport)
    }

    @MainActor func model(transport: StubPortfolioTransport) throws -> PortfolioModel {
        let date = try Date.ISO8601FormatStyle().parse("2026-12-10T12:00:00Z")
        return try .init(repository: repository(transport: transport), timezone: connection.timezone, weekStart: connection.weekStart, now: { date })
    }
}

private actor StubPortfolioTransport: PortfolioReadTransport {
    let scope: StoreIdentity
    private(set) var portfolioRequests: [PortfolioDays] = []
    private(set) var inspectorRequests: Set<String> = []
    private var failure: SyncError?
    private var failVerification = false
    private var portfolioReadHook: (@Sendable () async throws -> Void)?
    private var inspectionUpdated = false

    private let projectName: String

    init(scope: StoreIdentity, projectName: String = "Project") {
        self.scope = scope
        self.projectName = projectName
    }

    func beforeNextPortfolioRead(_ hook: @escaping @Sendable () async throws -> Void) {
        portfolioReadHook = hook
    }

    func updateInspection() { inspectionUpdated = true }

    func setFailure(_ error: SyncError, whileVerifying: Bool) {
        failure = error
        failVerification = whileVerifying
    }

    func verifyScope() throws -> VerifiedScope {
        if failVerification, let failure { throw failure }
        return .init(identity: scope, workspaceSlug: "pinned", timezone: "UTC", inboxProjectId: "inbox")
    }

    func readPortfolio(_ days: PortfolioDays) async throws -> PortfolioData {
        portfolioRequests.append(days)
        if let hook = portfolioReadHook {
            portfolioReadHook = nil
            try await hook()
        }
        if let failure { throw failure }
        return .init(timezone: "UTC", groups: [.init(id: "project", key: "P", name: projectName, bars: [
            .init(epicID: "epic", ref: "E-1", name: "Release", start: "2026-12-07", end: "2026-12-31", endSource: "projected",
                  percent: 40, blocked: true, ticks: [Date(timeIntervalSince1970: 1_796_981_400)]),
        ])])
    }

    func epicSummary(id: String) -> EpicSummary {
        inspectorRequests.insert("summary:\(id)")
        return .init(name: inspectionUpdated ? "Updated release" : "Release", ref: "E-1", description: "Summary",
                     state: "active", percent: 40, completed: 2, total: 5)
    }

    func epicTasks(epicID: String, cursor: String?) -> PortfolioPage<EpicTask> {
        inspectorRequests.insert("tasks:\(epicID):\(cursor ?? "first")")
        return .init(items: [.init(id: "task", ref: "P-1", title: "Verify the release", status: "started")], nextCursor: nil)
    }

    func epicWorkLogs(epicID: String, cursor: String?) -> PortfolioPage<EpicWorkLog> {
        inspectorRequests.insert("worklogs:\(epicID):\(cursor ?? "first")")
        let firstID = inspectionUpdated ? "work-log-updated" : "work-log"
        let log = EpicWorkLog(id: cursor == nil ? firstID : "work-log-2", title: "Verification", host: "dev", agentKind: "t3-code",
                             state: "ended", timestamp: Date(timeIntervalSince1970: 1_796_981_400), action: .url("https://app.t3.codes/threads/env/thread"))
        return .init(items: [log], nextCursor: cursor == nil ? "next" : nil)
    }
}

private final class HTTPPortfolioFixture: URLProtocol, @unchecked Sendable {
    static let replayPosts = Mutex<[String]>([])

    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Self.self]
        return URLSession(configuration: configuration)
    }

    override class func canInit(with request: URLRequest) -> Bool {
        ["taskoid.invalid", "taskoid.example.test"].contains(request.url?.host() ?? "")
    }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url, let body = body(for: url),
              let reply = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])
        else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        client?.urlProtocol(self, didReceive: reply, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private func body(for url: URL) -> String? {
        if url.host() == "taskoid.example.test" {
            do {
                let body = try replayBody(for: url)
                if body == nil { Issue.record("Unhandled replay request: \(request.httpMethod ?? "") \(url.path())") }
                return body
            } catch {
                Issue.record("Could not build replay response: \(error)")
                return nil
            }
        }
        guard request.httpMethod == "GET" else { return nil }
        let tenant = request.value(forHTTPHeaderField: "x-tenant")
        switch url.path() {
        case "/api/v1/me" where tenant == nil:
            return """
            {"ok":true,"data":{"actor":{"displayName":"Owner","id":"actor","kind":"human"},"id":"person",
            "email":"owner@example.invalid","emailVerified":true,"inboxProjectId":"inbox","name":"Owner","scopes":[],
            "user":{"id":"person"},"workspace":{"id":"workspace","locale":"en","name":"Pinned Workspace",
            "slug":"pinned","timezone":"UTC","weekStart":1}}}
            """
        case "/api/v1/worklogs" where tenant == "pinned":
            let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            guard query.contains(.init(name: "epicId", value: "epic/with+space ")), query.contains(.init(name: "cursor", value: "cursor-next"))
            else { return nil }
            return #"{"ok":true,"data":{"items":[],"nextCursor":null}}"#
        default:
            return nil
        }
    }

    private func replayBody(for url: URL) throws -> String? {
        let tenant = request.value(forHTTPHeaderField: "x-tenant")
        func encoded<T: Encodable>(_ value: T) throws -> String {
            let encoder = JSONEncoder()
            encoder.dateEncodingStrategy = .iso8601
            return String(decoding: try encoder.encode(value), as: UTF8.self)
        }
        switch (request.httpMethod, url.path()) {
        case ("GET", "/api/v1/me") where tenant == "acme":
            return """
            {"ok":true,"data":{"actor":{"displayName":"Owner","id":"actor","kind":"human"},"id":"owner",
            "email":"owner@example.invalid","emailVerified":true,"inboxProjectId":"inb","name":"Owner","scopes":[],
            "user":{"id":"owner"},"workspace":{"id":"workspace","locale":"en","name":"Fixture",
            "slug":"acme","timezone":"UTC","weekStart":1}}}
            """
        case ("GET", "/api/v1/sync/snapshot") where tenant == "acme":
            return try #"{"ok":true,"data":\#(encoded(WorkspaceFixture.snapshot(title: "Created offline")))}"#
        case ("GET", "/api/v1/overview") where tenant == "acme":
            return try #"{"ok":true,"data":\#(encoded(WorkspaceFixture.overview("App")))}"#
        case ("POST", "/api/v1/tasks") where tenant == "acme":
            let key = try #require(request.value(forHTTPHeaderField: "Idempotency-Key"))
            Self.replayPosts.withLock { $0.append(key) }
            let task = try #require(try WorkspaceFixture.snapshot(title: "Created offline").snapshot.tasks.first)
            return try #"{"ok":true,"data":{"task":\#(encoded(task))}}"#
        default:
            return nil
        }
    }
}
