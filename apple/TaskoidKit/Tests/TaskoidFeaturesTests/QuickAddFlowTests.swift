import Foundation
import TaskoidStore
import TaskoidSync
import Testing
@testable import TaskoidFeatures

@MainActor
struct QuickAddFlowTests {
    @Test func pinnedWebFixtureShowsTheSameChips() async throws {
        let fixture = try CaptureFixture()
        defer { fixture.clean() }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [QuickPreviewProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let transport = try HTTPSyncTransport(scope: fixture.store.identity, workspaceSlug: "acme", sessionID: UUID(),
                                              host: "test", session: session)
        let model = fixture.model(engine: try SyncEngine(store: fixture.store, transport: transport))
        model.text = "Kupić uszczelkę jutro o 10 #Kamper p2"
        await model.waitForPreview()
        let reference = try #require(model.referenceInstant)
        #expect(reference == CaptureFixture.reference)
        guard case .ready(let preview) = model.phase else { Issue.record("Expected the TS preview over HTTP"); return }
        #expect(preview.due == .instant(try #require(ISO8601DateFormatter().date(from: "2026-11-30T09:00:00Z")), timezone: "Europe/Warsaw"))
        #expect(preview.chips(reference: reference).map(\.title) == ["Tomorrow 10:00", "Kamper", "P2"])
        #expect(preview.blockers.isEmpty)
        #expect(model.canSubmit)
    }

    @Test func futureBlockerAndDateChipsDecodeThroughHTTP() async throws {
        let fixture = try CaptureFixture(host: "quick-add-future.invalid")
        defer { fixture.clean() }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [QuickPreviewProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let transport = try HTTPSyncTransport(scope: fixture.store.identity, workspaceSlug: "acme", sessionID: UUID(),
                                              host: "test", session: session)
        let model = fixture.model(engine: try SyncEngine(store: fixture.store, transport: transport),
                                  now: { CaptureFixture.reference.addingTimeInterval(6 * 3_600) })
        model.text = "Call #Kamper"
        await model.waitForPreview()
        guard case .ready(let preview) = model.phase else { Issue.record("Expected the forward-compatible preview over HTTP"); return }
        let reference = try #require(model.referenceInstant)
        #expect(preview.chips(reference: reference, dayTimezone: model.referenceTimezone).map(\.title) ==
                ["Today", "Deadline: Tomorrow", "Start: Today 10:00"])
        #expect(preview.priority == nil)
        let blocker = try #require(preview.blockers.first)
        #expect(blocker.code == .unknown)
        #expect(blocker.message == "Review this part of the capture: #Kamper")
        #expect(!blocker.code.isRecurrence)
        #expect(!model.canSubmit)
    }

    @Test func debounceRetainsTheLatestRawDraft() async throws {
        let fixture = try CaptureFixture()
        defer { fixture.clean() }
        let model = fixture.model(debounce: .milliseconds(5))
        model.text = "Kupić"
        model.text = "Kupić uszczelkę"
        model.text = "Kupić uszczelkę jutro o 10 #Kamper p2"
        await model.waitForPreview()
        let request = try #require(await fixture.transport.previews.first)
        #expect(await fixture.transport.previews.count == 1)
        #expect(request.text == model.text)
        #expect(request.referenceInstant == CaptureFixture.reference)
        #expect(request.timezone == "Europe/Warsaw")
        #expect(request.locale == .pl)
        #expect(request.mode == .preview)
        #expect(request.acceptOneOff == nil)
    }

    @Test func unrecognizedRecurrenceRequiresExplicitOneOffConfirmation() async throws {
        let fixture = try CaptureFixture()
        defer { fixture.clean() }
        await fixture.transport.setPreview(.init(blockers: [.init(.recurrenceNotRecognized, "co drugi czwartek miesiąca")]))
        let model = fixture.model()
        let text = "Spotkanie co drugi czwartek miesiąca"
        model.text = text
        await model.waitForPreview()
        guard case .ready(let preview) = model.phase else { Issue.record("Expected recurrence preview"); return }
        #expect(preview.chips(reference: CaptureFixture.reference).map(\.title) == ["Repeat not recognized"])
        await model.submit(acceptOneOff: true)
        #expect(try await fixture.store.outbox.entries().isEmpty)
        await model.submit()
        #expect(model.confirmationShown)
        #expect(try await fixture.store.outbox.entries().isEmpty)
        await model.submit(acceptOneOff: true)
        let queued = try #require(try await fixture.store.outbox.entries().first)
        #expect(queued.rawText == text)
        #expect(try await model.replayPending() == false)
        let created = try #require(await fixture.transport.created[queued.clientMutationId])
        #expect(created.acceptsOneOff)
        #expect(created.text == text)
        #expect(await fixture.transport.previews.allSatisfy { $0.acceptOneOff == nil })
        #expect(model.saved == .synced)
    }

    @Test func anAmbiguousProjectCannotBeConfirmedAsAOneOff() async throws {
        let fixture = try CaptureFixture()
        defer { fixture.clean() }
        await fixture.transport.setPreview(.init(blockers: [.init(.ambiguousName, "#Kamper"), .init(.recurrenceNotRecognized, "co drugi czwartek")]))
        let model = fixture.model()
        model.text = "Sprawdzić #Kamper co drugi czwartek"
        await model.waitForPreview()
        #expect(!model.canSubmit)
        await model.submit()
        await model.submit(acceptOneOff: true)
        #expect(!model.confirmationShown)
        #expect(try await fixture.store.outbox.entries().isEmpty)
    }

    @Test(arguments: [false, true]) func offlineDictationRoundTripsVerbatimAndReplaysOnce(blocked: Bool) async throws {
        let fixture = try CaptureFixture()
        defer { fixture.clean() }
        let dictated = "  \(String(repeating: "Kupić uszczelkę do drzwi, sprawdzić wymiary (dwa razy), zadzwonić: ‘czy pasuje?’.\n", count: 6))Jutro o 10, #Kamper — p2!  "
        let offline = fixture.model()
        offline.setNetworkAvailable(false)
        offline.text = dictated
        #expect(offline.phase == .offline)
        await offline.submit()
        #expect(offline.text.isEmpty)
        #expect(offline.saved == .savedLocally)
        let queued = try #require(try await fixture.store.outbox.entries().first)
        #expect(queued.state == .queued)
        #expect(queued.kind == .quickCapture)
        #expect(queued.rawText.map { Array($0.utf8) } == Array(dictated.utf8))
        #expect(await fixture.transport.verifications == 0)
        #expect(await fixture.transport.previews.isEmpty)
        #expect(await fixture.transport.created.isEmpty)
        if blocked { await fixture.transport.setPreview(.init(blockers: [.init(.ambiguousName, "#Kamper")])) }

        let afterReconnect = fixture.model(now: { CaptureFixture.reference.addingTimeInterval(86_400) })
        #expect(try await afterReconnect.replayPending() == false)
        #expect(try await afterReconnect.replayPending() == false)
        let request = try #require(await fixture.transport.previews.first)
        #expect(await fixture.transport.previews.count == 1)
        #expect(Array(request.text.utf8) == Array(dictated.utf8))
        #expect(request.referenceInstant == CaptureFixture.reference)
        #expect(request.locale == .pl)
        #expect(request.timezone == "Europe/Warsaw")
        #expect(request.acceptOneOff == nil)
        if blocked {
            let item = try #require(try await fixture.engine.unsyncedChanges().items.first)
            #expect(item.state == .needsReview)
            #expect(Array(item.copyText.utf8) == Array(dictated.utf8))
            #expect(await fixture.transport.created.isEmpty)
        } else {
            #expect(await fixture.transport.sent == [queued.clientMutationId])
            #expect(await fixture.transport.created.keys.sorted() == [queued.clientMutationId])
            #expect(try await fixture.store.outbox.entries().isEmpty)
        }
    }

    @Test func unresolvedCreateAfterAValidReplayPreviewNeedsReview() async throws {
        let fixture = try CaptureFixture()
        defer { fixture.clean() }
        let model = fixture.model()
        model.text = "Kupić uszczelkę #Kamper"
        await model.waitForPreview()
        await model.submit()
        await fixture.transport.failCreate(.quickAddUnresolved)
        #expect(try await model.replayPending() == false)
        #expect(model.saved == .needsReview)
        #expect(try await fixture.store.outbox.entries().first?.state == .needsReview)
        #expect(await fixture.transport.created.isEmpty)
    }

    @Test func serverOutageAllowsRawSaveButNeverConfirmsRecurrence() async throws {
        let fixture = try CaptureFixture()
        defer { fixture.clean() }
        await fixture.transport.onPreview { throw SyncError.network }
        let model = fixture.model()
        model.text = "Spotkanie co drugi czwartek miesiąca"
        await model.waitForPreview()
        #expect(model.networkAvailable)
        #expect(model.phase == .offline)
        await model.submit()
        #expect(model.saved == .savedLocally)
        await fixture.transport.onPreview {}
        await fixture.transport.setPreview(.init(blockers: [.init(.recurrenceNotRecognized, "co drugi czwartek miesiąca")]))
        #expect(try await model.replayPending() == false)
        #expect(model.saved == .needsReview)
        #expect(await fixture.transport.sent.isEmpty)
    }

    @Test func supersededPreviewIsRetriedThenAllowsRawCapture() async throws {
        let fixture = try CaptureFixture()
        defer { fixture.clean() }
        await fixture.transport.onPreview {
            try await fixture.store.write { try $0.setMeta(.accessEpoch, UUID().uuidString) }
        }
        let model = fixture.model()
        model.text = "Kupić uszczelkę"
        await model.waitForPreview()
        #expect(await fixture.transport.previews.count == 2)
        #expect(model.phase == .failed("Workspace access changed during the request. Refresh to try again."))
        #expect(model.canSubmit)
        #expect(!model.isOffline)
        await model.submit()
        #expect(model.saved == .savedLocally)
        #expect(try await fixture.store.outbox.entries().first?.rawText == "Kupić uszczelkę")
        #expect(await fixture.transport.sent.isEmpty)
    }

    @Test func internalPreviewErrorAllowsRawSaveButOversizedInputDoesNot() async throws {
        let fixture = try CaptureFixture()
        defer { fixture.clean() }
        await fixture.transport.onPreview { throw SyncError.problem(.internalError) }
        let model = fixture.model()
        let limit = String(repeating: "🛠", count: 1_000)
        model.text = limit + "!"
        #expect(model.phase == .failed("Use up to 2,000 characters."))
        #expect(!model.canSubmit)
        await model.submit()
        #expect(try await fixture.store.outbox.entries().isEmpty)

        model.text = limit
        await model.waitForPreview()
        #expect(model.phase == .failed("Taskoid could not read this data from the server. Try again."))
        #expect(model.canSubmit)
        await model.submit()
        #expect(try await fixture.store.outbox.entries().first?.rawText == limit)
        #expect(model.pendingCaptureCount == 1)
    }

    @Test func unsyncedCountsSurviveTypingAndReloadFromTheOutbox() async throws {
        let fixture = try CaptureFixture()
        defer { fixture.clean() }
        let model = fixture.model()
        model.setNetworkAvailable(false)
        model.text = "First capture"
        await model.submit()
        model.text = "N"
        #expect(model.saved == nil)
        #expect(model.pendingCaptureCount == 1)
        #expect(model.reviewCaptureCount == 0)

        await fixture.transport.setPreview(.init(blockers: [.init(.unknown, "First capture")]))
        model.setNetworkAvailable(true)
        #expect(try await model.replayPending() == false)
        #expect(model.pendingCaptureCount == 0)
        #expect(model.reviewCaptureCount == 1)
        model.text = "Next capture"
        #expect(model.reviewCaptureCount == 1)
        #expect(await fixture.transport.sent.isEmpty)

        let relaunched = fixture.model()
        #expect(try await relaunched.replayPending() == false)
        #expect(relaunched.reviewCaptureCount == 1)
    }

    @Test func accessRevocationPreservesDraftAndBlocksLocalAndRemoteWrites() async throws {
        let fixture = try CaptureFixture()
        defer { fixture.clean() }
        let model = fixture.model()
        model.setNetworkAvailable(false)
        model.text = "Zachowaj pierwszy szkic."
        await model.submit()
        model.text = "Zachowaj drugi szkic."
        await fixture.transport.failVerification(.problem(.unauthorized))
        model.setNetworkAvailable(true)
        await model.waitForPreview()
        #expect(model.phase == .accessLost)
        #expect(try await fixture.store.meta()[.accessRevoked] == "true")
        model.setNetworkAvailable(false)
        await model.submit()
        #expect(model.text == "Zachowaj drugi szkic.")
        #expect(try await fixture.store.outbox.entries().count == 1)
        #expect(try await fixture.store.outbox.entries().first?.state == .blocked)
        #expect(await fixture.transport.created.isEmpty)

        let relaunched = fixture.model()
        relaunched.setNetworkAvailable(false)
        relaunched.text = "Zachowaj trzeci szkic."
        await relaunched.submit()
        #expect(relaunched.phase == .accessLost)
        #expect(relaunched.text == "Zachowaj trzeci szkic.")
        #expect(try await fixture.store.outbox.entries().count == 1)
    }
}

@MainActor
private struct CaptureFixture {
    static let reference = Date(timeIntervalSince1970: 1_795_973_400)
    let folder: URL
    let store: GRDBTaskoidStore
    let transport: CaptureTransport
    let engine: SyncEngine

    init(host: String = "quick-add.invalid") throws {
        folder = FileManager.default.temporaryDirectory.appending(component: "taskoid-capture-\(UUID())")
        let identity = StoreIdentity(origin: "https://\(host)", principalId: "person", workspaceId: "workspace")
        store = try GRDBTaskoidStore.open(at: folder.appending(component: "store.sqlite"), identity: identity,
                                          options: .init(observesSuspensionNotifications: false))
        transport = CaptureTransport(scope: identity)
        engine = try SyncEngine(store: store, transport: transport)
    }

    func model(engine: SyncEngine? = nil, debounce: Duration = .zero, now: @escaping () -> Date = { Self.reference }) -> QuickAddModel {
        QuickAddModel(engine: engine ?? self.engine, debounce: debounce, now: now, timezone: { "Europe/Warsaw" }, isPolish: { true })
    }

    func clean() {
        try? store.close()
        try? FileManager.default.removeItem(at: folder)
    }
}

private actor CaptureTransport: SyncTransport {
    let scope: StoreIdentity
    let receiptBinding = UUID().uuidString.lowercased()
    private(set) var verifications = 0
    private(set) var previews: [QuickRequest] = []
    private(set) var created: [String: QuickCapture] = [:]
    private(set) var sent: [String] = []
    private var verificationError: SyncError?
    private var createError: SyncError?
    private var preview = QuickPreview()
    private var previewHook: (@Sendable () async throws -> Void)?

    init(scope: StoreIdentity) { self.scope = scope }
    func setPreview(_ newValue: QuickPreview) { preview = newValue }
    func onPreview(_ action: @Sendable @escaping () async throws -> Void) { previewHook = action }
    func failVerification(_ error: SyncError) { verificationError = error }
    func failCreate(_ error: SyncError) { createError = error }

    func verifyScope() throws -> VerifiedScope {
        verifications += 1
        if let verificationError { throw verificationError }
        return .init(identity: scope, workspaceSlug: "acme", timezone: "Europe/Warsaw", inboxProjectId: "inbox")
    }

    func hasChanges(since: String) -> Bool { false }

    func snapshot() throws -> SyncSnapshot {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try decoder.decode(SyncSnapshot.self, from: Data("""
            {"seq":"7","snapshot":{
              "workspace":{"id":"workspace","name":"Acme","slug":"acme","timezone":"Europe/Warsaw","weekStart":1,"locale":"pl","createdAt":"2026-01-01T00:00:00Z"},
              "projects":[],"statuses":[],"sections":[],"labels":[],"tasks":[],"epics":[],"comments":[],"taskRelations":[]
            }}
            """.utf8))
    }

    func overview() -> SyncOverview {
        .init(projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [])
    }

    func portfolio(_ query: PortfolioQuery) throws -> SyncPortfolio { throw SyncError.invalidCommand }

    func previewQuick(_ request: QuickRequest) async throws -> QuickPreview {
        previews.append(request)
        try await previewHook?()
        return preview
    }

    func send(_ command: SyncCommand, idempotencyKey: String) throws -> SyncReceipt {
        sent.append(idempotencyKey)
        if let createError { throw createError }
        if created[idempotencyKey] != nil { return .init(idempotentReplayed: true) }
        guard case .quickCapture(let capture) = command else { throw SyncError.invalidCommand }
        created[idempotencyKey] = capture
        return .init(idempotentReplayed: false)
    }
}

private final class QuickPreviewProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            let url = try #require(request.url)
            let body: Data
            switch (request.httpMethod, url.path()) {
            case ("GET", "/api/v1/me"):
                body = Data("""
                    {"ok":true,"data":{"actor":{"displayName":"Owner","id":"actor","kind":"human"},"id":"person",
                    "email":"owner@example.invalid","emailVerified":true,"inboxProjectId":"inbox","name":"Owner","scopes":[],
                    "user":{"id":"person"},"workspace":{"id":"workspace","locale":"pl","name":"Acme",
                    "slug":"acme","timezone":"Europe/Warsaw","weekStart":1}}}
                    """.utf8)
            case ("POST", "/api/v1/tasks/quick"):
                let fixture = url.host() == "quick-add-future.invalid" ? "quick-add-future" : "quick-add-us025"
                body = try Data(contentsOf: #require(Bundle.module.url(forResource: fixture, withExtension: "json", subdirectory: "Fixtures")))
            default:
                throw URLError(.unsupportedURL)
            }
            let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"]))
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: body)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
