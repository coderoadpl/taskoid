import Dispatch
import Foundation
import Synchronization
import TaskoidStore
import Testing
@testable import TaskoidFeatures
@testable import TaskoidSync
@testable import TaskoidSystem

@MainActor
@Suite(.timeLimit(.minutes(1)))
struct SignOutRaceRegressionTests {
    @Test(arguments: [false, true], [false, true])
    func aSnapshotCommittedWhileRecordingSignOutCannotReselectWidgets(oauth: Bool, boundStore: Bool) async throws {
        let fixture = try SignOutRaceFixture(oauth: oauth, boundStore: boundStore)
        defer { fixture.close() }
        try await fixture.seed()
        fixture.install()
        let (repository, activeStore, key) = (fixture.repository, fixture.activeStore, fixture.store.identity.key)
        #expect(activeStore.current == key)
        activeStore.clear()
        await repository.effects.snapshotCommitted()
        #expect(activeStore.current == key)
        let records = Mutex(0)
        fixture.defaults.onSignOutRecord { data in
            let record = try #require(try JSONDecoder().decode([PendingCleanup].self, from: data).first)
            #expect(record.cause == .signOutStarted)
            #expect(record.connection == fixture.connection)
            #expect(activeStore.current == nil)

            await repository.effects.snapshotCommitted()

            #expect(activeStore.current == nil)
            records.withLock { $0 += 1 }
        }

        #expect(await fixture.workspace.disconnect() == .signedOut)

        #expect(records.withLock { $0 } == 1)
        #expect(activeStore.current == nil)
    }

    @Test(arguments: [false, true], [false, true])
    func extensionsOpenedBeforeSignOutCannotWriteWhileTheRecordIsSaved(oauth: Bool, boundStore: Bool) async throws {
        let fixture = try SignOutRaceFixture(oauth: oauth, boundStore: boundStore)
        defer { fixture.close() }
        try await fixture.seed()
        fixture.install()
        let access = ActiveExtensionStore(location: fixture.location, activeStore: fixture.activeStore)
        let writer = try ExtensionCaptureWriter.resolve(location: fixture.location, activeStore: fixture.activeStore)
        let create = CreateTaskIntent()
        create.taskTitle = "Already open shortcut"
        let entity = try #require(try await TaskQuery(store: access).entities(matching: "Triage").first)
        let complete = CompleteTaskIntent(task: entity)
        let capture = try SyncCommand.quickCapture(.init(text: "Already open share sheet", referenceInstant: WorkspaceFixture.now,
                                                       timezone: "UTC", locale: .en)).entry(createdAt: WorkspaceFixture.now, mutationID: UUID())
        _ = try writer.enqueue(capture)
        _ = try await create.create(in: access)
        try await complete.complete(in: access, reload: { _ in })
        let controls = try await fixture.store.outbox.entries()
        #expect(controls.count == 3)
        try await fixture.store.write { transaction in
            for row in controls {
                let discarded = try transaction.discardUnsynced(row)
                #expect(discarded)
            }
        }
        let before = try await fixture.store.outbox.entries()
        #expect(before.isEmpty)
        let records = Mutex(0)
        let (activeStore, store) = (fixture.activeStore, fixture.store)
        fixture.defaults.onSignOutRecord { data in
            let record = try #require(try JSONDecoder().decode([PendingCleanup].self, from: data).first)
            #expect(record.cause == .signOutStarted)
            #expect(record.connection == fixture.connection)
            #expect(activeStore.current == nil)

            #expect(throws: ExtensionCaptureWriter.Failure.workspaceUnavailable) { try writer.enqueue(capture) }
            await #expect(throws: ExtensionCaptureWriter.Failure.workspaceUnavailable) { try await create.create(in: access) }
            await #expect(throws: ExtensionCaptureWriter.Failure.workspaceUnavailable) {
                try await complete.complete(in: access, reload: { _ in Issue.record("A signed-out completion reloaded widgets") })
            }

            #expect(try await store.outbox.entries() == before)
            records.withLock { $0 += 1 }
        }

        #expect(await fixture.workspace.disconnect() == .signedOut)

        #expect(records.withLock { $0 } == 1)
        #expect(try await store.outbox.entries() == before)
    }
}

@MainActor
private struct SignOutRaceFixture {
    let suite: String
    let location: StoreLocation
    let defaults: SignOutRecordingDefaults
    let store: GRDBTaskoidStore
    let activeStore: ActiveStoreKey
    let connection: WorkspaceConnection
    let repository: WorkspaceRepository
    let workspace: MacWorkspaceModel
    private let portfolio: PortfolioRepository

    init(oauth: Bool, boundStore: Bool) throws {
        let suite = "taskoid-signout-race-\(UUID())"
        let location = StoreLocation(storesDirectory: FileManager.default.temporaryDirectory.appending(component: suite), widgetsAvailable: true)
        let defaults = try #require(SignOutRecordingDefaults(suiteName: suite))
        var connection = WorkspaceConnection(origin: try #require(URL(string: "https://taskoid.example.test")), principalID: "owner",
                                             workspaceID: "workspace", slug: "acme", name: "Fixture", timezone: "UTC", weekStart: 1,
                                             authorization: oauth ? .oauth : nil)
        let store = try GRDBTaskoidStore.open(location: location, identity: connection.identity,
                                            options: .init(observesSuspensionNotifications: false))
        connection.storeInstallID = boundStore ? store.installID : nil
        let opened = WorkspaceRepository.OpenedStore(store: store, location: location, attributionHost: "taskoid-signout-test")
        let (portfolio, repository) = try WorkspaceRepository.live(opened: opened, connection: connection, sessionID: UUID(), appGroup: suite,
                                                                   credentials: .ended(), widgetsChanged: {})
        let activeStore = ActiveStoreKey(suiteName: suite)
        workspace = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(), monitorQuickAdd: false,
                                      signOutCredentials: { _ in }, liveCredentials: { .ended() },
                                      traces: WorkspaceTraces(center: nil, activeStore: activeStore, widgetsInvalidated: nil),
                                      assemble: { _, _ in (portfolio, repository, nil) })
        self.suite = suite
        self.location = location
        self.defaults = defaults
        self.store = store
        self.activeStore = activeStore
        self.connection = connection
        self.repository = repository
        self.portfolio = portfolio
    }

    func seed() async throws {
        let transport = try WorkspaceStub(scope: store.identity, binding: store.installID)
        var snapshot = try WorkspaceFixture.snapshot()
        snapshot.snapshot.tasks[0].id = "tsk_00000000000000000000000000"
        await transport.setSnapshot(snapshot)
        let seed = try WorkspaceRepository(store: store, transport: transport, timezone: "UTC", clock: .init { WorkspaceFixture.now })
        try await seed.synchronize(poll: false)
    }

    func install() {
        workspace.install(connection, prepared: (portfolio, repository, nil), now: { WorkspaceFixture.now })
    }

    func close() {
        try? store.close()
        defaults.removePersistentDomain(forName: suite)
        try? FileManager.default.removeItem(at: location.storesDirectory)
    }
}

private final class SignOutRecordingDefaults: UserDefaults {
    private let hook = Mutex<(@Sendable (Data) async throws -> Void)?>(nil)

    func onSignOutRecord(_ callback: @escaping @Sendable (Data) async throws -> Void) {
        hook.withLock { $0 = callback }
    }

    override func set(_ value: Any?, forKey key: String) {
        super.set(value, forKey: key)
        guard key == PendingCleanup.key, let data = value as? Data, let callback = hook.withLock({ $0.take() }) else { return }
        let finished = DispatchSemaphore(value: 0)
        Task.detached {
            defer { finished.signal() }
            do { try await callback(data) }
            catch { Issue.record(error) }
        }
        #expect(finished.wait(timeout: .now() + 5) == .success, "The sign-out callback did not finish while the main actor was blocked")
    }
}
