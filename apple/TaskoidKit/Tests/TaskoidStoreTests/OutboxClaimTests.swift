#if os(macOS)
import Foundation
import Testing
import TaskoidStore

actor OutboxClaimer {
    let owner: String
    private let store: GRDBTaskoidStore

    init(owner: String, databaseURL: URL) throws {
        self.owner = owner
        store = try StoreFixture.open(databaseURL)
    }

    func claim(id: Int64, leaseMilliseconds: Int64, now: Date) async throws -> Bool {
        try await store.outbox.claim(id: id, lease: OutboxLease(owner: owner, duration: Double(leaseMilliseconds) / 1000), now: now) != nil
    }

    func close() throws {
        try store.close()
    }
}

@Suite(.storeExclusive)
struct OutboxClaim {
    private static let leaseMilliseconds: Int64 = 30_000
    private static let start: Int64 = 1_800_000_000_000

    private struct Round {
        var winners: [String]
    }

    private func race(
        id: Int64,
        at milliseconds: Int64,
        databaseURL: URL,
        claimers: [OutboxClaimer]
    ) async throws -> Round {
        let child = try await ProbeProcess.launch(
            [
                "claim", "--path", databaseURL.path(percentEncoded: false),
                "--id", "\(id)", "--owner", "child",
                "--lease-ms", "\(Self.leaseMilliseconds)", "--now-ms", "\(milliseconds)",
            ] + ProbeProcess.identityArguments()
        )
        let now = Date(storeMilliseconds: milliseconds)
        try child.go()
        let local = try await withThrowingTaskGroup(of: (String, Bool).self) { group in
            for claimer in claimers {
                group.addTask { (claimer.owner, try await claimer.claim(id: id, leaseMilliseconds: Self.leaseMilliseconds, now: now)) }
            }
            return try await group.reduce(into: [(String, Bool)]()) { $0.append($1) }
        }
        let outcome = try await child.finish()
        let result = try #require(outcome.result, "\(outcome.standardError)")
        #expect(outcome.status == 0, "\(result.errorSamples) \(outcome.standardError)")
        #expect(result.claimed != nil)
        let childClaimed = result.claimed == true
        let winners = local.filter(\.1).map(\.0) + (childClaimed ? ["child"] : [])
        return Round(winners: winners)
    }

    @Test func exactlyOneClaimantWinsPerLeasePeriod() async throws {
        let directory = try TemporaryDirectory()
        let store = try StoreFixture.open(directory.databaseURL)
        defer { try? store.close() }
        let id = try #require(try await store.outbox.enqueue(StoreFixture.entry("claim me")).id)
        let claimers = try ["actor-a", "actor-b"].map { try OutboxClaimer(owner: $0, databaseURL: directory.databaseURL) }

        let first = try await race(id: id, at: Self.start, databaseURL: directory.databaseURL, claimers: claimers)
        #expect(first.winners.count == 1)
        let firstEntry = try #require(try await store.outbox.entry(id: id))
        #expect(firstEntry.state == .attempted)
        #expect(firstEntry.leaseOwner == first.winners.first)
        #expect(firstEntry.leaseUntil == Self.start + Self.leaseMilliseconds)
        #expect(firstEntry.firstAttemptAt == Self.start)

        let withinLease = try await race(id: id, at: Self.start + 10_000, databaseURL: directory.databaseURL, claimers: claimers)
        #expect(withinLease.winners.isEmpty)

        let afterExpiry = Self.start + Self.leaseMilliseconds + 1
        let reclaimed = try await race(id: id, at: afterExpiry, databaseURL: directory.databaseURL, claimers: claimers)
        #expect(reclaimed.winners.count == 1)
        let entry = try #require(try await store.outbox.entry(id: id))
        #expect(entry.attempts == 2)
        #expect(entry.leaseOwner == reclaimed.winners.first)
        #expect(entry.leaseUntil == afterExpiry + Self.leaseMilliseconds)
        #expect(entry.firstAttemptAt == Self.start)

        for claimer in claimers {
            try await claimer.close()
        }
    }

    @Test func onlyTheLeaseHolderSettlesAnEntry() async throws {
        let directory = try TemporaryDirectory()
        let store = try StoreFixture.open(directory.databaseURL)
        defer { try? store.close() }
        let id = try #require(try await store.outbox.enqueue(StoreFixture.entry("settle me")).id)
        let now = Date(storeMilliseconds: Self.start)
        let lease = OutboxLease(owner: "holder", duration: 30)

        let first = try #require(try await store.outbox.claim(id: id, lease: lease, now: now))
        let intruder = OutboxLeaseClaim(owner: "intruder", attempt: first.attempt)
        #expect(try await store.outbox.claimable(now: now).isEmpty)
        #expect(try await !store.outbox.acknowledge(id: id, claim: intruder, result: Data("{}".utf8)))
        #expect(try await store.outbox.release(id: id, claim: first, lastErrorCode: "network"))
        let released = try #require(try await store.outbox.entry(id: id))
        #expect(released.state == .queued)
        #expect(released.lastErrorCode == "network")
        #expect(released.leaseOwner == nil)

        let second = try #require(try await store.outbox.claim(id: id, lease: lease, now: now))
        #expect(try await store.outbox.acknowledge(id: id, claim: second, result: Data("{}".utf8)))
        let acknowledged = try #require(try await store.outbox.entry(id: id))
        #expect(acknowledged.state == .acknowledged)
        #expect(acknowledged.attempts == 2)
        #expect(try await store.outbox.claim(id: id, lease: lease, now: now.addingTimeInterval(3600)) == nil)
    }

    @Test func aReclaimedLeaseRejectsEverySettlementFromTheSameOwnersPreviousAttempt() async throws {
        let directory = try TemporaryDirectory()
        let store = try StoreFixture.open(directory.databaseURL)
        defer { try? store.close() }
        let id = try #require(try await store.outbox.enqueue(StoreFixture.entry("reclaim me")).id)
        let now = Date(storeMilliseconds: Self.start)
        let lease = OutboxLease(owner: "holder", duration: 30)
        let first = try #require(try await store.outbox.claim(id: id, lease: lease, now: now))
        let second = try #require(try await store.outbox.claim(id: id, lease: lease, now: now.addingTimeInterval(31)))
        #expect(first.owner == second.owner)
        #expect(second.attempt == first.attempt + 1)
        let reclaimed = try #require(try await store.outbox.entry(id: id))

        #expect(try await !store.outbox.release(id: id, claim: first, lastErrorCode: "network"))
        #expect(try await !store.outbox.block(id: id, claim: first, reason: "stale"))
        #expect(try await !store.outbox.acknowledge(id: id, claim: first, result: Data("{}".utf8)))
        #expect(try await store.outbox.entry(id: id) == reclaimed)
        #expect(try await store.outbox.block(id: id, claim: second, reason: "current"))
    }
}
#endif
