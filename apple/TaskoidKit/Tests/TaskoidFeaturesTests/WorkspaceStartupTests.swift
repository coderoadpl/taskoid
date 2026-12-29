import Foundation
import TaskoidStore
import TaskoidSync
import TaskoidSystem
import Testing
@testable import TaskoidFeatures

@MainActor
@Suite(.timeLimit(.minutes(1)))
struct WorkspaceStartupTests {
    private struct OpenFailure: Error {}

    @Test func unreadableCleanupRecordNamesItsOwnCauseBesideAReadableConnection() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let (defaults, suite) = try Self.defaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        let corrupt = Data("not a cleanup record".utf8)
        defaults.set(corrupt, forKey: "taskoid.workspace.pending-cleanup.v1")
        let workspace = try Self.workspace(fixture, defaults: defaults) {}
        await workspace.waitUntilStarted()
        // Decision: a readable saved connection may restore. An unknown cleanup
        // target cannot justify guessing which store to purge or blocking it.
        // This also permits reopening after interrupted sign-out if the unknown
        // record covered this store. Known records still block their store.
        #expect(workspace.tasks != nil && workspace.startup == .ready)
        #expect(workspace.offlineDataNotice?.contains("could not read the pending cleanup record") == true)
        #expect(workspace.offlineDataNotice?.contains("which workspace was connected") == false)
        #expect(!workspace.canFinishCleanup)
        await workspace.finishPendingCleanup()?.value
        #expect(defaults.data(forKey: "taskoid.workspace.pending-cleanup.v1") == corrupt)
        #expect(defaults.data(forKey: MacWorkspaceModel.key) != nil)
    }

    @Test func signingOutStillDiscardsAnUnreadableCleanupRecordUntilFollowUp200() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let (defaults, suite) = try Self.defaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(Data("not a cleanup record".utf8), forKey: "taskoid.workspace.pending-cleanup.v1")
        let workspace = try Self.workspace(fixture, defaults: defaults) {}
        await workspace.waitUntilStarted()
        #expect(await workspace.disconnect() == .signedOut)
        // Existing limitation, tracked in #200: this PR changes the notice,
        // not cleanup storage. An upgrade cannot recover bytes after sign-out.
        #expect(defaults.data(forKey: "taskoid.workspace.pending-cleanup.v1") == nil)
        #expect(workspace.offlineDataNotice?.contains("pending cleanup record") == true)
        let relaunched = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(), monitorQuickAdd: false,
                                           assemble: { _, _ in throw OpenFailure() })
        #expect(relaunched.offlineDataNotice == nil)
    }

    @Test func deepLinkAndSyncArrivingWhileTheStoreOpensRunOnceItIsReady() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let (defaults, suite) = try Self.defaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        let (opened, open) = AsyncStream.makeStream(of: Void.self)
        let (fetched, fetch) = AsyncStream.makeStream(of: Void.self)
        await fixture.transport.onNextSnapshot { fetch.yield() }
        let workspace = try Self.workspace(fixture, defaults: defaults) {
            for await _ in opened { break }
        }

        #expect(workspace.startup == .loading && workspace.isStarting)
        #expect(!workspace.requiresOnboarding && workspace.portfolio == nil && workspace.tasks == nil)
        let link = workspace.receiveDeepLink(try #require(DeepLink.view(.today).url))
        workspace.synchronizeNow()
        #expect(await fixture.transport.snapshots == 0)

        open.yield()
        await link?.value
        #expect(workspace.startup == .ready && workspace.startupError == nil)
        #expect(try #require(workspace.tasks).destination == .today)
        #expect(workspace.deepLinkRouter.notice == nil)
        for await _ in fetched { break }
        #expect(await fixture.transport.snapshots == 1)
    }

    @Test func failedOpenReportsTheErrorAndRetryReachesReady() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let (defaults, suite) = try Self.defaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        var attempts = 0
        let workspace = try Self.workspace(fixture, defaults: defaults) {
            attempts += 1
            if attempts == 1 { throw OpenFailure() }
        }

        #expect(workspace.isStarting)
        await workspace.waitUntilStarted()
        #expect(workspace.startup == .failed("Taskoid could not open or update its local data."))
        #expect(workspace.startupError == "Taskoid could not open or update its local data.")
        #expect(workspace.canRetryStartup && !workspace.requiresOnboarding && workspace.portfolio == nil)
        #expect(try await !workspace.isConnectedForBackgroundRefresh())

        workspace.retryStartup()
        #expect(workspace.isStarting && workspace.startupError == nil)
        await workspace.waitUntilStarted()
        #expect(attempts == 2)
        #expect(workspace.startup == .ready && !workspace.canRetryStartup)
        #expect(workspace.portfolio != nil && workspace.tasks != nil && workspace.workspaceSlug == "acme")
    }

    @Test func backgroundRefreshWaitsForTheStoreInsteadOfReportingDisconnected() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let (defaults, suite) = try Self.defaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        let (opened, open) = AsyncStream.makeStream(of: Void.self)
        let workspace = try Self.workspace(fixture, defaults: defaults) {
            for await _ in opened { break }
        }

        let refresh = Task { try await workspace.isConnectedForBackgroundRefresh() }
        open.yield()
        #expect(try await refresh.value)
        #expect(workspace.startup == .ready)
    }

    @Test func signOutDuringStartupWaitsForTheStoreAndReturnsToOnboarding() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let (defaults, suite) = try Self.defaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        let (opened, open) = AsyncStream.makeStream(of: Void.self)
        let workspace = try Self.workspace(fixture, defaults: defaults) {
            for await _ in opened { break }
        }

        let signOut = Task { await workspace.disconnect() }
        open.finish()
        #expect(await signOut.value == .signedOut)
        #expect(workspace.startup == .idle && workspace.requiresOnboarding)
        #expect(workspace.tasks == nil && defaults.data(forKey: MacWorkspaceModel.key) == nil)
    }

    private static func defaults() throws -> (UserDefaults, String) {
        let suite = "taskoid-startup-\(UUID())"
        return (try #require(UserDefaults(suiteName: suite)), suite)
    }

    private static func workspace(_ fixture: WorkspaceFixture, defaults: UserDefaults,
                                  opening: @escaping @MainActor () async throws -> Void) throws -> MacWorkspaceModel {
        let identity = fixture.store.identity
        let connection = WorkspaceConnection(origin: try #require(URL(string: identity.origin)), principalID: identity.principalId,
                                             workspaceID: identity.workspaceId, slug: "acme", name: "Fixture", timezone: "UTC", weekStart: 1)
        defaults.set(try JSONEncoder().encode(connection), forKey: MacWorkspaceModel.key)
        return MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(), monitorQuickAdd: false, assemble: { _, _ in
            try await opening()
            return (try PortfolioRepository(store: fixture.store, transport: fixture.transport), fixture.repository, nil)
        })
    }
}
