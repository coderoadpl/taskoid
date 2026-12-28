import Foundation
import TaskoidAPI
import TaskoidStore
import Testing
@testable import TaskoidSync

@Suite struct PendingRecoveryTests {
    static func exhaustedCapture(sent: Bool) throws -> WorkspacePending {
        let capture = QuickCapture(text: "Keep this draft", referenceInstant: SyncFixture.now, timezone: "UTC", locale: .en)
        var record = OutboxRecord(try SyncCommand.quickCapture(capture).entry(createdAt: SyncFixture.now, mutationID: UUID()))
        record.state = .blocked
        record.blockReason = "retry_exhausted"
        record.serverFailures = 8
        record.receiptBinding = sent ? "old-connection" : nil
        return WorkspacePending(record: record)
    }

    @Test func exhaustionBeforeSendingCanBeEditedButASentCaptureCannot() throws {
        let unsent = try Self.exhaustedCapture(sent: false)
        #expect(unsent.canEditCapture)
        #expect(!unsent.reason.contains("Check the current task"))
        let sent = try Self.exhaustedCapture(sent: true)
        #expect(!sent.canEditCapture)
        #expect(sent.reason.contains("Check the current task"))
    }

    @Test func copyingAnUpdateNamesTheChangedFieldsInsteadOfJSON() throws {
        let command = SyncCommand.updateTask(id: "task-a", ifMatch: "v1", body: .init(title: "Keep my title", priority: 2))
        let item = WorkspacePending(record: OutboxRecord(try command.entry(createdAt: SyncFixture.now, mutationID: UUID())))
        #expect(item.copyText.contains("Title: Keep my title"))
        #expect(item.copyText.contains("Priority: 2"))
        #expect(!item.copyText.contains("{"))
        #expect(!item.copyText.contains("ifMatch"))
    }
    @Test(arguments: [false, true])
    func retryResetsOnlyAnExhaustedEntryThatWasNeverSent(sent: Bool) async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let capture = QuickCapture(text: "Keep this draft", referenceInstant: SyncFixture.now, timezone: "UTC", locale: .en)
        let entry = try await fixture.engine.enqueue(.quickCapture(capture))
        let id = try #require(entry.id)
        let claim = try #require(try await fixture.store.outbox.claim(id: id, lease: .init(owner: "test", duration: 90), now: SyncFixture.now))
        if sent {
            #expect(try await fixture.store.outbox.markSending(id: id, claim: claim, now: SyncFixture.now, receiptBinding: "original"))
        }
        #expect(try await fixture.store.outbox.block(id: id, claim: claim, reason: "retry_exhausted"))
        let blocked = try #require(try await fixture.store.outbox.entries().first)
        #expect(WorkspacePending(record: blocked).canRetryUnsent == !sent)
        if sent {
            await #expect(throws: SyncError.invalidCommand) { try await fixture.engine.retryUnsent(blocked) }
            #expect(try await fixture.store.outbox.entries() == [blocked])
        } else {
            try await fixture.engine.retryUnsent(blocked)
            let retry = try #require(try await fixture.store.outbox.entries().first)
            #expect(retry.clientMutationId != blocked.clientMutationId)
            #expect(retry.state == .queued && retry.receiptBinding == nil && retry.serverFailures == 0)
            #expect(retry.payload == blocked.payload && retry.rawText == blocked.rawText)
            await #expect(throws: SyncError.superseded) { try await fixture.engine.retryUnsent(blocked) }
            try await fixture.engine.sync()
            #expect(await fixture.transport.sent.count == 1)
        }
    }

    @Test func repeatedPreparationFailuresNeverSendAndRemainRecoverable() async throws {
        let fixture = try SyncFixture()
        defer { fixture.clean() }
        try await fixture.engine.sync()
        let capture = QuickCapture(text: "Keep this draft", referenceInstant: SyncFixture.now, timezone: "UTC", locale: .en)
        try await fixture.engine.enqueue(.quickCapture(capture))
        await fixture.transport.setPreviewError(.problem(.unavailable))
        for _ in 0..<OutboxReplayer.serverFailureLimit {
            try await fixture.engine.sync()
            fixture.clock.advance(1_800)
        }
        let row = try #require(try await fixture.store.outbox.entries().first)
        #expect(row.state == .blocked && row.blockReason == "retry_exhausted")
        // Claiming for preparation sets firstAttemptAt; only markSending sets
        // the receipt binding. A preparation timestamp is not proof of sending.
        #expect(row.receiptBinding == nil && row.firstAttemptAt != nil)
        #expect(await fixture.transport.sent.isEmpty)
        #expect(WorkspacePending(record: row).canEditCapture)
        await fixture.transport.setPreviewError(nil)
        try await fixture.engine.retryUnsent(row)
        try await fixture.engine.sync()
        #expect(await fixture.transport.sent.count == 1)
    }

    @Test func copyUsesTheShippedPolishFieldNames() throws {
        let catalogURL = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appending(path: "Apps/Localization/Localizable.xcstrings")
        let catalog = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: catalogURL)) as? [String: Any])
        let strings = try #require(catalog["strings"] as? [String: [String: Any]])
        let translations = strings.compactMapValues { entry -> String? in
            let locales = entry["localizations"] as? [String: [String: Any]]
            let unit = locales?["pl"]?["stringUnit"] as? [String: String]
            return unit?["value"]
        }
        let root = FileManager.default.temporaryDirectory.appending(path: "copy-localization-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let language = root.appending(path: "pl.lproj")
        try FileManager.default.createDirectory(at: language, withIntermediateDirectories: true)
        try PropertyListSerialization.data(fromPropertyList: translations, format: .xml, options: 0)
            .write(to: language.appending(path: "Localizable.strings"))
        let bundle = try #require(Bundle(url: language))
        let command = SyncCommand.updateTask(id: "task-a", ifMatch: "v1", body: .init(title: "Mój tytuł", priority: 2))
        let item = WorkspacePending(record: OutboxRecord(try command.entry(createdAt: SyncFixture.now, mutationID: UUID())))
        #expect(item.copyText(bundle: bundle).contains("Tytuł: Mój tytuł"))
        #expect(item.copyText(bundle: bundle).contains("Priorytet: 2"))
        let project = SyncCommand.updateProject(id: "project", ifMatch: "v1", body: .init(key: "INB"))
        let projectItem = WorkspacePending(record: OutboxRecord(try project.entry(createdAt: SyncFixture.now, mutationID: UUID())))
        #expect(projectItem.copyText(bundle: bundle).contains("Klucz projektu: INB"))
    }

    @Test func copyingProjectAndEpicUpdatesIncludesChangedFields() throws {
        let commands: [SyncCommand] = [
            .updateProject(id: "project", ifMatch: "v1", body: .init(name: "New name", description: "Draft description")),
            .updateEpic(id: "epic", ifMatch: "v1", body: .init(name: "New name", description: "Draft description")),
        ]
        for command in commands {
            let item = WorkspacePending(record: OutboxRecord(try command.entry(createdAt: SyncFixture.now, mutationID: UUID())))
            #expect(item.copyText.contains("Name: New name"))
            #expect(item.copyText.contains("Description: Draft description"))
            #expect(!item.copyText.contains("{"))
        }
    }

}
