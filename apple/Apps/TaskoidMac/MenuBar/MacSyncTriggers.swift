import AppKit
import Network
import TaskoidFeatures

@MainActor
final class MacSyncTriggers {
    private let workspace: MacWorkspaceModel
    private var wakeObserver: (any NSObjectProtocol)?
    private var pathMonitor: NWPathMonitor?
    private var networkSatisfied: Bool?

    init(workspace: MacWorkspaceModel) {
        self.workspace = workspace
    }

    func start() {
        workspace.startPolling {
            NSApp.isActive && NSApp.keyWindow != nil ? .foreground : .withoutKeyWindow
        }
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.workspace.synchronizeNow() }
        }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let satisfied = path.status == .satisfied
            Task { @MainActor in self?.networkChanged(satisfied: satisfied) }
        }
        monitor.start(queue: DispatchQueue(label: "taskoid.mac.sync-network"))
        pathMonitor = monitor
    }

    private func networkChanged(satisfied: Bool) {
        defer { networkSatisfied = satisfied }
        if networkSatisfied == false && satisfied { workspace.synchronizeNow() }
    }

    func didBecomeActive() {
        workspace.synchronizeNow()
    }

    func stop() {
        if let wakeObserver { NSWorkspace.shared.notificationCenter.removeObserver(wakeObserver) }
        wakeObserver = nil
        pathMonitor?.cancel()
        pathMonitor = nil
    }
}
