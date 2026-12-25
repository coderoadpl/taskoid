import Foundation
import Synchronization
import TaskoidSync
import Testing
@testable import TaskoidFeatures

@MainActor
struct OAuthOnboardingTests {
    nonisolated static let origin = "https://taskoid.example.test"

    @Test func aDormantServerKeepsTheExistingAccessFailure() async throws {
        let probes = Mutex(0)
        let model = OnboardingModel(discover: { _ in throw SyncError.httpDenial(status: 401) },
                                    signInOptions: { _ in .dormant },
                                    probeOAuth: { _ in probes.withLock { $0 += 1 }; return .dormant })
        model.origin = Self.origin
        await model.verify()
        #expect(model.phase == .failed(ConnectionFeedback.message(for: SyncError.httpDenial(status: 401))))
        #expect(probes.withLock { $0 } == 1)
    }

    @Test func anUnauthorizedOriginWithOAuthOffersSignIn() async throws {
        let endpoints = try Self.endpoints()
        let model = OnboardingModel(discover: { _ in throw SyncError.problem(.authRequired) }, probeOAuth: { _ in .available(endpoints) })
        model.origin = Self.origin
        await model.verify()
        #expect(model.phase == .signInAvailable(endpoints))
    }

    @Test func networkFailuresNeverProbeForOAuth() async throws {
        let probes = Mutex(0)
        let model = OnboardingModel(discover: { _ in throw SyncError.network },
                                    probeOAuth: { _ in probes.withLock { $0 += 1 }; return .available(try Self.endpoints()) })
        model.origin = Self.origin
        await model.verify()
        #expect(model.phase == .failed(ConnectionFeedback.message(for: SyncError.network)))
        #expect(probes.withLock { $0 } == 0)
    }

    @Test func temporarilyUnreadableCredentialsNeverOfferSignInAndExplainTheLocalRetry() async throws {
        let probes = Mutex(0)
        let options = Mutex(0)
        let model = OnboardingModel(discover: { _ in throw SyncError.credentialsUnavailable },
                                    signInOptions: { _ in options.withLock { $0 += 1 }; return .init(policy: .open, together: true) },
                                    probeOAuth: { _ in probes.withLock { $0 += 1 }; return .available(try Self.endpoints()) })
        model.origin = Self.origin
        await model.verify()
        let expected = "Taskoid cannot read your sign-in from the Keychain right now. Unlock your device or Keychain, then try again. Your offline data and unsent changes are kept."
        #expect(ConnectionFeedback.message(for: SyncError.credentialsUnavailable) == expected)
        #expect(model.phase == .failed(expected))
        #expect(probes.withLock { $0 } == 0 && options.withLock { $0 } == 0)
        #expect(model.browserSignIn == nil)
        #expect(!SignInGuidance.consultsServer(after: SyncError.credentialsUnavailable))
        let guidance = SignInGuidance(after: SyncError.credentialsUnavailable, options: .init(policy: .togetherOnly, together: true),
                                      origin: URL(string: Self.origin))
        #expect(guidance.message == expected && guidance.browserSignIn == nil)
    }

    @Test func aFailedProbeFallsBackToTheAccessFailure() async throws {
        let model = OnboardingModel(discover: { _ in throw SyncError.httpDenial(status: 401) },
                                    signInOptions: { _ in .dormant },
                                    probeOAuth: { _ in throw OAuthFailure.serverUnavailable })
        model.origin = Self.origin
        await model.verify()
        #expect(model.phase == .failed(ConnectionFeedback.message(for: SyncError.httpDenial(status: 401))))
    }

    @Test func anOAuthOfferTakesPrecedenceOverTheSignInConfig() async throws {
        let endpoints = try Self.endpoints()
        let reads = Mutex(0)
        let model = OnboardingModel(discover: { _ in throw SyncError.httpDenial(status: 401) },
                                    signInOptions: { _ in reads.withLock { $0 += 1 }; return .init(policy: .open, together: true) },
                                    probeOAuth: { _ in .available(endpoints) })
        model.origin = Self.origin
        await model.verify()
        #expect(model.phase == .signInAvailable(endpoints))
        #expect(model.browserSignIn == nil)
        #expect(reads.withLock { $0 } == 0)
    }

    @Test func aDormantOAuthServerStillOffersTogetherInTheBrowser() async throws {
        let model = OnboardingModel(discover: { _ in throw SyncError.httpDenial(status: 401) },
                                    signInOptions: { _ in .init(policy: .open, together: true) },
                                    probeOAuth: { _ in .dormant })
        model.origin = Self.origin
        await model.verify()
        #expect(model.phase == .failed(ConnectionFeedback.message(for: SyncError.httpDenial(status: 401))))
        #expect(model.browserSignIn == URL(string: "\(Self.origin)/login"))
    }

    @Test func signingInVerifiesAnOAuthConnection() async throws {
        let endpoints = try Self.endpoints()
        let connection = try Self.connection(authorization: .oauth)
        let opened = Mutex<[URL]>([])
        let model = OnboardingModel(discover: { _ in throw SyncError.httpDenial(status: 401) },
                                    probeOAuth: { _ in .available(endpoints) },
                                    signInOAuth: { received, authenticate, _ in
                                        #expect(received == endpoints)
                                        _ = try await authenticate(received.authorization)
                                        return connection
                                    })
        model.origin = Self.origin
        await model.verify()
        await model.signIn { url in
            opened.withLock { $0.append(url) }
            return url
        }
        #expect(model.phase == .verified(connection))
        #expect(opened.withLock { $0 } == [endpoints.authorization])
    }

    @Test func cancellingTheBrowserReturnsToTheSignInOffer() async throws {
        let endpoints = try Self.endpoints()
        let model = OnboardingModel(discover: { _ in throw SyncError.httpDenial(status: 401) },
                                    probeOAuth: { _ in .available(endpoints) },
                                    signInOAuth: { _, authenticate, _ in _ = try await authenticate(endpoints.authorization); throw OAuthFailure.signInRequired })
        model.origin = Self.origin
        await model.verify()
        await model.signIn { _ in throw CancellationError() }
        #expect(model.phase == .signInAvailable(endpoints))
    }

    @Test func aConnectionWithoutAnOAuthGrantIsRejected() async throws {
        let endpoints = try Self.endpoints()
        let legacy = try Self.connection(authorization: nil)
        let model = OnboardingModel(discover: { _ in throw SyncError.httpDenial(status: 401) },
                                    probeOAuth: { _ in .available(endpoints) },
                                    signInOAuth: { _, _, _ in legacy })
        model.origin = Self.origin
        await model.verify()
        await model.signIn { $0 }
        #expect(model.phase == .failed(ConnectionFeedback.message(for: SyncError.scopeMismatch)))
    }

    @Test func aDeclinedSignInExplainsItself() async throws {
        let endpoints = try Self.endpoints()
        let model = OnboardingModel(discover: { _ in throw SyncError.httpDenial(status: 401) },
                                    probeOAuth: { _ in .available(endpoints) },
                                    signInOAuth: { _, _, _ in throw OAuthFailure.authorizationDenied })
        model.origin = Self.origin
        await model.verify()
        await model.signIn { $0 }
        #expect(model.phase == .failed("Sign-in was declined in the browser."))
    }

    @Test(arguments: [WorkspaceAuthorization?.some(.oauth), nil])
    func disconnectingRevokesOnlyOAuthCredentials(authorization: WorkspaceAuthorization?) async throws {
        let fixture = try WorkspaceFixture()
        defer { fixture.cleanup() }
        let suite = "taskoid-oauth-sign-out-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let signedOut = Mutex<[URL]>([])
        let workspace = MacWorkspaceModel(defaults: defaults, onboarding: OnboardingModel(), monitorQuickAdd: false,
                                          signOutCredentials: { connection in signedOut.withLock { $0.append(connection.origin) } },
                                          assemble: { _, _ in
                                              try (PortfolioRepository(store: fixture.store, transport: fixture.transport), fixture.repository, nil)
                                          })
        let connection = try Self.connection(authorization: authorization)
        try await workspace.install(connection, persist: true, now: { WorkspaceFixture.now })
        #expect(await workspace.disconnect() == .signedOut)
        #expect(signedOut.withLock { $0 } == (authorization == .oauth ? [connection.origin] : []))
        #expect(defaults.data(forKey: MacWorkspaceModel.key) == nil)
    }

    nonisolated static func endpoints(origin: String = origin) throws -> OAuthEndpoints {
        let metadata: [String: Any] = [
            "issuer": origin,
            "authorization_endpoint": "\(origin)/oauth/authorize",
            "token_endpoint": "\(origin)/oauth/token",
            "revocation_endpoint": "\(origin)/oauth/revoke",
            "response_types_supported": ["code"],
            "grant_types_supported": ["authorization_code", "refresh_token"],
            "code_challenge_methods_supported": ["S256"],
            "token_endpoint_auth_methods_supported": ["none"],
            "authorization_response_iss_parameter_supported": true
        ]
        let data = try JSONSerialization.data(withJSONObject: metadata)
        return try OAuthDiscovery.endpoints(from: data, origin: #require(URL(string: origin)))
    }

    private static func connection(authorization: WorkspaceAuthorization?) throws -> WorkspaceConnection {
        WorkspaceConnection(origin: try #require(URL(string: origin)), principalID: "owner", workspaceID: "workspace", slug: "acme",
                            name: "Fixture", timezone: "UTC", weekStart: 1, authorization: authorization)
    }
}
