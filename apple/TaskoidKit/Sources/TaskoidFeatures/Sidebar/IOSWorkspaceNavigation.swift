import Foundation
import Observation
import TaskoidStore
import TaskoidSystem

public enum IOSWorkspaceTab: String, CaseIterable, Identifiable, Sendable {
    case portfolio, overview, inbox, projects, settings

    public var id: Self { self }
    public var title: String { destination?.title ?? String(localized: "Settings") }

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
    public var quickCapturePresented = false

    public var canCapture: Bool {
        workspace.quickAdd != nil && workspace.tasks?.contents?.accessRevoked != true && !workspace.signOutInProgress
    }

    public func captureSaved() async { await workspace.captureSaved() }

    public init(workspace: MacWorkspaceModel) {
        self.workspace = workspace
        onboardingPresented = workspace.requiresOnboarding
    }

    public private(set) var agenda: WorkspaceDestination = .inbox
    public private(set) var selectedProject: String?
    public private(set) var showsEpics = false

    private func destination(for tab: IOSWorkspaceTab) -> WorkspaceDestination? {
        switch tab {
        case .inbox: agenda
        case .projects: showsEpics ? .epics : selectedProject.map(WorkspaceDestination.project) ?? .projects
        default: tab.destination
        }
    }

    public func select(_ tab: IOSWorkspaceTab) {
        guard self.tab != tab else { return }
        if tab == .projects { reconcile() }
        if let destination = destination(for: tab) { display(destination) }
        else {
            self.tab = tab
            workspace.portfolio?.closeInspector()
        }
    }

    public func showAgenda(_ destination: WorkspaceDestination) {
        guard [.inbox, .today, .upcoming].contains(destination) else { return }
        display(destination)
    }

    public func showProject(_ id: String) { display(.project(id)) }

    public func showEpics() { display(.epics) }

    public func showEpic(_ id: String) {
        guard workspace.tasks?.contents?.accessRevoked != true else { return }
        display(.portfolio)
        workspace.showEpic(id)
    }

    public func showProjects() {
        if tab == .projects { display(.projects) }
    }

    public func connect() {
        guard !workspace.signOutInProgress, workspace.signOutError == nil else { return }
        workspace.prepareOnboarding()
        onboardingPresented = true
    }

    public var isSelectedProjectMissing: Bool {
        guard let selectedProject, let contents = workspace.tasks?.contents else { return false }
        return contents.project(matching: selectedProject) == nil
    }

    public func reconcile() {
        guard isSelectedProjectMissing else { return }
        if tab == .projects { display(.projects) }
        else { selectedProject = nil }
    }

    public func didConnect() {
        quickCapturePresented = false
        selectedProject = nil
        showsEpics = false
        if let destination = destination(for: tab) { workspace.tasks?.destination = destination }
    }

    public static func setStoreSuspended(_ suspended: Bool) {
        if suspended { StoreSuspension.suspend() } else { StoreSuspension.resume() }
    }

    public func syncNow() async {
        await workspace.waitUntilStarted()
        guard !workspace.signOutInProgress, workspace.signOutError == nil, let tasks = workspace.tasks else { return }
        await tasks.synchronize(waitForCurrent: true)
        if !workspace.signOutInProgress, workspace.signOutError == nil, workspace.tasks === tasks { workspace.portfolio?.refresh() }
    }

    public var syncInProgress: Bool { workspace.tasks?.syncing == true }

    public var connectionStatus: String {
        if workspace.signOutInProgress { return String(localized: "Signing out…") }
        if let message = workspace.signOutError { return message }
        if workspace.isStarting { return String(localized: "Opening workspace…") }
        if let message = workspace.startupError { return message }
        guard let tasks = workspace.tasks else { return String(localized: "Not connected") }
        if tasks.syncing { return String(localized: "Syncing…") }
        if tasks.contents?.accessRevoked == true { return String(localized: "Workspace access lost") }
        if let message = tasks.connectionMessage { return message }
        if tasks.needsSync || tasks.pendings.contains(where: \.isRetryable) { return String(localized: "Waiting to sync.") }
        return tasks.contents == nil ? String(localized: "Workspace pinned") : String(localized: "Up to date")
    }

    public func showReminderLinkError() {
        workspace.deepLinkRouter.showNotice(String(localized: "The WorkLog thread could not be opened."))
    }

    public func signOut() async {
        if await workspace.disconnect() {
            agenda = .inbox
            selectedProject = nil
            showsEpics = false
            display(.portfolio)
        }
    }

    @discardableResult
    public func receive(_ url: URL) -> Task<Void, Never>? {
        let deferred = workspace.isStarting
        let received = (portfolio: workspace.portfolio, tasks: workspace.tasks)
        let formPresented = (onboardingPresented && received.portfolio != nil) || quickCapturePresented
        return workspace.receiveDeepLink(url, formPresented: formPresented) { [weak self] link in
            guard let self else { throw CancellationError() }
            let (portfolio, tasks) = deferred ? (workspace.portfolio, workspace.tasks) : received
            guard workspace.tasks === tasks, workspace.portfolio === portfolio else { throw CancellationError() }
            switch link {
            case .view(let view):
                let destination = WorkspaceDestination(view)
                tasks?.dismissSheet()
                display(destination)
            case .epic, .task, .scopedTask, .project, .workLog:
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
        switch destination {
        case .portfolio: tab = .portfolio
        case .overview: tab = .overview
        case .inbox, .today, .upcoming:
            agenda = destination
            tab = .inbox
        case .projects, .epics:
            selectedProject = nil
            showsEpics = destination == .epics
            tab = .projects
        case .project(let id):
            selectedProject = id
            showsEpics = false
            tab = .projects
        }
        if tab != .portfolio { workspace.portfolio?.closeInspector() }
        workspace.tasks?.destination = destination
    }
}
