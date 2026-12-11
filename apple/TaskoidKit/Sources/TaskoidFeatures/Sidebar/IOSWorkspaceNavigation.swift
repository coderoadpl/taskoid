import Foundation
import Observation
import TaskoidStore
import TaskoidSystem

public enum IOSWorkspaceTab: String, CaseIterable, Identifiable, Sendable {
    case portfolio, overview, inbox, projects, settings

    public var id: Self { self }
    public var title: String { rawValue.capitalized }

    public var icon: String {
        switch self {
        case .settings: "gearshape"
        default: destination?.icon ?? "folder"
        }
    }

    var destination: WorkspaceDestination? {
        switch self {
        case .portfolio: .portfolio
        case .overview: .overview
        case .inbox: .inbox
        case .projects: .projects
        case .settings: nil
        }
    }
}

@MainActor
@Observable
public final class IOSWorkspaceNavigation {
    public let workspace: MacWorkspaceModel
    public private(set) var tab: IOSWorkspaceTab = .portfolio
    public var onboardingPresented = false

    public init(workspace: MacWorkspaceModel) {
        self.workspace = workspace
        onboardingPresented = workspace.portfolio == nil
    }

    public var agenda: WorkspaceDestination {
        switch workspace.tasks?.destination {
        case .today: .today
        case .upcoming: .upcoming
        default: .inbox
        }
    }

    public var selectedProject: String? {
        if case .project(let id) = workspace.tasks?.destination { return id }
        return nil
    }

    public func select(_ tab: IOSWorkspaceTab) {
        if self.tab == tab { return }
        self.tab = tab
        if tab != .portfolio { workspace.portfolio?.closeInspector() }
        if let destination = tab.destination { workspace.tasks?.destination = destination }
    }

    public func showAgenda(_ destination: WorkspaceDestination) {
        guard [.inbox, .today, .upcoming].contains(destination) else { return }
        select(.inbox)
        workspace.tasks?.destination = destination
    }

    public func showProject(_ id: String) {
        select(.projects)
        workspace.tasks?.destination = .project(id)
    }

    public func showProjects() {
        if tab == .projects { workspace.tasks?.destination = .projects }
    }

    public func connect() {
        guard !workspace.signOutInProgress, workspace.signOutError == nil else { return }
        workspace.prepareOnboarding()
        onboardingPresented = true
    }

    public func didConnect() {
        if let destination = tab.destination { workspace.tasks?.destination = destination }
    }

    public static func setStoreSuspended(_ suspended: Bool) {
        if suspended { StoreSuspension.suspend() } else { StoreSuspension.resume() }
    }

    public func syncNow() async {
        guard !workspace.signOutInProgress, workspace.signOutError == nil, let tasks = workspace.tasks else { return }
        await tasks.synchronize(waitForCurrent: true)
        if !workspace.signOutInProgress, workspace.signOutError == nil, workspace.tasks === tasks { workspace.portfolio?.refresh() }
    }

    public var syncInProgress: Bool { workspace.tasks?.syncing == true }

    public var connectionStatus: String {
        if workspace.signOutInProgress { return "Signing out…" }
        if let message = workspace.signOutError { return message }
        guard let tasks = workspace.tasks else { return "Not connected" }
        if tasks.syncing { return "Syncing…" }
        if tasks.contents?.accessRevoked == true { return "Workspace access lost" }
        if let message = tasks.connectionMessage { return message }
        return tasks.contents == nil ? "Workspace pinned" : "Up to date"
    }

    public func showReminderLinkError() {
        workspace.deepLinkRouter.showNotice("The WorkLog thread could not be opened.")
    }

    public func signOut() async {
        if await workspace.disconnect() { display(.portfolio) }
    }

    @discardableResult
    public func receive(_ url: URL) -> Task<Void, Never>? {
        let portfolio = workspace.portfolio
        let tasks = workspace.tasks
        let formPresented = onboardingPresented
        return workspace.receiveDeepLink(url, formPresented: formPresented) { [weak self] link in
            guard let self else { throw CancellationError() }
            guard workspace.tasks === tasks, workspace.portfolio === portfolio else { throw CancellationError() }
            switch link {
            case .view(let view):
                let destination = WorkspaceDestination(view)
                tasks?.dismissSheet()
                display(destination)
                tasks?.destination = destination
            case .epic, .task, .project, .workLog:
                guard !formPresented, !onboardingPresented, workspace.linkedCapture == nil else {
                    throw DeepLinkRouter.NavigationError.formOpen
                }
                guard let portfolio else { throw DeepLinkRouter.NavigationError.connectWorkspace }
                if let tasks {
                    try await tasks.openDeepLink(link, portfolio: portfolio)
                    try Task.checkCancellation()
                    guard workspace.tasks === tasks else { throw CancellationError() }
                    if case .workLog = link { return }
                    display(tasks.destination)
                } else if case .epic(let id) = link {
                    try await portfolio.requireEpic(id)
                    try Task.checkCancellation()
                    guard workspace.portfolio === portfolio else { throw CancellationError() }
                    display(.portfolio)
                    portfolio.selectEpic(id)
                } else {
                    throw DeepLinkRouter.NavigationError.connectWorkspace
                }
            case .add:
                throw DeepLinkRouter.NavigationError.unavailable
            }
        }
    }

    private func display(_ destination: WorkspaceDestination) {
        tab = switch destination {
        case .portfolio: .portfolio
        case .overview: .overview
        case .inbox, .today, .upcoming: .inbox
        case .projects, .project: .projects
        }
        if tab != .portfolio { workspace.portfolio?.closeInspector() }
    }
}
