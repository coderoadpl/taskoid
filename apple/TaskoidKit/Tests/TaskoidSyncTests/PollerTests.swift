import Testing
@testable import TaskoidSync

@Suite struct PollerTests {
    @Test func backsOffAndReturnsToForegroundCadenceAfterSuccess() async throws {
        let history = PollHistory()
        let poller = Poller(probe: { try await history.probe() }, sleep: { try await history.sleep($0) })
        await #expect(throws: CancellationError.self) { try await poller.run { .foreground } }
        #expect(await history.probes == 4)
        #expect(await history.delays == [.seconds(30), .seconds(60), .seconds(120), .seconds(15)])
    }

    @Test func readsTheCadenceAgainBeforeEverySleep() async throws {
        let history = PollHistory(failures: 0)
        let cadences = CadenceScript([.foreground, .withoutKeyWindow, .withoutKeyWindow, .foreground])
        let poller = Poller(probe: { try await history.probe() }, sleep: { try await history.sleep($0) })
        await #expect(throws: CancellationError.self) { try await poller.run { await cadences.next() } }
        #expect(await history.delays == [.seconds(15), .seconds(60), .seconds(60), .seconds(15)])
    }

    @Test func cancellationDoesNotStartAnotherProbe() async throws {
        let history = PollHistory(failures: 0)
        let sleeping = SuspensionPoint()
        let poller = Poller(probe: { try await history.probe() }, sleep: {
            #expect($0 == .seconds(60))
            await sleeping.pause()
        })
        let run = Task { try await poller.run { .withoutKeyWindow } }
        await sleeping.waitUntilPaused()
        run.cancel()
        await sleeping.resume()
        await #expect(throws: CancellationError.self) { try await run.value }
        #expect(await history.probes == 1)
    }
}

private actor PollHistory {
    private(set) var probes = 0
    private(set) var delays: [Duration] = []
    let failures: Int

    init(failures: Int = 3) { self.failures = failures }

    func probe() throws {
        probes += 1
        if probes <= failures { throw SyncError.network }
    }

    func sleep(_ delay: Duration) throws {
        delays.append(delay)
        if delays.count == 4 { throw CancellationError() }
    }
}

private actor CadenceScript {
    private var remaining: [Poller.Cadence]

    init(_ cadences: [Poller.Cadence]) { remaining = cadences }

    func next() -> Poller.Cadence { remaining.isEmpty ? .foreground : remaining.removeFirst() }
}
