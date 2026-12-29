import Foundation
import Synchronization
import TaskoidSync
import Testing
@testable import TaskoidFeatures

@MainActor
@Suite struct SignInGuidanceTests {
    private static let denied = "The server did not grant access to this workspace. Check the Tailscale owner and pinned connection."
    private static let login = URL(string: "https://taskoid.invalid/login")

    private final class Calls: Sendable {
        let count = Mutex(0)
    }

    private func onboarding(failing error: SyncError, options: SignInOptions?, calls: Calls = Calls()) -> OnboardingModel {
        let model = OnboardingModel(discover: { _ in throw error }, signInOptions: { _ in
            calls.count.withLock { $0 += 1 }
            guard let options else { throw SyncError.network }
            return options
        }, probeOAuth: { _ in .dormant })
        model.origin = "https://taskoid.invalid"
        return model
    }

    @Test func dormantServersKeepBareResponsesUnconfirmed() async {
        for options in [SignInOptions.dormant, nil] {
            let model = onboarding(failing: .httpDenial(status: 401), options: options)
            await model.verify()
            #expect(model.phase == .failed("The server response could not confirm workspace access. Try again or check the connection settings."))
            #expect(model.browserSignIn == nil)
        }
    }

    @Test func anOpenTogetherServerOffersTheBrowserBesideTheUsualDenial() async {
        let model = onboarding(failing: .problem(.unauthorized), options: .init(policy: .open, together: true))
        await model.verify()
        #expect(model.phase == .failed(Self.denied))
        #expect(model.browserSignIn == Self.login)
    }

    @Test func aTogetherOnlyServerExplainsWhereTheAppConnects() async {
        let model = onboarding(failing: .accessLost, options: .init(policy: .togetherOnly, together: true))
        await model.verify()
        #expect(model.phase == .failed(SignInGuidance.togetherOnlyMessage))
        #expect(model.browserSignIn == Self.login)
        model.origin = "https://other.invalid"
        #expect(model.phase == .entry)
        #expect(model.browserSignIn == nil)
    }

    @Test func nonDenialFailuresNeverConsultTheServerConfig() async {
        for error in [SyncError.network, .problem(.unavailable), .problem(.tailnetIdentityUnavailable), .invalidResponse,
                      .problem(.signInDenied), .problem(.signInUnavailable)] {
            let calls = Calls()
            let model = onboarding(failing: error, options: .init(policy: .togetherOnly, together: true), calls: calls)
            await model.verify()
            #expect(calls.count.withLock { $0 } == 0)
            #expect(model.browserSignIn == nil)
            #expect(model.phase == .failed(ConnectionFeedback.message(for: error)))
        }
    }

    @Test func aVerifiedWorkspaceNeverReadsTheSignInConfig() async {
        let calls = Calls()
        let connection = WorkspaceConnection(origin: URL(string: "https://taskoid.invalid")!, principalID: "owner", workspaceID: "wsp",
                                             slug: "acme", name: "Acme", timezone: "UTC", weekStart: 1)
        let model = OnboardingModel(discover: { _ in connection }, signInOptions: { _ in
            calls.count.withLock { $0 += 1 }
            return .init(policy: .togetherOnly, together: true)
        })
        model.origin = "https://taskoid.invalid"
        await model.verify()
        #expect(model.phase == .verified(connection))
        #expect(calls.count.withLock { $0 } == 0)
    }

    @Test func signInProblemsReadAsPlainMessagesWithoutServerDetails() {
        let deniedMessage = ConnectionFeedback.message(for: SyncError.problem(.signInDenied))
        let unavailableMessage = ConnectionFeedback.message(for: SyncError.problem(.signInUnavailable))
        #expect(deniedMessage == "This Together account is not the owner of this Taskoid server. Sign in with the owner's account.")
        #expect(unavailableMessage == "Together sign-in is unavailable on this server. Its operator has to restore it before anyone can sign in.")
        #expect(unavailableMessage != ConnectionFeedback.message(for: SyncError.problem(.unavailable)))
        let guidance = SignInGuidance(after: SyncError.problem(.signInDenied), options: .init(policy: .togetherOnly, together: true),
                                      origin: URL(string: "https://taskoid.invalid"))
        #expect(guidance == .init(message: deniedMessage, browserSignIn: nil))
    }

    @Test func aRejectedOriginNeverProducesABrowserSignIn() async {
        let calls = Calls()
        let model = OnboardingModel(discover: { _ in throw SyncError.accessLost }, signInOptions: { _ in
            calls.count.withLock { $0 += 1 }
            return .init(policy: .togetherOnly, together: true)
        })
        model.origin = "https://user:secret@taskoid.invalid"
        await model.verify()
        #expect(model.phase == .failed("Enter a server origin, without credentials, a path, or a query."))
        #expect(model.browserSignIn == nil)
        #expect(calls.count.withLock { $0 } == 0)
    }
}
