import Foundation
import os

@MainActor
public protocol BackgroundRefreshTask: AnyObject {
    func onExpiration(_ handler: @escaping @MainActor @Sendable () -> Void)
    func complete(success: Bool)
}

@MainActor
public protocol BackgroundRefreshScheduling {
    func register(identifier: String, launch: @escaping @MainActor (any BackgroundRefreshTask) -> Void) -> Bool
    func submit(identifier: String, earliestBeginDate: Date) throws
}

@MainActor
public protocol BackgroundRefreshSyncing {
    func refreshIfConnected() async throws -> Bool
}

public protocol BackgroundRefreshClock: Sendable {
    var now: Date { get }
    func sleep(for duration: Duration) async throws
}

public struct SystemBackgroundRefreshClock: BackgroundRefreshClock {
    public init() {}
    public var now: Date { .now }
    public func sleep(for duration: Duration) async throws { try await Task.sleep(for: duration) }
}

@MainActor
public final class BackgroundRefreshCoordinator {
    public static let identifier = "pl.coderoad.taskoid.refresh"
    private static let logger = Logger(subsystem: "pl.coderoad.taskoid", category: "background-refresh")
    private let scheduler: any BackgroundRefreshScheduling
    private let sync: any BackgroundRefreshSyncing
    private let clock: any BackgroundRefreshClock
    private var registered = false

    public init(scheduler: any BackgroundRefreshScheduling, sync: any BackgroundRefreshSyncing,
                clock: any BackgroundRefreshClock = SystemBackgroundRefreshClock()) {
        self.scheduler = scheduler
        self.sync = sync
        self.clock = clock
    }

    public func register() {
        guard !registered else { return }
        registered = scheduler.register(identifier: Self.identifier) { [weak self] task in
            guard let self else { task.complete(success: false); return }
            start(task)
        }
        if !registered { Self.logger.error("Could not register background refresh") }
    }

    public func didEnterBackground() { scheduleNext() }

    private func scheduleNext() {
        guard registered else { return }
        do {
            try scheduler.submit(identifier: Self.identifier, earliestBeginDate: clock.now.addingTimeInterval(15 * 60))
        } catch {
            Self.logger.error("Could not schedule background refresh (code: \((error as NSError).code))")
        }
    }

    private func start(_ task: any BackgroundRefreshTask) {
        let run = Run(task)
        task.onExpiration { [weak run] in run?.finish(success: false) }
        scheduleNext()
        guard !run.completed else { return }
        run.deadline = Task { [clock] in
            do {
                try await clock.sleep(for: .seconds(25))
                try Task.checkCancellation()
                run.finish(success: false)
            } catch { return }
        }
        run.work = Task { [sync] in
            do {
                try Task.checkCancellation()
                let synced = try await sync.refreshIfConnected()
                try Task.checkCancellation()
                Self.logger.info("Background refresh finished (synced: \(synced))")
                run.finish(success: true)
            } catch {
                run.finish(success: false)
            }
        }
    }

    @MainActor
    private final class Run {
        private var task: (any BackgroundRefreshTask)?
        var work: Task<Void, Never>?
        var deadline: Task<Void, Never>?
        var completed: Bool { task == nil }

        init(_ task: any BackgroundRefreshTask) { self.task = task }

        func finish(success: Bool) {
            guard let task else { return }
            self.task = nil
            if !success {
                work?.cancel()
                BackgroundRefreshCoordinator.logger.info("Background refresh did not complete successfully")
            }
            deadline?.cancel()
            work = nil
            deadline = nil
            task.complete(success: success)
        }
    }
}
