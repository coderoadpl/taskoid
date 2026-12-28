import Foundation
import Synchronization
import TaskoidStore
@testable import TaskoidSync
import Testing
@testable import TaskoidFeatures

@MainActor
@Suite(.timeLimit(.minutes(1)))
struct WorkspaceTransitionTests {
    private struct OpenFailure: Error {}

    @Test func connectingAfterAnUnreadableConnectionWarnsAndClearsTheOldTraces() async throws {
        let (first, second) = try (WorkspaceFixture(), WorkspaceFixture(workspaceID: "second"))
        defer { first.cleanup(); second.cleanup() }
        let session = try WorkspaceSession([first, second], authorization: .oauth)
        defer { session.cleanup() }
        try await session.leaveReminderAndWidgets(of: first)
        session.restore(Data("not a connection".utf8))
        #expect(session.workspace.startupError != nil)
        try await session.verify(second)

        #expect(await session.workspace.switchPrompt() == .init(warning: Self.unknownEdits))
        await session.workspace.pinWorkspace()

        #expect(session.workspace.workspaceSlug == "second")
        #expect(await session.reminders().isEmpty)
        #expect(session.activeStore.current != first.store.identity.key)
        #expect(session.widgetReloads > 0)
        #expect(session.workspace.offlineDataNotice?.hasPrefix(Self.unreadableNotice) == true)
    }

    @Test(arguments: [true, false])
    func aLateRefreshOfTheOldGrantNeverTouchesTheNewOne(rotated: Bool) async throws {
        let (first, second) = try (WorkspaceFixture(), WorkspaceFixture(workspaceID: "second"))
        defer { first.cleanup(); second.cleanup() }
        var failures = 0
        let session = try WorkspaceSession([first, second], authorization: .oauth) {
            guard $0 == first.store.identity, failures > 0 else { return }
            failures -= 1
            throw OpenFailure()
        }
        defer { session.cleanup() }
        try session.grants.save(Self.grant("old", for: first, expiresAt: .distantPast))
        try await session.start(first)
        let early = try #require(session.workspace.portfolio)
        let earlyRead = Task { await early.load() }
        try await eventually { session.server.refreshed.count == 1 }

        try await session.signIn(to: second, receiving: Self.grant("unused", for: second))
        try session.closeLiveStore()
        failures = 1
        await session.workspace.pinWorkspace()
        #expect(session.workspace.workspaceSlug == first.store.identity.workspaceId)
        let resumed = try #require(session.workspace.portfolio)
        #expect(resumed !== early)
        let resumedRead = Task { await resumed.load() }
        try? await Task.sleep(for: .milliseconds(200))
        #expect(session.server.refreshed == ["old-refresh"])

        try await session.signIn(to: second, receiving: Self.grant("new", for: second))
        await session.workspace.pinWorkspace()
        #expect(session.workspace.workspaceSlug == "second")
        session.server.answerRefreshes(with: rotated ? .rotated(try Self.rotatedGrant(for: first)) : .invalidGrant)
        await earlyRead.value
        await resumedRead.value

        #expect(try session.grants[Self.issuer(of: second)]?.refreshToken == "new-refresh")
    }

    @Test(arguments: [true, false])
    func aConnectionNeverUsesAGrantThatBelongsToAnotherSignIn(savedByAnOlderVersion: Bool) async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture], authorization: .oauth)
        defer { session.cleanup() }
        var other = try Self.grant("other", for: fixture)
        other.id = UUID()
        try session.grants.save(other)
        var connection = try session.connection(for: fixture)
        connection.grantID = savedByAnOlderVersion ? nil : UUID()
        session.restore(try JSONEncoder().encode(connection))
        await session.workspace.waitUntilStarted()

        try await session.sync()

        #expect(await fixture.transport.snapshots == 0)
        #expect(session.workspace.tasks?.connectionMessage != nil)
        #expect(await session.workspace.disconnect() == .signedOut)
        #expect(session.server.revoked.isEmpty)
        #expect(session.grants[other.endpoints.issuer] == other)
    }

    @Test func aGrantSavedByAnOlderVersionKeepsWorkingAndIsRevokedAtSignOut() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture], authorization: .oauth)
        defer { session.cleanup() }
        let grant = try Self.grant("legacy", for: fixture)
        let savedGrant = try Self.withoutKeys(["id"], in: grant)
        try session.grants.save(JSONDecoder().decode(OAuthGrant.self, from: savedGrant))
        session.restore(try Self.withoutKeys(["grantID", "storeInstallID"], in: session.connection(for: fixture)))
        await session.workspace.waitUntilStarted()

        try await session.sync()

        #expect(await fixture.transport.snapshots == 1)
        #expect(await session.workspace.disconnect() == .signedOut)
        #expect(session.server.revoked == ["legacy-refresh"])
        #expect(session.grants[grant.endpoints.issuer] == nil)
    }

    @Test func tryingAgainDuringSignOutDoesNotBringTheWorkspaceBack() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture])
        defer { session.cleanup() }
        let purging = Latch()
        var attempts = 0
        session.assembling = { connection, credentials in
            attempts += 1
            if attempts == 1 { throw OpenFailure() }
            return try Self.live(connection, credentials, in: session, of: fixture, widgetsInvalidated: { await purging.wait() })
        }
        try await session.leaveReminderAndWidgets(of: fixture)
        try session.restore(fixture)
        await session.workspace.waitUntilStarted()
        #expect(session.workspace.canRetryStartup)

        let signOut = Task { await session.workspace.disconnect() }
        try await eventually { purging.isAwaited }
        #expect(!session.workspace.canRetryStartup)
        session.workspace.retryStartup()
        await session.workspace.waitUntilStarted()
        #expect(session.workspace.tasks == nil)
        purging.open()

        #expect(await signOut.value == .signedOut)
        #expect(session.workspace.requiresOnboarding)
        #expect(session.activeStore.current == nil)
        #expect(attempts == 2)
    }

    @Test func aStartThatSignOutOvertookNeverPublishesItsWidgets() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture])
        defer { session.cleanup() }
        let opening = Latch()
        let published = Counter()
        session.assembling = { connection, credentials in
            await opening.wait()
            return try Self.live(connection, credentials, in: session, of: fixture, widgetsChanged: { published.increment() })
        }
        try session.restore(fixture)
        try await eventually { opening.isAwaited }

        let signOut = Task { await session.workspace.disconnect() }
        try await eventually { session.workspace.signOutInProgress }
        opening.open()

        #expect(await signOut.value == .signedOut)
        try? await Task.sleep(for: .milliseconds(50))
        #expect(published.value == 0)
        #expect(session.activeStore.current == nil && session.workspace.requiresOnboarding)
    }

    @Test func cleanupWaitsForTheStoreThatHeldTheData() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture])
        defer { session.cleanup() }
        try await session.pin(fixture)
        try await session.sync()
        try await Self.queueCapture(in: fixture)
        let fallback = fixture.folder.appending(component: "fallback")
        try session.closeLiveStore()
        session.folders[fixture.store.identity] = fallback

        #expect(await session.workspace.disconnect() == .dataLeftOnDevice)
        await session.workspace.finishPendingCleanup()?.value
        #expect(session.workspace.canFinishCleanup)
        #expect(try await fixture.store.meta()[.cursorSeq] != nil)

        session.folders = [:]
        session.relaunch()
        await session.workspace.finishPendingCleanup()?.value

        #expect(session.workspace.offlineDataNotice == nil)
        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.queued])
    }

    @Test func aWorkspaceStaysReachableWhileItsOriginalStoreIsUnavailable() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture])
        defer { session.cleanup() }
        try await session.pin(fixture)
        try await session.sync()
        try session.closeLiveStore()
        session.folders[fixture.store.identity] = fixture.folder.appending(component: "fallback")
        _ = await session.workspace.disconnect()

        try await session.pin(fixture)

        #expect(session.workspace.workspaceSlug == fixture.store.identity.workspaceId)
        #expect(session.workspace.canFinishCleanup)
        session.relaunch()
        await session.workspace.waitUntilStarted()
        #expect(session.workspace.workspaceSlug == fixture.store.identity.workspaceId)
        #expect(await session.workspace.disconnect() == .signedOut)
        #expect(session.workspace.canFinishCleanup)
    }

    @Test func aConnectionFromAnOlderVersionLearnsWhichStoreItUses() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture])
        defer { session.cleanup() }
        try session.restore(fixture)
        await session.workspace.waitUntilStarted()
        #expect(try session.savedConnection()?.storeInstallID == fixture.store.installID)

        session.folders[fixture.store.identity] = fixture.folder.appending(component: "fallback")
        session.relaunch()
        await session.workspace.waitUntilStarted()

        #expect(session.workspace.startupError == Self.otherStore)
        #expect(try session.savedConnection()?.storeInstallID == fixture.store.installID)
        #expect(await session.workspace.disconnect() == .dataLeftOnDevice)
        #expect(session.workspace.canFinishCleanup)
    }

    @Test func aStoreWaitingForCleanupNeverComesBackAfterReconnectingOnAnotherStore() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture])
        defer { session.cleanup() }
        try await session.pin(fixture)
        try await session.sync()
        #expect(await session.visibleTasks().count == 6)
        try await Self.queueCapture(in: fixture)
        try session.closeLiveStore()
        session.folders[fixture.store.identity] = fixture.folder.appending(component: "fallback")
        #expect(await session.workspace.disconnect() == .dataLeftOnDevice)
        try await session.pin(fixture)
        try await session.sync()
        let reconnected = try #require(try session.savedConnection())
        #expect(reconnected.storeInstallID != fixture.store.installID)

        session.folders = [:]
        session.relaunch()
        await session.workspace.waitUntilStarted()
        #expect(await session.visibleTasks().isEmpty)
        await session.workspace.finishPendingCleanup()?.value

        #expect(await session.visibleTasks().isEmpty)
        #expect(session.workspace.startupError != nil && session.workspace.canSignOut)
        #expect(try session.savedConnection() == reconnected)
        #expect(session.defaults.data(forKey: PendingCleanup.key) == nil)
        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
        #expect(try await fixture.store.workspaceProjection().tasks.isEmpty)
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.queued])

        session.workspace.retryStartup()
        await session.workspace.waitUntilStarted()
        #expect(session.workspace.tasks == nil)
        #expect(await session.workspace.disconnect() == .dataLeftOnDevice)
        try await session.pin(fixture)
        #expect(await session.visibleTasks().isEmpty)
        #expect(try session.savedConnection()?.storeInstallID == fixture.store.installID)
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.queued])
        try await session.sync()
        #expect(await !session.visibleTasks().isEmpty)
    }

    @Test(arguments: [true, false])
    func aSessionNeverMovesToAStoreItWasNotSavedFor(byConnectingAgain: Bool) async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture])
        defer { session.cleanup() }
        try await session.pin(fixture)
        try await session.sync()
        let saved = try #require(try session.savedConnection())
        let fallback = fixture.folder.appending(component: "fallback")
        session.folders[fixture.store.identity] = fallback

        if byConnectingAgain {
            try await session.pin(fixture)
            #expect(session.workspace.onboarding.phase == .failed(Self.otherStore))
            #expect(session.workspace.tasks?.repository.installID == fixture.store.installID)
        } else {
            session.relaunch()
            await session.workspace.waitUntilStarted()
            #expect(await session.visibleTasks().isEmpty)
            #expect(session.workspace.startupError != nil && session.workspace.canSignOut)
        }
        await session.workspace.tasks?.synchronize(waitForCurrent: true)
        #expect(try session.savedConnection() == saved)

        session.folders = [:]
        session.relaunch()
        await session.workspace.waitUntilStarted()
        #expect(await session.visibleTasks().count == 6)
        #expect(await session.workspace.disconnect() == .signedOut)
        #expect(session.defaults.data(forKey: PendingCleanup.key) == nil)

        session.folders[fixture.store.identity] = fallback
        try await session.pin(fixture)
        #expect(session.workspace.startup == .ready)
        #expect(await session.visibleTasks().isEmpty)
    }

    @Test func aStoppedSwitchNeverResumesOnAnotherStore() async throws {
        let (first, second) = try (WorkspaceFixture(), WorkspaceFixture(workspaceID: "second"))
        defer { first.cleanup(); second.cleanup() }
        let session = try WorkspaceSession([first, second])
        defer { session.cleanup() }
        try await session.pin(first)
        try await session.sync()
        let saved = try session.savedConnection()
        try session.closeLiveStore()
        session.folders[first.store.identity] = first.folder.appending(component: "fallback")

        try await session.pin(second)

        #expect(session.workspace.tasks == nil && session.workspace.canRetryStartup)
        #expect(try session.savedConnection() == saved)
        #expect(session.defaults.data(forKey: PendingCleanup.key) == nil)
        session.folders = [:]
        session.workspace.retryStartup()
        await session.workspace.waitUntilStarted()
        #expect(await session.visibleTasks().count == 6)
    }

    @Test func cleanupLeavesTheLiveSessionOfTheSameWorkspaceAlone() async throws {
        let (fixture, session) = try await Self.reconnectedOnAnotherStore()
        defer { fixture.cleanup(); session.cleanup() }
        try await session.leaveReminderAndWidgets(of: fixture)
        session.folders = [:]

        await session.workspace.finishPendingCleanup()?.value

        #expect(await session.visibleTasks().count == 6)
        #expect(await session.reminders().count == 3)
        #expect(session.activeStore.current == fixture.store.identity.key)
        #expect(session.workspace.canFinishCleanup)
    }

    @Test func connectingAgainWhileAnotherStoreWaitsForCleanupExplainsHowToGoOn() async throws {
        let (fixture, session) = try await Self.reconnectedOnAnotherStore()
        defer { fixture.cleanup(); session.cleanup() }
        let saved = try session.savedConnection()
        session.folders = [:]

        try await session.pin(fixture)
        #expect(session.workspace.onboarding.phase == .failed(Self.otherStore))
        #expect(try session.savedConnection() == saved)

        #expect(await session.workspace.disconnect() == .signedOut)
        #expect(session.workspace.canFinishCleanup)
        try await session.pin(fixture)
        #expect(session.workspace.startup == .ready)
        #expect(session.defaults.data(forKey: PendingCleanup.key) == nil)
        #expect(await session.visibleTasks().isEmpty)
    }

    @Test func startupAndCleanupNeverOpenTheSameWorkspaceTogether() async throws {
        let (fixture, session) = try await Self.reconnectedOnAnotherStore()
        defer { fixture.cleanup(); session.cleanup() }
        session.folders = [:]
        let (starting, cleaning) = (Latch(), Latch())
        var opened = 0
        session.assembling = { _, _ in
            opened += 1
            if opened == 1 { await starting.wait() }
            if opened == 2 { await cleaning.wait() }
            return nil
        }

        session.relaunch()
        try await eventually { starting.isAwaited }
        try? await Task.sleep(for: .milliseconds(50))
        #expect(opened == 1)
        starting.open()
        try await eventually { cleaning.isAwaited }
        #expect(session.workspace.canRetryStartup)
        session.workspace.retryStartup()
        try? await Task.sleep(for: .milliseconds(50))
        #expect(opened == 2)
        cleaning.open()
        await session.workspace.waitUntilStarted()

        #expect(opened == 3)
        #expect(session.workspace.startupError == Self.otherStore)
        #expect(session.defaults.data(forKey: PendingCleanup.key) == nil)
    }

    @Test(arguments: 0...5)
    func aSignOutStoppedAtAnyStepIsFinishedByTheNextLaunch(step: Int) async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture], authorization: .oauth)
        defer { session.cleanup() }
        try await session.leaveReminderAndWidgets(of: fixture)
        try session.restore(fixture)
        await session.workspace.waitUntilStarted()
        #expect(await session.visibleTasks().count == 6)
        let stopped = session.workspace
        if step == 0 {
            await fixture.transport.onNextSnapshot { await session.steps.latch.wait() }
            Task { await stopped.tasks?.synchronize(waitForCurrent: true) }
            try await eventually { session.steps.latch.isAwaited }
        } else {
            session.steps.count(stoppingAt: step)
        }
        try await Self.queueCapture(in: fixture)

        let signOut = Task { await stopped.disconnect() }
        try await eventually { session.steps.latch.isAwaited && stopped.tasks?.contents == nil }
        #expect(try session.savedConnection() != nil)
        #expect(stopped.offlineDataNotice == nil && !stopped.canFinishCleanup)
        session.relaunch()
        await session.workspace.waitUntilStarted()

        #expect(await session.visibleTasks().isEmpty)
        #expect(session.workspace.requiresOnboarding)
        await session.workspace.finishPendingCleanup()?.value
        #expect(try session.savedConnection() == nil)
        #expect(session.defaults.data(forKey: PendingCleanup.key) == nil)
        #expect(session.workspace.offlineDataNotice == nil)
        #expect(session.signedOut.map(\.absoluteString) == [fixture.store.identity.origin])
        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
        #expect(try await fixture.store.workspaceProjection().tasks.isEmpty)
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.queued])
        #expect(await session.reminders().isEmpty)
        #expect(session.activeStore.current == nil)

        session.steps.latch.open()
        _ = await signOut.value
    }

    @Test func aSignOutHasFiveStepsBeforeTheConnectionIsGone() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture], authorization: .oauth)
        defer { session.cleanup() }
        try await session.leaveReminderAndWidgets(of: fixture)
        try session.restore(fixture)
        await session.workspace.waitUntilStarted()
        session.steps.count()

        #expect(await session.workspace.disconnect() == .signedOut)

        #expect(session.steps.reached == 6)
        #expect(session.savedAtSignOut == [nil])
        #expect(session.defaults.data(forKey: PendingCleanup.key) == nil)
    }

    @Test(arguments: [true, false])
    func anInterruptedSignOutIsFinishedInsteadOfRestored(storeOpens: Bool) async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        var opens = storeOpens
        let session = try WorkspaceSession([fixture], authorization: .oauth) { _ in if !opens { throw OpenFailure() } }
        defer { session.cleanup() }
        try await session.leaveReminderAndWidgets(of: fixture)
        try await Self.queueCapture(in: fixture)
        let connection = try session.connection(for: fixture)
        session.defaults.set(try JSONEncoder().encode([PendingCleanup(connection: connection, cause: .unavailable)]), forKey: PendingCleanup.key)

        try session.restore(fixture)
        await session.workspace.waitUntilStarted()
        await session.workspace.finishPendingCleanup()?.value

        #expect(session.workspace.requiresOnboarding)
        #expect(try session.savedConnection() == nil)
        #expect(session.signedOut.map(\.absoluteString) == [fixture.store.identity.origin])
        #expect(await session.reminders().isEmpty)
        #expect(session.activeStore.current == nil)
        #expect(session.workspace.canFinishCleanup == !storeOpens)

        opens = true
        await session.workspace.finishPendingCleanup()?.value
        #expect(session.workspace.offlineDataNotice == nil)
        #expect(session.defaults.data(forKey: PendingCleanup.key) == nil)
        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.queued])
    }

    @Test(arguments: 1...4, [true, false])
    func nothingFinishesASignOutThatIsStillRunning(step: Int, byActivation: Bool) async throws {
        let (fixture, other) = try (WorkspaceFixture(), WorkspaceFixture(workspaceID: "second"))
        defer { fixture.cleanup(); other.cleanup() }
        let session = try WorkspaceSession([fixture, other])
        defer { session.cleanup() }
        try await session.pin(fixture)
        try await session.sync()
        try await Self.queueCapture(in: fixture)
        session.assembling = { _, _ in throw OpenFailure() }
        session.relaunch()
        await session.workspace.waitUntilStarted()
        #expect(session.workspace.canRetryStartup)
        session.assembling = nil
        session.steps.count(stoppingAt: step)
        let stopped = session.workspace
        let signOut = Task { await stopped.disconnect() }
        try await eventually { session.steps.latch.isAwaited }

        if byActivation {
            stopped.synchronizeNow()
            try? await Task.sleep(for: .milliseconds(100))
        } else {
            await stopped.finishPendingCleanup()?.value
        }
        try await session.verify(other)
        #expect(await !stopped.pinWorkspace())

        #expect(try Self.savedCleanups(in: session).map(\.cause) == [.signOutStarted])
        session.relaunch()
        await session.workspace.waitUntilStarted()
        #expect(session.workspace.requiresOnboarding)
        #expect(await session.visibleTasks().isEmpty)
        await session.workspace.finishPendingCleanup()?.value
        #expect(try session.savedConnection() == nil)
        #expect(try Self.savedCleanups(in: session).isEmpty)
        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.queued])

        session.steps.latch.open()
        _ = await signOut.value
    }

    @Test func aCleanupRequestedDuringSignOutRunsRightAfterIt() async throws {
        let (first, second) = try (WorkspaceFixture(), WorkspaceFixture(workspaceID: "second"))
        defer { first.cleanup(); second.cleanup() }
        let session = try WorkspaceSession([first, second])
        defer { session.cleanup() }
        try await first.repository.synchronize(poll: false)
        try await session.start(second)
        let waiting = PendingCleanup(connection: try session.connection(for: first), cause: .unavailable)
        session.defaults.set(try JSONEncoder().encode([waiting]), forKey: PendingCleanup.key)
        var opens = false
        session.assembling = { connection, _ in
            if connection.identity == first.store.identity && !opens { throw OpenFailure() }
            return nil
        }
        session.relaunch()
        await session.workspace.finishPendingCleanup()?.value
        #expect(session.workspace.canFinishCleanup)
        session.steps.count(stoppingAt: 1)
        let signOut = Task { await session.workspace.disconnect() }
        try await eventually { session.steps.latch.isAwaited }

        opens = true
        session.workspace.synchronizeNow()
        session.steps.latch.open()

        #expect(await signOut.value == .signedOut)
        try await eventually { !session.workspace.canFinishCleanup }
        #expect(try Self.savedCleanups(in: session).isEmpty)
        #expect(try await first.store.meta()[.cursorSeq] == nil)
    }

    @Test(arguments: [true, false])
    func extensionsLoseAWorkspaceAsSoonAsItsSignOutIsRecorded(storeOpens: Bool) async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture])
        defer { session.cleanup() }
        if !storeOpens { session.assembling = { _, _ in throw OpenFailure() } }
        let task = "tsk_" + String(repeating: "0", count: 26)
        try await fixture.transport.setSnapshot(WorkspaceFixture.snapshot(rewriting: [#""id":"a""#: #""id":"\#(task)""#]))
        try await fixture.repository.synchronize(poll: false)
        session.activeStore.activate(fixture.store.identity.key)
        try session.restore(fixture)
        await session.workspace.waitUntilStarted()
        #expect((session.workspace.tasks != nil) == storeOpens)
        let extensions = try ExtensionProbe(fixture: fixture, activeStore: session.activeStore)
        #expect(extensions.read() == .init(widget: true, intents: true, share: true))

        let clearing = Latch()
        if storeOpens {
            await fixture.transport.onNextSnapshot { await clearing.wait() }
            Task { [tasks = session.workspace.tasks] in await tasks?.synchronize(waitForCurrent: true) }
            try await eventually { clearing.isAwaited }
        } else {
            session.assembling = { _, _ in await clearing.wait(); return nil }
        }
        let stopped = session.workspace
        let signOut = Task { await stopped.disconnect() }
        try await eventually { (try? Self.savedCleanups(in: session))?.map(\.cause) == [.signOutStarted] && clearing.isAwaited }
        #expect(try await fixture.store.meta()[.cursorSeq] != nil)
        #expect(extensions.read() == .nothing)

        session.relaunch()
        #expect(extensions.read() == .nothing)
        #expect(session.workspace.requiresOnboarding)
        #expect(try Self.savedCleanups(in: session).map(\.cause) == [.signOutStarted])

        clearing.open()
        _ = await signOut.value
        await session.workspace.finishPendingCleanup()?.value
        #expect(extensions.read() == .nothing)
        #expect(try Self.savedCleanups(in: session).isEmpty)
    }

    @Test func aLaunchHidesAWorkspaceWhoseSignOutIsStillRecorded() async throws {
        let (fixture, other) = try (WorkspaceFixture(), WorkspaceFixture(workspaceID: "second"))
        defer { fixture.cleanup(); other.cleanup() }
        let session = try WorkspaceSession([fixture, other])
        defer { session.cleanup() }
        let record = PendingCleanup(connection: try session.connection(for: fixture), cause: .signOutStarted)
        for shown in [fixture, other] {
            session.defaults.set(try JSONEncoder().encode([record]), forKey: PendingCleanup.key)
            session.activeStore.activate(shown.store.identity.key)
            try session.restore(fixture)
            #expect(session.activeStore.current == (shown.store.identity == fixture.store.identity ? nil : shown.store.identity.key))
            await session.workspace.finishPendingCleanup()?.value
        }
    }

    @Test func aStartingSignOutLeavesThePointerOfAnotherWorkspaceAlone() async throws {
        let (fixture, other) = try (WorkspaceFixture(), WorkspaceFixture(workspaceID: "second"))
        defer { fixture.cleanup(); other.cleanup() }
        let session = try WorkspaceSession([fixture, other])
        defer { session.cleanup() }
        try await session.start(fixture)
        session.activeStore.activate(other.store.identity.key)
        session.steps.count(stoppingAt: 1)

        let signOut = Task { await session.workspace.disconnect() }
        try await eventually { session.steps.latch.isAwaited }

        #expect(session.activeStore.current == other.store.identity.key)
        session.steps.latch.open()
        #expect(await signOut.value == .signedOut)
    }

    @Test(arguments: [true, false])
    func cancellingWhileTheNewWorkspaceOpensKeepsTheOldOne(editingTheAddress: Bool) async throws {
        let (first, second) = try (WorkspaceFixture(), WorkspaceFixture(workspaceID: "second"))
        defer { first.cleanup(); second.cleanup() }
        let session = try WorkspaceSession([first, second], authorization: .oauth)
        defer { session.cleanup() }
        try await session.start(first)
        try await session.sync()
        let old = try #require(session.grants[Self.issuer(of: first)])
        try await session.signIn(to: second, receiving: Self.grant("new", for: second))
        let opening = Latch()
        session.assembling = { connection, _ in
            if connection.identity == second.store.identity { await opening.wait() }
            return nil
        }

        let pin = Task { await session.workspace.pinWorkspace() }
        try await eventually { opening.isAwaited }
        if editingTheAddress { session.workspace.onboarding.origin = "https://elsewhere.example.test" }
        else { session.workspace.endOnboarding() }
        opening.open()
        _ = await pin.value

        #expect(session.workspace.workspaceSlug == first.store.identity.workspaceId)
        #expect(session.workspace.onboarding.phase == .entry)
        #expect(try session.savedConnection()?.identity == first.store.identity)
        #expect(try await first.store.meta()[.cursorSeq] != nil)
        #expect(session.grants[old.endpoints.issuer] == old)
        #expect(session.server.revoked == ["new-refresh"])
    }

    @Test func aSwitchThatIsClearingDataCannotBeCancelled() async throws {
        let (first, second) = try (WorkspaceFixture(), WorkspaceFixture(workspaceID: "second"))
        defer { first.cleanup(); second.cleanup() }
        let session = try WorkspaceSession([first, second], authorization: .oauth)
        defer { session.cleanup() }
        try await session.start(first)
        try await session.verify(second)
        let purging = Latch()
        session.onNextPurge { await purging.wait() }
        #expect(!session.workspace.onboarding.committing)

        let pin = Task { await session.workspace.pinWorkspace() }
        try await eventually { purging.isAwaited }
        #expect(session.workspace.onboarding.committing)
        let attempt = try #require(session.workspace.onboarding.verifiedAttempt)
        session.workspace.endOnboarding()
        await session.workspace.onboarding.verify()
        #expect(session.workspace.onboarding.verifiedAttempt == attempt)
        purging.open()
        _ = await pin.value

        #expect(session.workspace.workspaceSlug == "second")
        #expect(!session.workspace.onboarding.committing)
        #expect(session.workspace.onboarding.phase == .entry)
    }

    @Test func remindersStayUntilTheOfflineDataIsCleared() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try WorkspaceSession([fixture])
        defer { session.cleanup() }
        try await session.leaveReminderAndWidgets(of: fixture)
        try await session.start(fixture)
        let purging = Latch()
        session.onNextPurge { await purging.wait() }

        let signOut = Task { await session.workspace.disconnect() }
        try await eventually { purging.isAwaited }
        #expect(await session.reminders().count == 3)
        purging.open()

        #expect(await signOut.value == .signedOut)
        #expect(await session.reminders().isEmpty)
        #expect(session.widgetReloads > 0)
    }

    @Test func anUnreadableCleanupRecordIsReported() async throws {
        let session = try WorkspaceSession([])
        defer { session.cleanup() }
        session.defaults.set(Data("not a record".utf8), forKey: PendingCleanup.key)
        session.relaunch()

        #expect(session.workspace.offlineDataNotice?.hasPrefix("Taskoid could not read the pending cleanup record") == true)
        #expect(session.workspace.offlineDataNotice?.contains("Your saved connection") == false)
        #expect(!session.workspace.canFinishCleanup)
    }

    private static let unknownEdits = "Taskoid could not check for unsent changes. If there are any, they stay on this device. Connect to this workspace again to send or review them."
    private static let otherStore = "Taskoid could not open the offline data this workspace uses on this device. Try again. If that does not help, sign out and connect again. Unsent changes stay on this device."
    private static let unreadableNotice = "Taskoid could not read which workspace was connected"

    private static func reconnectedOnAnotherStore() async throws -> (WorkspaceFixture, WorkspaceSession) {
        let fixture = try WorkspaceFixture()
        let session = try WorkspaceSession([fixture])
        try await session.pin(fixture)
        try await session.sync()
        try session.closeLiveStore()
        session.folders[fixture.store.identity] = fixture.folder.appending(component: "fallback")
        #expect(await session.workspace.disconnect() == .dataLeftOnDevice)
        try await session.pin(fixture)
        try await session.sync()
        return (fixture, session)
    }

    private static func live(_ connection: WorkspaceConnection, _ credentials: ConnectionCredentials, in session: WorkspaceSession,
                             of fixture: WorkspaceFixture, widgetsInvalidated: @escaping @Sendable () async -> Void = {},
                             widgetsChanged: @escaping @Sendable () async -> Void = {}) throws -> MacWorkspaceModel.Prepared {
        let store = try GRDBTaskoidStore.open(at: fixture.folder.appending(component: "store.sqlite"), identity: connection.identity,
                                              options: .init(observesSuspensionNotifications: false))
        let opened = WorkspaceRepository.OpenedStore(store: store, location: .init(storesDirectory: fixture.folder, widgetsAvailable: true),
                                                     attributionHost: "taskoid-test")
        let (portfolio, tasks) = try WorkspaceRepository.live(
            opened: opened, connection: connection, sessionID: UUID(), appGroup: session.suite,
            widgetsInvalidated: widgetsInvalidated, credentials: credentials, widgetsChanged: widgetsChanged
        )
        return (portfolio, tasks, nil)
    }

    private static func issuer(of fixture: WorkspaceFixture) throws -> URL { try #require(URL(string: fixture.store.identity.origin)) }

    private static func grant(_ name: String, for fixture: WorkspaceFixture, expiresAt: Date = .distantFuture) throws -> OAuthGrant {
        try OAuthGrant(endpoints: OAuthOnboardingTests.endpoints(origin: fixture.store.identity.origin), accessToken: "\(name)-access",
                       refreshToken: "\(name)-refresh", expiresAt: expiresAt, scope: "tasks:read")
    }

    private static func rotatedGrant(for fixture: WorkspaceFixture) throws -> OAuthGrant {
        let secret = String(repeating: "0", count: 24) + "_" + String(repeating: "a", count: 43)
        return try OAuthGrant(endpoints: OAuthOnboardingTests.endpoints(origin: fixture.store.identity.origin), accessToken: "tkat_\(secret)",
                              refreshToken: "tkrt_\(secret)", expiresAt: .distantFuture, scope: "tasks:read")
    }

    private static func withoutKeys(_ keys: [String], in value: some Encodable) throws -> Data {
        var object = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? [String: Any])
        for key in keys { object[key] = nil }
        return try JSONSerialization.data(withJSONObject: object)
    }

    private static func savedCleanups(in session: WorkspaceSession) throws -> [PendingCleanup] {
        try session.defaults.data(forKey: PendingCleanup.key).map { try JSONDecoder().decode([PendingCleanup].self, from: $0) } ?? []
    }

    private static func queueCapture(in fixture: WorkspaceFixture) async throws {
        try await fixture.repository.engine.enqueue(.quickCapture(
            QuickCapture(text: "Unsent capture", referenceInstant: WorkspaceFixture.now, timezone: "UTC", locale: .en)
        ))
    }
}
