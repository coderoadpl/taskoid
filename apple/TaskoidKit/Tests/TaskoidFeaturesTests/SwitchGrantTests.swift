import Foundation
import TaskoidStore
import TaskoidSync
import Testing
@testable import TaskoidFeatures

@MainActor
@Suite(.timeLimit(.minutes(1)))
struct SwitchGrantTests {
    private struct OpenFailure: Error {}

    @Test(arguments: [true, false])
    func cancellingASwitchRevokesTheNewGrantAndKeepsTheOldOne(sameServer: Bool) async throws {
        let (first, second) = try Self.fixtures(sameServer: sameServer)
        defer { first.cleanup(); second.cleanup() }
        let session = try WorkspaceSession([first, second], authorization: .oauth)
        defer { session.cleanup() }
        let (old, new) = try (Self.grant("old", for: first), Self.grant("new", for: second))
        try session.grants.save(old)
        try await session.start(first)
        session.workspace.connectionSettingsPresented = true
        try await session.signIn(to: second, receiving: new)
        #expect(session.grants[old.endpoints.issuer] == old)

        session.workspace.connectionSettingsPresented = false
        await session.workspace.onboarding.discarding?.value

        #expect(session.server.revoked == ["new-refresh"])
        #expect(session.grants[old.endpoints.issuer] == old)
        #expect(sameServer || session.grants[new.endpoints.issuer] == nil)
        #expect(session.workspace.workspaceSlug == first.store.identity.workspaceId)
    }

    @Test(arguments: [true, false])
    func aFailedSwitchRevokesTheNewGrantAndKeepsTheOldOne(sameServer: Bool) async throws {
        let (first, second) = try Self.fixtures(sameServer: sameServer)
        defer { first.cleanup(); second.cleanup() }
        var failures = 0
        let session = try WorkspaceSession([first, second], authorization: .oauth) {
            guard $0 == first.store.identity, failures > 0 else { return }
            failures -= 1
            throw OpenFailure()
        }
        defer { session.cleanup() }
        let (old, new) = try (Self.grant("old", for: first), Self.grant("new", for: second))
        try session.grants.save(old)
        try await session.start(first)
        try await session.signIn(to: second, receiving: new)
        try session.closeLiveStore()
        failures = 1

        await session.workspace.pinWorkspace()

        #expect(session.workspace.workspaceSlug == first.store.identity.workspaceId)
        #expect(session.server.revoked == ["new-refresh"])
        #expect(session.grants[old.endpoints.issuer] == old)
        #expect(sameServer || session.grants[new.endpoints.issuer] == nil)
    }

    @Test(arguments: [true, false])
    func aCommittedSwitchRevokesTheOldGrantAfterSavingTheNewConnection(sameServer: Bool) async throws {
        let (first, second) = try Self.fixtures(sameServer: sameServer)
        defer { first.cleanup(); second.cleanup() }
        let session = try WorkspaceSession([first, second], authorization: .oauth)
        defer { session.cleanup() }
        let (old, new) = try (Self.grant("old", for: first), Self.grant("new", for: second))
        try session.grants.save(old)
        try await session.start(first)
        try await session.signIn(to: second, receiving: new)

        await session.workspace.pinWorkspace()

        #expect(session.workspace.workspaceSlug == "second")
        #expect(session.server.revoked == ["old-refresh"])
        #expect(session.server.savedAtRevocation == [second.store.identity])
        #expect(session.grants[new.endpoints.issuer]?.refreshToken == new.refreshToken)
        #expect(try session.grants[new.endpoints.issuer]?.id == #require(session.savedConnection()?.grantID))
        #expect(sameServer || session.grants[old.endpoints.issuer] == nil)
    }

    @Test func startingAnotherCheckRevokesAnUnusedGrant() async throws {
        let (first, second) = try Self.fixtures(sameServer: true)
        defer { first.cleanup(); second.cleanup() }
        let session = try WorkspaceSession([first, second], authorization: .oauth)
        defer { session.cleanup() }
        try await session.signIn(to: first, receiving: Self.grant("unused", for: first))

        try await session.verify(second)
        await session.workspace.onboarding.discarding?.value

        #expect(session.server.revoked == ["unused-refresh"])
        #expect(try session.grants[Self.issuer(of: first)] == nil)
    }

    private static func fixtures(sameServer: Bool) throws -> (WorkspaceFixture, WorkspaceFixture) {
        let first = try WorkspaceFixture()
        return try (first, WorkspaceFixture(workspaceID: "second", origin: sameServer ? first.store.identity.origin : "https://other.example.test"))
    }

    private static func issuer(of fixture: WorkspaceFixture) throws -> URL { try #require(URL(string: fixture.store.identity.origin)) }

    private static func grant(_ name: String, for fixture: WorkspaceFixture) throws -> OAuthGrant {
        try OAuthGrant(endpoints: OAuthOnboardingTests.endpoints(origin: fixture.store.identity.origin), accessToken: "\(name)-access",
                       refreshToken: "\(name)-refresh", expiresAt: .distantFuture, scope: "tasks:read")
    }
}
