import Foundation

package struct Poller: Sendable {
    package enum Cadence: Sendable {
        case foreground
        case withoutKeyWindow

        var interval: Duration { self == .foreground ? .seconds(15) : .seconds(60) }
    }

    private let probe: @Sendable () async throws -> Void
    private let sleep: @Sendable (Duration) async throws -> Void

    package init(engine: SyncEngine, portfolio: @escaping @Sendable () async -> PortfolioQuery? = { nil }) {
        self.init(probe: { _ = try await engine.poll(portfolio: await portfolio()) })
    }

    package init(probe: @escaping @Sendable () async throws -> Void,
         sleep: @escaping @Sendable (Duration) async throws -> Void = { try await ContinuousClock().sleep(for: $0) }) {
        self.probe = probe
        self.sleep = sleep
    }

    package func run(cadence: @Sendable () async -> Cadence) async throws {
        var failures = 0
        while true {
            try Task.checkCancellation()
            do {
                try await probe()
                failures = 0
            } catch is CancellationError {
                throw CancellationError()
            } catch SyncError.accessLost {
                throw SyncError.accessLost
            } catch {
                try Task.checkCancellation()
                failures = min(failures + 1, 3)
            }
            let interval = await cadence().interval
            try await sleep(min(interval * (1 << failures), .seconds(120)))
        }
    }
}
