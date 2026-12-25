import Foundation
import Synchronization
import TaskoidStore
import TaskoidSync
import TaskoidSystem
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
        let session = try Session([first, second], authorization: .oauth)
        defer { session.cleanup() }
        try await session.start(first)
        try await first.repository.synchronize(poll: false)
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
        let session = try Session([fixture], authorization: .oauth)
        defer { session.cleanup() }
        try await session.start(fixture)
        try await fixture.repository.synchronize(poll: false)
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
        let session = try Session([first, second], authorization: .oauth)
        defer { session.cleanup() }
        try await session.start(first)

        try await session.pin(second)

        #expect(session.signedOut.map(\.absoluteString) == (sameServer ? [] : [first.store.identity.origin]))
    }

    @Test func switchingStaysOnTheOldWorkspaceWhenItsOfflineDataCannotBeCleared() async throws {
        let first = try WorkspaceFixture()
        defer { first.cleanup() }
        let second = try WorkspaceFixture(workspaceID: "second")
        defer { second.cleanup() }
        let session = try Session([first, second])
        defer { session.cleanup() }
        try await session.start(first)
        try first.store.close()

        try await session.pin(second)

        let message = "Taskoid could not clear its offline data. Try signing out again."
        #expect(session.workspace.signOutError == message)
        #expect(session.workspace.onboarding.phase == .failed(message))
        #expect(session.workspace.workspaceSlug == first.store.identity.workspaceId)
        #expect(try session.savedConnection()?.identity == first.store.identity)
    }

    @Test func signOutStaysReachableWhenTheLocalStoreCannotOpen() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try Session([fixture], authorization: .oauth) { throw OpenFailure() }
        defer { session.cleanup() }
        try session.restore(fixture)
        await session.workspace.waitUntilStarted()
        #expect(session.workspace.startupError != nil && session.workspace.canSignOut)

        #expect(await session.workspace.disconnect())

        #expect(!session.workspace.canSignOut && session.workspace.requiresOnboarding)
        #expect(session.signedOut.map(\.absoluteString) == [fixture.store.identity.origin])
        #expect(try session.savedConnection() == nil)
    }

    @Test func signOutAfterAFailedStartClearsAStoreThatOpensAgain() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        try await fixture.repository.synchronize(poll: false)
        var attempts = 0
        let session = try Session([fixture]) {
            attempts += 1
            if attempts == 1 { throw OpenFailure() }
        }
        defer { session.cleanup() }
        try session.restore(fixture)
        await session.workspace.waitUntilStarted()
        #expect(session.workspace.startupError != nil)

        #expect(await session.workspace.disconnect())

        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
    }

    @Test func signOutStaysReachableWhenTheSavedConnectionIsUnreadable() async throws {
        let session = try Session([])
        defer { session.cleanup() }
        session.restore(Data("not a connection".utf8))
        #expect(session.workspace.startupError != nil && session.workspace.canSignOut)
        #expect(await session.workspace.disconnect())
        #expect(session.workspace.requiresOnboarding && !session.workspace.canSignOut)
        #expect(session.defaults.data(forKey: MacWorkspaceModel.key) == nil)
    }

    @Test func signOutWarnsOnlyAboutChangesThatWereNotSent() async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let session = try Session([fixture])
        defer { session.cleanup() }
        try await session.start(fixture)
        #expect(await session.workspace.signOutWarning() == nil)

        try await Self.queueCapture(in: fixture)
        try await Self.queueCapture(in: fixture)
        #expect(await session.workspace.signOutWarning()
            == "Unsent changes: 2. They stay on this device and are sent only after you connect to this workspace again.")

        try fixture.store.close()
        #expect(await session.workspace.signOutWarning()
            == "Taskoid could not check for unsent changes. Any it finds later are sent only after you connect to this workspace again.")
    }

    private static func queueCapture(in fixture: WorkspaceFixture) async throws {
        try await fixture.repository.engine.enqueue(.quickCapture(
            QuickCapture(text: "Unsent capture", referenceInstant: WorkspaceFixture.now, timezone: "UTC", locale: .en)
        ))
    }
}

@MainActor
private final class Session {
    let defaults: UserDefaults
    private(set) var workspace: MacWorkspaceModel
    private let suite = "taskoid-sign-out-\(UUID())"
    private let authorization: WorkspaceAuthorization?
    private let revoked = RevokedOrigins()
    private let next = NextConnection()
    private let makeModel: @MainActor () -> MacWorkspaceModel

    var signedOut: [URL] { revoked.origins.withLock { $0 } }

    init(_ fixtures: [WorkspaceFixture], authorization: WorkspaceAuthorization? = nil,
         opening: @escaping @MainActor () throws -> Void = {}) throws {
        let defaults = try #require(UserDefaults(suiteName: suite))
        self.defaults = defaults
        self.authorization = authorization
        makeModel = { [revoked, next] in
            let onboarding = OnboardingModel(discover: { _ in try #require(next.connection.withLock { $0 }) })
            return MacWorkspaceModel(defaults: defaults, onboarding: onboarding, monitorQuickAdd: false,
                                     signOutCredentials: { connection in revoked.origins.withLock { $0.append(connection.origin) } },
                                     assemble: { connection in
                try opening()
                let fixture = try #require(fixtures.first { $0.store.identity == connection.identity })
                return try (PortfolioRepository(store: fixture.store, transport: fixture.transport), fixture.repository, nil)
            })
        }
        workspace = makeModel()
    }

    func start(_ fixture: WorkspaceFixture) async throws {
        try await workspace.install(connection(for: fixture), persist: true, now: { WorkspaceFixture.now })
    }

    func restore(_ fixture: WorkspaceFixture) throws { restore(try JSONEncoder().encode(connection(for: fixture))) }

    func restore(_ saved: Data) {
        defaults.set(saved, forKey: MacWorkspaceModel.key)
        workspace = makeModel()
    }

    func pin(_ fixture: WorkspaceFixture) async throws {
        let connection = try connection(for: fixture)
        next.connection.withLock { $0 = connection }
        workspace.onboarding.origin = connection.origin.absoluteString
        await workspace.onboarding.verify()
        #expect(workspace.onboarding.phase == .verified(connection))
        await workspace.pinWorkspace()
    }

    func savedConnection() throws -> WorkspaceConnection? {
        try defaults.data(forKey: MacWorkspaceModel.key).map { try JSONDecoder().decode(WorkspaceConnection.self, from: $0) }
    }

    func cleanup() { defaults.removePersistentDomain(forName: suite) }

    private func connection(for fixture: WorkspaceFixture) throws -> WorkspaceConnection {
        let identity = fixture.store.identity
        return WorkspaceConnection(origin: try #require(URL(string: identity.origin)), principalID: identity.principalId,
                                   workspaceID: identity.workspaceId, slug: identity.workspaceId, name: "Fixture", timezone: "UTC",
                                   weekStart: 1, authorization: authorization)
    }
}

private final class RevokedOrigins: Sendable {
    let origins = Mutex<[URL]>([])
}

private final class NextConnection: Sendable {
    let connection = Mutex<WorkspaceConnection?>(nil)
}
