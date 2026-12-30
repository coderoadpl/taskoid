import Foundation
import TaskoidStore
import TaskoidSync
import Testing
@testable import TaskoidFeatures

@MainActor
@Suite(.timeLimit(.minutes(1)))
struct SignOutFlowTests {
    private struct OpenFailure: Error {}

    @Test func switchingWorkspacesClearsTheOldOfflineDataAndKeepsItsUnsentEdits() async throws {
        let first = try WorkspaceFixture()
        defer { first.cleanup() }
        let second = try WorkspaceFixture(workspaceID: "second")
        defer { second.cleanup() }
        let session = try WorkspaceSession([first, second], authorization: .oauth)
        defer { session.cleanup() }
        try await session.start(first)
        try await session.sync()
        try await Self.queueCapture(in: first)
        #expect(try await first.store.meta()[.cursorSeq] != nil)

        try await session.pin(second)

        #expect(session.workspace.workspaceSlug == second.store.identity.workspaceId)
        #expect(try await first.store.meta()[.cursorSeq] == nil)
        #expect(try await first.store.workspaceProjection().tasks.isEmpty)
        #expect(try await first.store.outbox.entries().map(\.state) == [.queued])
        #expect(try session.savedConnection()?.identity == second.store.identity)
    }

    @Test func pinningTheSameWorkspaceAgainKeepsItsOfflineData() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture], authorization: .oauth)
        defer { session.cleanup() }
        try await session.start(fixture)
        try await session.sync()
        let cursor = try #require(try await fixture.store.meta()[.cursorSeq])

        try await session.pin(fixture)

        #expect(try await fixture.store.meta()[.cursorSeq] == cursor)
        #expect(session.signedOut.isEmpty)
    }

    @Test(arguments: [true, false])
    func switchingWorkspacesRevokesOnlyAGrantTheNewConnectionDoesNotUse(sameServer: Bool) async throws {
        let first = try WorkspaceFixture()
        defer { first.cleanup() }
        let second = try WorkspaceFixture(workspaceID: "second", origin: sameServer ? first.store.identity.origin : "https://other.example.test")
        defer { second.cleanup() }
        let session = try WorkspaceSession([first, second], authorization: .oauth)
        defer { session.cleanup() }
        try await session.start(first)

        try await session.pin(second)

        #expect(session.signedOut.map(\.absoluteString) == (sameServer ? [] : [first.store.identity.origin]))
    }

    @Test func aFailedSwitchLeavesTheOldWorkspaceWorkingAndCanBeRetried() async throws {
        let first = try WorkspaceFixture()
        defer { first.cleanup() }
        let second = try WorkspaceFixture(workspaceID: "second")
        defer { second.cleanup() }
        var failures = 0
        let session = try WorkspaceSession([first, second]) {
            guard $0 == first.store.identity, failures > 0 else { return }
            failures -= 1
            throw OpenFailure()
        }
        defer { session.cleanup() }
        try await session.start(first)
        try await session.sync()
        try session.closeLiveStore()
        failures = 1

        try await session.pin(second)

        #expect(session.workspace.onboarding.phase == .failed(Self.switchStopped))
        #expect(session.workspace.workspaceSlug == first.store.identity.workspaceId)
        #expect(try session.savedConnection()?.identity == first.store.identity)
        #expect(session.workspace.offlineDataNotice == nil)
        let snapshots = await first.transport.snapshots
        try await session.sync()
        #expect(session.workspace.tasks?.contents?.tasks.isEmpty == false)
        #expect(session.workspace.tasks?.connectionMessage == nil)
        #expect(await first.transport.snapshots > snapshots)

        try await session.pin(second)

        #expect(session.workspace.workspaceSlug == "second")
        #expect(try await first.store.meta()[.cursorSeq] == nil)
        #expect(try session.savedConnection()?.identity == second.store.identity)
    }

    @Test func aFailedSwitchOffersToOpenTheOldWorkspaceAgainWhenItsStoreStaysClosed() async throws {
        let first = try WorkspaceFixture()
        defer { first.cleanup() }
        let second = try WorkspaceFixture(workspaceID: "second")
        defer { second.cleanup() }
        var closed: StoreIdentity?
        let session = try WorkspaceSession([first, second]) { if $0 == closed { throw OpenFailure() } }
        defer { session.cleanup() }
        try await session.start(first)
        try session.closeLiveStore()
        closed = first.store.identity

        try await session.pin(second)

        #expect(session.workspace.tasks == nil && session.workspace.canRetryStartup && session.workspace.canSignOut)
        #expect(try session.savedConnection()?.identity == first.store.identity)

        closed = nil
        session.workspace.retryStartup()
        await session.workspace.waitUntilStarted()
        #expect(session.workspace.workspaceSlug == first.store.identity.workspaceId)
    }

    @Test func signOutStaysReachableWhenTheLocalStoreCannotOpen() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture], authorization: .oauth) { _ in throw OpenFailure() }
        defer { session.cleanup() }
        try session.restore(fixture)
        await session.workspace.waitUntilStarted()
        #expect(session.workspace.startupError != nil && session.workspace.canSignOut)

        #expect(await session.workspace.disconnect() == .dataLeftOnDevice)

        #expect(!session.workspace.canSignOut && session.workspace.requiresOnboarding)
        #expect(session.workspace.offlineDataNotice == Self.unavailableNotice)
        #expect(session.signedOut.map(\.absoluteString) == [fixture.store.identity.origin])
        #expect(try session.savedConnection() == nil)
    }

    @Test(arguments: [true, false])
    func signOutWithAClosedStoreHidesItsDataAndFinishesTheCleanupLater(connectingElsewhere: Bool) async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let other = try WorkspaceFixture(workspaceID: "second")
        defer { other.cleanup() }
        var failure: StoreError? = .schemaTooNew
        let session = try WorkspaceSession([fixture, other]) {
            if $0 == fixture.store.identity, let failure { throw failure }
        }
        defer { session.cleanup() }
        try await session.leaveReminderAndWidgets(of: fixture)
        try await Self.queueCapture(in: fixture)
        try session.restore(fixture)
        await session.workspace.waitUntilStarted()

        #expect(await session.workspace.disconnect() == .dataLeftOnDevice)

        #expect(await session.reminders().isEmpty)
        #expect(session.activeStore.current == nil)
        #expect(session.workspace.offlineDataNotice == Self.newerSchemaNotice)
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.queued])

        if connectingElsewhere {
            try await session.pin(other)
            #expect(session.workspace.workspaceSlug == "second")
            #expect(session.workspace.offlineDataNotice == Self.newerSchemaNotice)
            #expect(await session.reminders().isEmpty)
            #expect(session.activeStore.current != fixture.store.identity.key)
        }

        failure = nil
        session.relaunch()
        await session.workspace.finishPendingCleanup()?.value

        #expect(session.workspace.offlineDataNotice == nil)
        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
        #expect(try await fixture.store.workspaceProjection().tasks.isEmpty)
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.queued])
    }

    @Test func reconnectingWaitsUntilTheLeftoverDataIsCleared() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        var failingOpens = Int.max
        let session = try WorkspaceSession([fixture]) { _ in
            guard failingOpens > 0 else { return }
            failingOpens -= 1
            throw OpenFailure()
        }
        defer { session.cleanup() }
        try await session.leaveReminderAndWidgets(of: fixture)
        try session.restore(fixture)
        _ = await session.workspace.disconnect()

        failingOpens = 1
        try await session.pin(fixture)
        #expect(failingOpens == 0)
        #expect(session.workspace.onboarding.phase == .failed(Self.leftoverInTheWay))
        #expect(session.workspace.requiresOnboarding)

        try await session.pin(fixture)

        #expect(session.workspace.workspaceSlug == fixture.store.identity.workspaceId)
        #expect(session.workspace.offlineDataNotice == nil)
        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
    }

    @Test func switchingWithAClosedStoreStopsAndKeepsTheOldConnection() async throws {
        let first = try WorkspaceFixture()
        defer { first.cleanup() }
        let second = try WorkspaceFixture(workspaceID: "second")
        defer { second.cleanup() }
        let session = try WorkspaceSession([first, second]) { if $0 == first.store.identity { throw OpenFailure() } }
        defer { session.cleanup() }
        try await session.leaveReminderAndWidgets(of: first)
        try await Self.queueCapture(in: first)
        try session.restore(first)
        await session.workspace.waitUntilStarted()

        try await session.pin(second)

        #expect(session.workspace.onboarding.phase == .failed(Self.switchStopped))
        #expect(session.workspace.workspaceSlug == nil && session.workspace.canSignOut)
        #expect(try session.savedConnection()?.identity == first.store.identity)
        #expect(session.activeStore.current != second.store.identity.key)

        #expect(await session.workspace.disconnect() == .dataLeftOnDevice)
        try await session.pin(second)

        #expect(session.workspace.workspaceSlug == "second")
        #expect(await session.reminders().isEmpty)
        #expect(session.activeStore.current != first.store.identity.key)
        #expect(session.workspace.offlineDataNotice == Self.unavailableNotice)
        #expect(try await first.store.outbox.entries().map(\.state) == [.queued])
    }

    @Test func signOutAfterAFailedStartClearsAStoreThatOpensAgain() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        var attempts = 0
        let session = try WorkspaceSession([fixture]) { _ in
            attempts += 1
            if attempts == 1 { throw OpenFailure() }
        }
        defer { session.cleanup() }
        try session.restore(fixture)
        await session.workspace.waitUntilStarted()
        #expect(session.workspace.startupError != nil)

        #expect(await session.workspace.disconnect() == .signedOut)

        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
        #expect(session.workspace.offlineDataNotice == nil)
    }

    @Test func signOutWithAnUnreadableConnectionClearsRemindersAndWidgetsAndSaysDataMayRemain() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture])
        defer { session.cleanup() }
        try await session.leaveReminderAndWidgets(of: fixture)
        session.restore(Data("not a connection".utf8))
        #expect(session.workspace.startupError != nil && session.workspace.canSignOut)

        #expect(await session.workspace.disconnect() == .dataLeftOnDevice)

        #expect(session.workspace.requiresOnboarding && !session.workspace.canSignOut)
        #expect(session.defaults.data(forKey: MacWorkspaceModel.key) == nil)
        #expect(await session.reminders().isEmpty)
        #expect(session.activeStore.current == nil)
        #expect(session.workspace.offlineDataNotice?.hasPrefix("Taskoid could not read which workspace was connected") == true)
        #expect(session.workspace.offlineDataNotice?.contains("Connected apps") == true)
        #expect(!session.workspace.canFinishCleanup)
    }

    @Test func theSavedConnectionChangesBeforeTheServerIsAskedToRevoke() async throws {
        let first = try WorkspaceFixture()
        defer { first.cleanup() }
        let second = try WorkspaceFixture(workspaceID: "second", origin: "https://other.example.test")
        defer { second.cleanup() }
        let session = try WorkspaceSession([first, second], authorization: .oauth)
        defer { session.cleanup() }
        try await session.start(first)

        try await session.pin(second)
        #expect(session.savedAtSignOut == [second.store.identity])

        #expect(await session.workspace.disconnect() == .signedOut)
        #expect(session.savedAtSignOut == [second.store.identity, nil])
    }

    @Test func oauthLeaveExplainsManualRevocationBeforeLeaving() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture], authorization: .oauth)
        defer { session.cleanup() }
        try await session.start(fixture)
        let prompt = await session.workspace.signOutPrompt()
        #expect(prompt?.warning?.contains("Connected apps") == true)
        // Same-workspace reconnect preserves data and skips the destructive
        // switch dialog. Interrupted revocation there is a documented limit.
        try await session.verify(fixture)
        #expect(await session.workspace.switchPrompt()?.warning == nil)
    }

    @Test func leavingWarnsAboutWaitingAndStuckChangesSeparately() async throws {
        let first = try WorkspaceFixture()
        defer { first.cleanup() }
        let second = try WorkspaceFixture(workspaceID: "second")
        defer { second.cleanup() }
        let session = try WorkspaceSession([first, second])
        defer { session.cleanup() }
        try await session.start(first)
        #expect(await session.workspace.signOutPrompt() == .init(warning: nil))

        await first.transport.setBlockers(true)
        try await Self.queueCapture(in: first)
        try await session.sync()
        let stuck = "Changes Taskoid cannot send on its own: 1. They stay on this device. To review them, connect to this workspace again and open Unsynced."
        #expect(await session.workspace.signOutPrompt() == .init(warning: stuck))

        try await Self.queueCapture(in: first)
        try await Self.queueCapture(in: first)
        let waiting = "Unsent changes: 2. They stay on this device until you connect to this workspace again. Then they are sent, or shown under Unsynced."
        #expect(await session.workspace.signOutPrompt() == .init(warning: "\(waiting)\n\n\(stuck)"))

        try await session.verify(first)
        #expect(await session.workspace.switchPrompt() == .init(warning: nil))
        try await session.verify(second)
        #expect(await session.workspace.switchPrompt() == .init(warning: "\(waiting)\n\n\(stuck)"))

        try session.closeLiveStore()
        #expect(await session.workspace.signOutPrompt() == .init(warning:
            "Taskoid could not check for unsent changes. If there are any, they stay on this device. Connect to this workspace again to send or review them."))
    }

    @Test func theSignOutQuestionIsAskedOnceAndOnlyWhileAWorkspaceIsConnected() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture])
        defer { session.cleanup() }
        try await session.start(fixture)
        let workspace = session.workspace

        let firstEntered = Latch()
        let firstRelease = Latch()
        defer { firstRelease.open() }
        session.onNextUnsentChangesCheck {
            firstEntered.open()
            await firstRelease.wait()
        }
        let first = Task { await workspace.signOutPrompt() }
        await firstEntered.wait()
        #expect(!workspace.canLeaveWorkspace)
        let second = await workspace.signOutPrompt()
        #expect(second == nil)
        firstRelease.open()
        #expect(await first.value == .init(warning: nil))
        #expect(workspace.canLeaveWorkspace)

        let askedEntered = Latch()
        let askedRelease = Latch()
        defer { askedRelease.open() }
        session.onNextUnsentChangesCheck {
            askedEntered.open()
            await askedRelease.wait()
        }
        let asked = Task { await workspace.signOutPrompt() }
        await askedEntered.wait()
        #expect(!workspace.canLeaveWorkspace)
        #expect(await workspace.disconnect() == .signedOut)
        askedRelease.open()
        #expect(await asked.value == nil)
        #expect(await workspace.signOutPrompt() == nil)
    }

    private static let switchStopped = "Taskoid could not clear the offline data of the connected workspace, so it did not switch. Try again, or sign out first."
    private static let leftoverInTheWay = "Taskoid did not connect, because old offline data from this workspace is still on this device and could not be removed. Try again. If a newer version of Taskoid saved the data, update Taskoid first."
    private static let unavailableNotice = "Offline data from Fixture is still on this device, because Taskoid could not open it. Until it is removed, it stays hidden and unsent changes are kept."
    private static let newerSchemaNotice = "Offline data from Fixture is still on this device, because a newer version of Taskoid saved it. Update Taskoid to remove it. Until then it stays hidden and unsent changes are kept."

    private static func queueCapture(in fixture: WorkspaceFixture) async throws {
        try await fixture.repository.engine.enqueue(.quickCapture(
            QuickCapture(text: "Unsent capture", referenceInstant: WorkspaceFixture.now, timezone: "UTC", locale: .en)
        ))
    }
}
