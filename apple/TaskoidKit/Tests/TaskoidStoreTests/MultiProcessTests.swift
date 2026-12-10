#if os(macOS)
import Foundation
import Testing
import TaskoidStore

@Suite(.storeExclusive)
struct MultiProcess {
    private static let rounds = 2000
    private static let midpoint = rounds / 2
    private static let writerCount = 200

    private func readerArguments(_ path: URL) -> [String] {
        [
            "read", "--path", path.path(percentEncoded: false),
            "--until-seq", "\(Self.rounds)",
            "--checkpoint-seqs", "0,\(Self.midpoint)",
            "--expect-rows", "\(WidgetKind.today.rowLimit)",
            "--deadline-seconds", "120",
        ]
    }

    private func writerArguments(_ path: URL, count: Int, prefix: String) -> [String] {
        ["write", "--path", path.path(percentEncoded: false), "--count", "\(count)", "--prefix", prefix]
            + ProbeProcess.identityArguments()
    }

    private func expectCleanReader(_ outcome: ProbeOutcome) throws {
        let result = try #require(outcome.result, "\(outcome.standardError)")
        #expect(outcome.status == 0, "\(result.errorSamples) \(outcome.standardError)")
        #expect(result.busy == 0)
        #expect(result.locked == 0)
        #expect(result.otherErrors == 0)
        #expect(result.inconsistentReads == 0)
        #expect(result.reachedTarget)
        #expect(result.distinctSeqs > 2)
    }

    private func expectCleanWriter(_ outcome: ProbeOutcome, count: Int) throws {
        let result = try #require(outcome.result, "\(outcome.standardError)")
        #expect(outcome.status == 0, "\(result.errorSamples) \(outcome.standardError)")
        #expect(result.busy == 0)
        #expect(result.locked == 0)
        #expect(result.written == count)
    }

    @Test func childReaderSeesOnlyWholeTransactionsWhileTheParentWrites() async throws {
        let directory = try TemporaryDirectory()
        let store = try StoreFixture.open(directory.databaseURL)
        defer { try? store.close() }
        try await StoreFixture.publish(seq: 0, to: store)

        let reader = try await ProbeProcess.launch(readerArguments(directory.databaseURL))
        try reader.go()
        try await reader.awaitSequence(0)
        for seq in 1...Self.midpoint {
            try await StoreFixture.publish(seq: seq, to: store)
        }
        try await reader.awaitSequence(Self.midpoint)
        for seq in (Self.midpoint + 1)...Self.rounds {
            try await StoreFixture.publish(seq: seq, to: store)
        }
        try expectCleanReader(try await reader.finish())

        try await store.checkpointTruncatingWAL()
        let wal = StoreFiles.urls(of: directory.databaseURL)[1]
        #expect(try StoreFixture.fileSize(wal) == 0)
        #expect(try await store.outbox.entries().count == Self.rounds + 1)
    }

    @Test func concurrentWritersInTwoProcessesLandEveryRow() async throws {
        let directory = try TemporaryDirectory()
        let store = try StoreFixture.open(directory.databaseURL)
        defer { try? store.close() }

        let writer = try await ProbeProcess.launch(writerArguments(directory.databaseURL, count: Self.writerCount, prefix: "child"))
        try writer.go()
        for index in 0..<Self.writerCount {
            _ = try await store.outbox.enqueue(StoreFixture.entry("parent \(index)"))
        }
        try expectCleanWriter(try await writer.finish(), count: Self.writerCount)

        let entries = try await store.outbox.entries()
        #expect(entries.count == 2 * Self.writerCount)
        #expect(Set(entries.map(\.clientMutationId)).count == entries.count)
        #expect(entries.filter { $0.rawText?.hasPrefix("child ") == true }.count == Self.writerCount)
        #expect(entries.filter { $0.rawText?.hasPrefix("parent ") == true }.count == Self.writerCount)
    }

    @Test func suspensionReleasesTheParentWithoutBlockingTheChild() async throws {
        let directory = try TemporaryDirectory()
        let store = try StoreFixture.open(directory.databaseURL)
        defer { try? store.close() }
        try await StoreFixture.publish(seq: 0, to: store)

        let reader = try await ProbeProcess.launch(readerArguments(directory.databaseURL))
        try reader.go()
        try await reader.awaitSequence(0)
        for seq in 1...Self.midpoint {
            try await StoreFixture.publish(seq: seq, to: store)
        }
        try await reader.awaitSequence(Self.midpoint)

        StoreSuspension.suspend()
        var suspendedFailure: StoreFailure?
        do {
            try await StoreFixture.publish(seq: Self.midpoint + 1, to: store)
        } catch {
            suspendedFailure = StoreFailure(error)
        }
        #expect(suspendedFailure == .suspended)

        let writer = try await ProbeProcess.launch(writerArguments(directory.databaseURL, count: Self.writerCount, prefix: "suspended"))
        try writer.go()
        try expectCleanWriter(try await writer.finish(), count: Self.writerCount)

        StoreSuspension.resume()
        for seq in (Self.midpoint + 1)...Self.rounds {
            try await StoreFixture.publish(seq: seq, to: store)
        }
        try expectCleanReader(try await reader.finish())
        let entries = try await store.outbox.entries()
        #expect(entries.count == Self.rounds + 1 + Self.writerCount)
    }
}

#endif
