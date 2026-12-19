import Foundation
import SQLite3
import TaskoidAPI
import TaskoidStore
import Testing
@testable import TaskoidSync

@Suite struct IncrementalSyncTests {
    enum Fallback: String, CaseIterable, Sendable {
        case expiredCursor, rejectedCursor, olderServer, unsupportedEntity, deletedTask, rewoundSequence, unknownProject, missingTask
    }

    @Test func firstSyncWithoutCursorDownloadsSnapshotAndStoresItsCursor() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
        #expect(try await fixture.engine.sync().cursor == "7")
        #expect(try await fixture.store.meta()[.cursorSeq] == "7")
        #expect(await fixture.transport.operations == ["me", "snapshot", "overview"])
    }

    @Test func emptyFeedKeepsOrAdvancesTheCursorWithoutSnapshot() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        #expect(try await fixture.engine.poll() == nil)
        await fixture.transport.setFeed([try SyncFixture.page([], nextSeq: "7")])
        #expect(try await fixture.engine.sync().cursor == "7")
        await fixture.transport.setChanged(true)
        await fixture.transport.setFeed([try SyncFixture.page([], nextSeq: "9")])
        #expect(try await fixture.engine.poll()?.cursor == "9")
        #expect(try await fixture.store.widgetSnapshot(.today).cursorSeq == "9")
        #expect(try await fixture.store.tasks().map(\.title) == ["Seed task"])
        #expect(await fixture.transport.operations == [
            "me", "snapshot", "overview", "me", "changes:7", "me", "feed:7", "overview", "me", "changes:7", "feed:7", "overview",
        ])
    }

    @Test func remoteTaskEditIsAppliedFromTheFeedWithoutSnapshot() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        await fixture.transport.setRemote(try SyncFixture.remoteTask(title: "Renamed remotely", epicId: "epic-1", labelIds: ["label-2"]))
        await fixture.transport.setRemote(try SyncFixture.remoteEpic(id: "epic-1", name: "Launch"))
        await fixture.transport.setChanged(true)
        await fixture.transport.setFeed([try SyncFixture.page([SyncFixture.change("8")], nextSeq: "8")])

        #expect(try await fixture.engine.poll()?.cursor == "8")
        #expect(try await fixture.store.tasks().map(\.title) == ["Renamed remotely"])
        #expect(try await fixture.store.widgetSnapshot(.today).rows.map(\.title) == ["Renamed remotely"])
        #expect(try await fixture.store.widgetSnapshot(.today).cursorSeq == "8")
        #expect(try await fixture.store.widgetSnapshot(.epics).rows.map(\.title) == ["Launch"])
        #expect(try column(fixture, "SELECT labelId FROM task_label WHERE taskId = 'task-1'") == ["label-2"])
        #expect(await fixture.transport.operations.suffix(6) == ["me", "changes:7", "feed:7", "task:task-1", "epic:epic-1", "overview"])
        #expect(await snapshots(fixture) == 1)
    }

    @Test func syncAfterAWriteAppliesItsChangeWithoutSnapshot() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let queued = try await fixture.engine.enqueue(SyncFixture.create(title: "Written offline"))
        await fixture.transport.setRemote(try SyncFixture.remoteTask(id: "task-2", title: "Written offline"))
        await fixture.transport.setFeed([
            try SyncFixture.page([SyncFixture.change("8", entityId: "task-2", action: "task.create")], nextSeq: "8"),
        ])

        let report = try await fixture.engine.sync()
        #expect(report.cursor == "8")
        #expect(report.receipts[queued.clientMutationId]?.idempotentReplayed == false)
        #expect(try await fixture.store.outbox.entries().isEmpty)
        #expect(Set(try await fixture.store.tasks().map(\.title)) == ["Seed task", "Written offline"])
        #expect(await fixture.transport.operations.suffix(6) == ["me", "changes:7", "send", "feed:7", "task:task-2", "overview"])
        #expect(await snapshots(fixture) == 1)
    }

    @Test func pagedFeedDrainsEveryPageAndAdvancesTheCursor() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        await fixture.transport.setRemote(try SyncFixture.remoteTask(title: "Paged edit"))
        await fixture.transport.setRemoteComments([try SyncFixture.remoteComment(id: "comment-1", body: "First note")], for: "task-1")
        await fixture.transport.setChanged(true)
        await fixture.transport.setFeed([
            try SyncFixture.page([SyncFixture.change("8")], nextSeq: "8", hasMore: true),
            try SyncFixture.page([
                SyncFixture.change("9", entityType: "comment", entityId: "comment-1", action: "comment.create", taskIds: ["task-1"]),
                SyncFixture.change("12", entityType: "work_log", entityId: "log-1", action: "work_log.event"),
            ], nextSeq: "12"),
        ])

        #expect(try await fixture.engine.poll()?.cursor == "12")
        #expect(try await fixture.store.meta()[.cursorSeq] == "12")
        #expect(try await fixture.store.tasks().map(\.title) == ["Paged edit"])
        #expect(try column(fixture, "SELECT id FROM comment WHERE taskId = 'task-1'") == ["comment-1"])
        #expect(await fixture.transport.operations.suffix(6) == ["changes:7", "feed:7", "feed:8", "task:task-1", "comments:task-1", "overview"])
        #expect(await snapshots(fixture) == 1)
    }

    @Test(arguments: Fallback.allCases)
    func unusableFeedFallsBackToSnapshotWithoutLosingTheOutbox(_ fallback: Fallback) async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let queued = try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setSnapshot(try SyncFixture.snapshot(seq: "11"))
        await fixture.transport.setRemote(try SyncFixture.remoteTask(title: "Renamed remotely"))
        let edit = SyncFixture.change("8")
        switch fallback {
        case .expiredCursor: await fixture.transport.setFeedError(.problem(.cursorExpired))
        case .rejectedCursor: await fixture.transport.setFeedError(.problem(.validation))
        case .olderServer: await fixture.transport.setFeedError(.problem(.notFound))
        case .unsupportedEntity:
            await fixture.transport.setFeed([
                try SyncFixture.page([edit, SyncFixture.change("9", entityType: "project", entityId: "inbox", action: "project.update")],
                                     nextSeq: "9"),
            ])
        case .deletedTask:
            await fixture.transport.setFeed([try SyncFixture.page([SyncFixture.change("8", action: "task.delete")], nextSeq: "8")])
        case .rewoundSequence:
            await fixture.transport.setFeed([try SyncFixture.page([SyncFixture.change("6")], nextSeq: "6")])
        case .unknownProject:
            await fixture.transport.setRemote(try SyncFixture.remoteTask(id: "task-2", title: "Elsewhere", projectId: "elsewhere"))
            await fixture.transport.setFeed([
                try SyncFixture.page([edit, SyncFixture.change("9", entityId: "task-2", action: "task.create")], nextSeq: "9"),
            ])
        case .missingTask:
            await fixture.transport.setFeed([try SyncFixture.page([SyncFixture.change("8", entityId: "task-9")], nextSeq: "8")])
        }
        let store = fixture.store
        await fixture.transport.onSnapshot { () async throws in
            let titles = try await store.tasks().map(\.title)
            let cursor = try await store.meta()[.cursorSeq]
            #expect(titles == ["Seed task"])
            #expect(cursor == "7")
        }

        let report = try await fixture.engine.sync()
        #expect(report.cursor == "11")
        #expect(report.receipts[queued.clientMutationId] != nil)
        #expect(await fixture.transport.sent.map(\.key) == [queued.clientMutationId])
        #expect(try await fixture.store.outbox.entries().isEmpty)
        #expect(try await fixture.store.meta()[.cursorSeq] == "11")
        #expect(await fixture.transport.operations.contains("feed:7"))
        #expect(await fixture.transport.operations.suffix(2) == ["snapshot", "overview"])
    }

    @Test func networkFailureOnTheFeedKeepsTheAcknowledgedWriteUntilASnapshotLands() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let queued = try await fixture.engine.enqueue(SyncFixture.create())
        await fixture.transport.setFeedError(.network)
        await #expect(throws: SyncError.network) { try await fixture.engine.sync() }
        #expect(try await fixture.store.outbox.entries().map(\.state) == [.acknowledged])
        #expect(try await fixture.store.meta()[.cursorSeq] == "7")

        await fixture.transport.setFeedError(nil)
        await fixture.transport.setFeed([try SyncFixture.page([], nextSeq: "7")])
        await fixture.transport.setSnapshot(try SyncFixture.snapshot(seq: "11"))
        #expect(try await fixture.engine.sync().cursor == "11")
        #expect(await fixture.transport.sent.map(\.key) == [queued.clientMutationId])
        #expect(try await fixture.store.outbox.entries().isEmpty)
        #expect(await fixture.transport.operations.suffix(3) == ["me", "snapshot", "overview"])
    }

    @Test func signOutPurgeClearsTheCursorSoTheNextSyncUsesASnapshot() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        try await fixture.store.write { try $0.purgeCachedContent() }
        #expect(try await fixture.store.meta()[.cursorSeq] == nil)
        await fixture.transport.setFeed([try SyncFixture.page([], nextSeq: "7")])
        await fixture.transport.setSnapshot(try SyncFixture.snapshot(seq: "11"))

        #expect(try await fixture.engine.sync().cursor == "11")
        #expect(try await fixture.store.tasks().map(\.title) == ["Seed task"])
        #expect(await !fixture.transport.operations.contains { $0.hasPrefix("feed:") })
    }

    @Test func anotherWorkspaceStoreStartsWithoutACursorAndUsesASnapshot() async throws {
        let first = try SyncFixture()
        defer { first.clean() }
        try await first.engine.sync()
        let identity = StoreIdentity(origin: SyncFixture.identity.origin, principalId: SyncFixture.identity.principalId,
                                     workspaceId: "workspace-2")
        let second = try SyncFixture(identity: identity)
        defer { second.clean() }
        #expect(try await second.store.meta()[.cursorSeq] == nil)
        await second.transport.setFeed([try SyncFixture.page([], nextSeq: "7")])

        #expect(try await second.engine.sync().cursor == "7")
        #expect(await second.transport.operations == ["me", "snapshot", "overview"])
    }

    @Test func optimisticLocalTaskForcesTheNextSyncToUseASnapshot() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let local = TaskRecord(id: "local-1", projectId: "inbox", rank: "V0W", statusCategory: "unstarted", title: "Local draft", json: Data())
        try await fixture.engine.enqueue(SyncFixture.create(title: "Local draft"), optimisticTask: local)
        #expect(try await fixture.store.meta()[.snapshotRequired] == "true")
        await fixture.transport.setFeed([try SyncFixture.page([], nextSeq: "7")])
        await fixture.transport.setSnapshot(try SyncFixture.snapshot(seq: "8"))

        #expect(try await fixture.engine.sync().cursor == "8")
        #expect(try await fixture.store.tasks().map(\.title) == ["Seed task"])
        #expect(try await fixture.store.meta()[.snapshotRequired] == nil)
        #expect(await !fixture.transport.operations.contains("feed:7"))
    }

    @Test func httpFeedDecodesServerPagesAndMapsAnExpiredCursor() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ChangeFeedProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let transport = try HTTPSyncTransport(scope: SyncFixture.identity, workspaceSlug: "acme", sessionID: UUID(),
                                              host: "test", session: session)

        let page = try await transport.changes(since: "7", limit: ChangeFeed.pageSize)
        #expect(page.nextSeq == "8")
        #expect(page.hasMore == false)
        #expect(page.items.map(\.entityType) == ["task"])
        #expect(page.items.first?.actorKind == .agent)
        await #expect(throws: SyncError.problem(.cursorExpired)) { try await transport.changes(since: "3", limit: ChangeFeed.pageSize) }
        do {
            _ = try await transport.changes(since: "404", limit: ChangeFeed.pageSize)
            Issue.record("Expected an older server to reject the feed")
        } catch let error as SyncError {
            #expect(ChangeFeed.isUnavailable(error))
        }
    }

    private func snapshots(_ fixture: SyncFixture) async -> Int {
        await fixture.transport.operations.filter { $0 == "snapshot" }.count
    }

    private func column(_ fixture: SyncFixture, _ sql: String) throws -> [String] {
        var connection: OpaquePointer?
        defer { _ = sqlite3_close(connection) }
        try #require(sqlite3_open_v2(fixture.store.databaseURL.path, &connection, SQLITE_OPEN_READONLY, nil) == SQLITE_OK)
        var statement: OpaquePointer?
        defer { sqlite3_finalize(statement) }
        try #require(sqlite3_prepare_v2(connection, sql, -1, &statement, nil) == SQLITE_OK)
        var values: [String] = []
        while sqlite3_step(statement) == SQLITE_ROW {
            values.append(String(cString: sqlite3_column_text(statement, 0)))
        }
        return values
    }
}

private final class ChangeFeedProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            let url = try #require(request.url)
            try #require(url.path() == "/api/v1/changes" && request.httpMethod == "GET")
            let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            try #require(query.contains(URLQueryItem(name: "limit", value: "200")))
            let since = query.first { $0.name == "since" }?.value
            let (status, type, body): (Int, String, String) = switch since {
            case "7": (200, "application/json", """
                {"ok":true,"data":{"items":[\(SyncFixture.change("8"))],"nextSeq":"8","hasMore":false}}
                """)
            case "3": (410, "application/problem+json", """
                {"ok":false,"code":"cursor_expired","type":"https://example.invalid/errors#cursor_expired","title":"cursor_expired",
                "status":410,"detail":"The cursor is older than the retained change window","instance":"/api/v1/changes",
                "requestId":"test","retryable":false,"details":{"nextSeq":"5"}}
                """)
            default: (404, "text/plain", "404 Not Found")
            }
            let response = try #require(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": type]))
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
