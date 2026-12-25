import BackgroundTasks
import TaskoidFeatures
import TaskoidSystem
import UIKit

@MainActor
struct IOSBackgroundTime {
    let begin: (_ expired: @escaping SyncActivity.End) -> UIBackgroundTaskIdentifier
    let end: (UIBackgroundTaskIdentifier) -> Void

    static let system = Self(
        begin: { expired in
            UIApplication.shared.beginBackgroundTask(withName: "Taskoid sync") { MainActor.assumeIsolated { expired() } }
        },
        end: { UIApplication.shared.endBackgroundTask($0) }
    )
}

@MainActor
final class IOSStoreActivity {
    private let backgroundTime: IOSBackgroundTime
    private var inBackground = UIApplication.shared.applicationState == .background
    private(set) var refreshCount = 0

    init(backgroundTime: IOSBackgroundTime = .system) { self.backgroundTime = backgroundTime }

    func updateScene(inBackground: Bool) {
        self.inBackground = inBackground
        updateSuspension()
    }

    func beginRefresh() {
        refreshCount += 1
        updateSuspension()
    }

    func endRefresh() {
        refreshCount -= 1
        updateSuspension()
    }

    private func updateSuspension() {
        IOSWorkspaceNavigation.setStoreSuspended(inBackground && refreshCount == 0)
    }

    var syncActivity: SyncActivity {
        SyncActivity { [self] expired in
            let task = IOSBackgroundSyncTask(activity: self, backgroundTime: backgroundTime)
            task.start(expired: expired)
            return { task.end() }
        }
    }
}

@MainActor
private final class IOSBackgroundSyncTask {
    private let activity: IOSStoreActivity
    private let backgroundTime: IOSBackgroundTime
    private var identifier = UIBackgroundTaskIdentifier.invalid
    private var ended = false

    init(activity: IOSStoreActivity, backgroundTime: IOSBackgroundTime) {
        self.activity = activity
        self.backgroundTime = backgroundTime
        activity.beginRefresh()
    }

    func start(expired: @escaping SyncActivity.End) {
        identifier = backgroundTime.begin { [weak self] in
            expired()
            self?.end()
        }
        if identifier == .invalid {
            expired()
            end()
        }
    }

    func end() {
        guard !ended else { return }
        ended = true
        activity.endRefresh()
        if identifier != .invalid { backgroundTime.end(identifier) }
    }
}

struct IOSBackgroundRefreshRunner: BackgroundRefreshSyncing {
    let connected: @MainActor () async throws -> Bool
    let run: @MainActor () async throws -> Bool

    func isConnected() async throws -> Bool { try await connected() }
    func refreshIfConnected() async throws -> Bool { try await run() }
}

struct IOSBackgroundRefreshScheduler: BackgroundRefreshScheduling {
    let activity: IOSStoreActivity

    func register(identifier: String, launch: @escaping @MainActor (any BackgroundRefreshTask) -> Void) -> Bool {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
            MainActor.assumeIsolated {
                guard let refresh = task as? BGAppRefreshTask else { task.setTaskCompleted(success: false); return }
                activity.beginRefresh()
                launch(IOSBackgroundRefreshTask(task: refresh, activity: activity))
            }
        }
    }

    func submit(identifier: String, earliestBeginDate: Date) throws {
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        request.earliestBeginDate = earliestBeginDate
        try BGTaskScheduler.shared.submit(request)
    }

    func cancel(identifier: String) {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
    }
}

private final class IOSBackgroundRefreshTask: BackgroundRefreshTask {
    private let task: BGAppRefreshTask
    private let activity: IOSStoreActivity

    init(task: BGAppRefreshTask, activity: IOSStoreActivity) {
        self.task = task
        self.activity = activity
    }

    func onExpiration(_ handler: @escaping @MainActor @Sendable () -> Void) {
        task.expirationHandler = Self.bridgeExpiration(handler)
    }

    func complete(success: Bool) {
        activity.endRefresh()
        task.setTaskCompleted(success: success)
    }

    private nonisolated static func bridgeExpiration(_ handler: @escaping @MainActor @Sendable () -> Void) -> () -> Void {
        { Task { @MainActor in handler() } }
    }
}
