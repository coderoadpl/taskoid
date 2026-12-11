import Foundation
import Testing
@testable import TaskoidSystem

@MainActor
@Suite(.timeLimit(.minutes(1)))
struct BackgroundRefreshCoordinatorTests {
    @Test func registersOnceAndSchedulesOnBackgroundAndBeforeSync() async throws {
        let scheduler = Scheduler()
        let clock = Clock()
        let reloads = AsyncStream.makeStream(of: TaskoidWidgetKind.self)
        let row = TaskoidWidgetEntry.Row(id: "APP-1", title: "Due today", subtitle: "2026-12-11",
                                         url: try #require(DeepLink.task("APP-1").url))
        let gate = TaskoidWidgetReloadGate(source: .init {
            .init(timezone: "UTC", rows: [.today: [row]], key: nil, projectName: nil, projectURL: nil, projectRevision: nil)
        }, reload: { reloads.continuation.yield($0) })
        let runner = Runner {
            #expect(scheduler.requests.count == 2)
            await gate.reloadIfChanged()
            return true
        }
        let coordinator = BackgroundRefreshCoordinator(scheduler: scheduler, sync: runner, clock: clock)
        await coordinator.didEnterBackground()
        #expect(scheduler.requests.isEmpty)
        coordinator.register()
        coordinator.register()
        #expect(scheduler.registered == ["pl.coderoad.taskoid.refresh"])
        await coordinator.didEnterBackground()
        let task = RefreshTask()
        try scheduler.deliver(task)
        #expect(await task.result() == true)
        reloads.continuation.finish()
        var kinds: [TaskoidWidgetKind] = []
        for await kind in reloads.stream { kinds.append(kind) }
        #expect(kinds == [.today])
        task.expire?()
        #expect(task.completions == [true])
        #expect(runner.calls == 1)
        #expect(scheduler.requests.map(\.identifier) == Array(repeating: "pl.coderoad.taskoid.refresh", count: 2))
        #expect(scheduler.requests.map(\.date) == Array(repeating: clock.now.addingTimeInterval(900), count: 2))
    }

    @Test func unavailableRegistrationDoesNotSubmitRequests() async {
        let scheduler = Scheduler()
        scheduler.canRegister = false
        let coordinator = BackgroundRefreshCoordinator(scheduler: scheduler, sync: Runner { true }, clock: Clock())
        coordinator.register()
        await coordinator.didEnterBackground()
        #expect(scheduler.registered == ["pl.coderoad.taskoid.refresh"])
        #expect(scheduler.requests.isEmpty)
    }

    @Test func signedOutBackgroundEntryCancelsInsteadOfSubmitting() async {
        let scheduler = Scheduler()
        let runner = Runner { true }
        runner.connected = false
        let coordinator = BackgroundRefreshCoordinator(scheduler: scheduler, sync: runner, clock: Clock())
        coordinator.register()
        await coordinator.didEnterBackground()
        #expect(scheduler.requests.isEmpty)
        #expect(scheduler.cancellations == [BackgroundRefreshCoordinator.identifier])
    }

    @Test func signOutCancelsPreviouslyScheduledRequest() async {
        let scheduler = Scheduler()
        let runner = Runner { true }
        let coordinator = BackgroundRefreshCoordinator(scheduler: scheduler, sync: runner, clock: Clock())
        coordinator.register()
        await coordinator.didEnterBackground()
        #expect(scheduler.requests.count == 1)
        runner.connected = false
        coordinator.cancelPending()
        #expect(scheduler.cancellations == [BackgroundRefreshCoordinator.identifier])
    }

    @Test func disconnectedWakeCancelsPendingWithoutSyncOrRescheduling() async throws {
        let scheduler = Scheduler()
        let runner = Runner { true }
        runner.connected = false
        let coordinator = BackgroundRefreshCoordinator(scheduler: scheduler, sync: runner, clock: Clock())
        coordinator.register()
        let task = RefreshTask()
        try scheduler.deliver(task)
        #expect(await task.result() == true)
        #expect(runner.calls == 0)
        #expect(scheduler.requests.isEmpty)
        #expect(scheduler.cancellations == [BackgroundRefreshCoordinator.identifier])
    }

    @Test func revocationDuringRefreshCancelsNextWake() async throws {
        let scheduler = Scheduler()
        let runner = Runner { throw Failure.unavailable }
        runner.didRun = { runner.connected = false }
        let coordinator = BackgroundRefreshCoordinator(scheduler: scheduler, sync: runner, clock: Clock())
        coordinator.register()
        let task = RefreshTask()
        try scheduler.deliver(task)
        #expect(await task.result() == false)
        #expect(scheduler.requests.count == 1)
        #expect(scheduler.cancellations == [BackgroundRefreshCoordinator.identifier])
    }

    @Test func schedulerFailureDoesNotPreventTheCurrentRefresh() async throws {
        let scheduler = Scheduler()
        scheduler.rejectSubmission = true
        let runner = Runner { true }
        let coordinator = BackgroundRefreshCoordinator(scheduler: scheduler, sync: runner, clock: Clock())
        coordinator.register()
        let task = RefreshTask()
        try scheduler.deliver(task)
        #expect(await task.result() == true)
        #expect(runner.calls == 1)
        #expect(task.completions == [true])
    }

    @Test func skippedRefreshCompletesSuccessfully() async throws {
        let scheduler = Scheduler()
        let coordinator = BackgroundRefreshCoordinator(scheduler: scheduler, sync: Runner { false }, clock: Clock())
        coordinator.register()
        let task = RefreshTask()
        try scheduler.deliver(task)
        #expect(await task.result() == true)
        #expect(task.completions == [true])
    }

    @Test func syncFailureCompletesUnsuccessfully() async throws {
        let scheduler = Scheduler()
        let coordinator = BackgroundRefreshCoordinator(scheduler: scheduler, sync: Runner { throw Failure.unavailable }, clock: Clock())
        coordinator.register()
        let task = RefreshTask()
        try scheduler.deliver(task)
        #expect(await task.result() == false)
        #expect(task.completions == [false])
    }

    @Test(arguments: [false, true]) func expirationOrDeadlineCancelsAndCompletesOnlyOnce(useDeadline: Bool) async throws {
        let scheduler = Scheduler()
        let clock = Clock()
        let started = AsyncStream.makeStream(of: Void.self)
        let cancelled = AsyncStream.makeStream(of: Void.self)
        let finished = AsyncStream.makeStream(of: Void.self)
        var continueSync: CheckedContinuation<Void, Never>?
        let runner = Runner {
            defer { finished.continuation.finish() }
            await withTaskCancellationHandler {
                await withCheckedContinuation { continuation in
                    continueSync = continuation
                    started.continuation.finish()
                }
            } onCancel: { cancelled.continuation.finish() }
            #expect(Task.isCancelled)
            return true
        }
        let coordinator = BackgroundRefreshCoordinator(scheduler: scheduler, sync: runner, clock: clock)
        coordinator.register()
        let task = RefreshTask()
        try scheduler.deliver(task)
        for await _ in started.stream {}
        let expire = try #require(task.expire)
        if useDeadline { clock.deadline.continuation.finish() } else { expire() }
        #expect(await task.result() == false)
        for await _ in cancelled.stream {}
        try #require(continueSync).resume()
        for await _ in finished.stream {}
        expire()
        #expect(task.completions == [false])
        #expect(runner.calls == 1)
        #expect(scheduler.requests.count == 1)
    }

    private enum Failure: Error { case unavailable }

    private struct Clock: BackgroundRefreshClock {
        let now = Date(timeIntervalSince1970: 1_767_312_000)
        let deadline = AsyncStream.makeStream(of: Void.self)

        func sleep(for duration: Duration) async throws {
            #expect(duration == .seconds(25))
            for await _ in deadline.stream {}
            try Task.checkCancellation()
        }
    }

    private final class Runner: BackgroundRefreshSyncing {
        let run: @MainActor () async throws -> Bool
        private(set) var calls = 0
        var connected = true
        var didRun: (() -> Void)?

        func isConnected() async -> Bool { connected }

        init(_ run: @escaping @MainActor () async throws -> Bool) { self.run = run }

        func refreshIfConnected() async throws -> Bool {
            calls += 1
            defer { didRun?() }
            return try await run()
        }
    }

    private final class Scheduler: BackgroundRefreshScheduling {
        var launch: (@MainActor (any BackgroundRefreshTask) -> Void)?
        var registered: [String] = []
        var requests: [(identifier: String, date: Date)] = []
        var cancellations: [String] = []
        var canRegister = true

        func cancel(identifier: String) { cancellations.append(identifier) }
        var rejectSubmission = false

        func register(identifier: String, launch: @escaping @MainActor (any BackgroundRefreshTask) -> Void) -> Bool {
            registered.append(identifier)
            if canRegister { self.launch = launch }
            return canRegister
        }

        func deliver(_ task: RefreshTask) throws {
            let handler = try #require(launch)
            handler(task)
        }

        func submit(identifier: String, earliestBeginDate: Date) throws {
            requests.append((identifier, earliestBeginDate))
            if rejectSubmission { throw Failure.unavailable }
        }
    }

    private final class RefreshTask: BackgroundRefreshTask {
        private(set) var expire: (@MainActor @Sendable () -> Void)?
        private(set) var completions: [Bool] = []
        private let results = AsyncStream.makeStream(of: Bool.self)

        func onExpiration(_ handler: @escaping @MainActor @Sendable () -> Void) { expire = handler }
        func complete(success: Bool) {
            completions.append(success)
            results.continuation.yield(success)
            results.continuation.finish()
        }

        func result() async -> Bool? {
            var iterator = results.stream.makeAsyncIterator()
            return await iterator.next()
        }
    }
}
