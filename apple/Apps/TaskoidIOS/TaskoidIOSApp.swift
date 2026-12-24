import SwiftUI
import TaskoidFeatures

@main
struct TaskoidIOSApp: App {
    @UIApplicationDelegateAdaptor private var delegate: IOSNotificationDelegate
    @Environment(\.scenePhase) private var scenePhase

    init() {
        if !IOSNotificationDelegate.isHostedTest() {
            registerQuickCaptureIntent(route: IOSNotificationDelegate.receiveQuickCapture)
        }
    }

    var body: some Scene {
        WindowGroup {
            #if DEBUG
            let environment = ProcessInfo.processInfo.environment
            if let mode = environment["TASKOID_IOS_WORKSPACE_FIXTURE"] {
                IOSFixtureRoot { try await MacWorkspaceModel.iosWorkspaceTestFixture(environment: environment, offline: mode == "offline") }
            } else if let mode = environment["TASKOID_IOS_PORTFOLIO_FIXTURE"] {
                IOSFixtureRoot { try await MacWorkspaceModel.iosPortfolioTestFixture(offline: mode == "offline") }
            } else {
                IOSRootView(navigation: delegate.navigation)
            }
            #else
            IOSRootView(navigation: delegate.navigation)
            #endif
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            delegate.sceneDidChange(inBackground: phase == .background, active: phase == .active)
        }
    }
}

struct IOSRootView: View {
    private enum Sheet: Identifiable {
        case onboarding, capture(LinkedCapture), quickCapture(QuickAddModel), inspector(PortfolioModel), workspace(MacTasksModel)

        var id: String {
            switch self {
            case .onboarding: "onboarding"
            case .capture(let capture): "capture-\(capture.id)"
            case .quickCapture: "quick-capture"
            case .inspector: "inspector"
            case .workspace: "workspace"
            }
        }
    }

    @State private var navigation: IOSWorkspaceNavigation
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.scenePhase) private var scenePhase

    init(workspace: MacWorkspaceModel) {
        self.init(navigation: IOSWorkspaceNavigation(workspace: workspace))
    }

    init(navigation: IOSWorkspaceNavigation) {
        _navigation = State(initialValue: navigation)
    }

    var selectedTab: IOSWorkspaceTab { navigation.tab }
    var showsOnboarding: Bool { navigation.onboardingPresented }
    private var workspace: MacWorkspaceModel { navigation.workspace }
    private var foregroundWorkspace: ObjectIdentifier? {
        scenePhase == .background ? nil : workspace.tasks.map(ObjectIdentifier.init)
    }

    var body: some View {
        TabView(selection: Binding(get: { selectedTab }, set: navigation.select)) {
            ForEach(IOSWorkspaceTab.allCases) { tab in
                Tab(tab.title, systemImage: tab.icon, value: tab) {
                    tabContent(tab)
                }
            }
        }
        .sheet(item: Binding(get: { sheet }, set: { if $0 == nil { dismissSheet() } })) { sheet in
            sheetContent(sheet)
                .safeAreaInset(edge: .top, spacing: 0) { DeepLinkNoticeView(router: workspace.deepLinkRouter) }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if sheet == nil { DeepLinkNoticeView(router: workspace.deepLinkRouter) }
        }
        .onOpenURL { _ = receiveURL($0) }
        .onChange(of: workspace.tasks.map(ObjectIdentifier.init)) { navigation.didConnect() }
        .onChange(of: navigation.isSelectedProjectMissing) { navigation.reconcile() }
        .task(id: foregroundWorkspace) {
            guard foregroundWorkspace != nil else { return }
            await workspace.tasks?.runPolling { .foreground }
        }
        .task(id: workspace.deepLinkRouter.notice?.id) {
            if let notice = workspace.deepLinkRouter.notice {
                do {
                    try await Task.sleep(for: .seconds(6))
                    workspace.deepLinkRouter.dismiss(notice)
                } catch { return }
            }
        }
    }

    @discardableResult
    func receiveURL(_ url: URL) -> Task<Void, Never>? { navigation.receive(url) }

    private var sheet: Sheet? {
        if let capture = workspace.linkedCapture { return .capture(capture) }
        if showsOnboarding { return .onboarding }
        if navigation.quickCapturePresented, navigation.canCapture, let model = workspace.quickAdd { return .quickCapture(model) }
        if let model = workspace.tasks, model.showsSheet { return .workspace(model) }
        if sizeClass != .regular, selectedTab == .portfolio, let model = workspace.portfolio, model.showsInspector {
            return .inspector(model)
        }
        return nil
    }

    private func dismissSheet() {
        switch sheet {
        case .onboarding: navigation.onboardingPresented = false
        case .capture: workspace.dismissLinkedCapture()
        case .quickCapture: navigation.quickCapturePresented = false
        case .inspector(let model): model.closeInspector()
        case .workspace(let model): model.dismissSheet()
        case nil: break
        }
    }

    @ViewBuilder private func sheetContent(_ sheet: Sheet) -> some View {
        switch sheet {
        case .onboarding:
            ScrollView { OnboardingView(workspace: workspace).frame(maxWidth: .infinity) }
                .scrollDismissesKeyboard(.interactively)
        case .capture(let capture):
            LinkedQuickAddView(workspace: workspace, capture: capture).id(capture.id)
        case .quickCapture(let model):
            ScrollView {
                QuickAddView(model: model, close: { navigation.quickCapturePresented = false },
                             didSave: { Task { await navigation.captureSaved() } })
                .frame(maxWidth: .infinity)
            }
            .presentationDragIndicator(.visible)
        case .workspace(let model):
            WorkspaceSheetContent(model: model, retainContentDuringDismissal: true, openProject: navigation.showProject)
                .id(ObjectIdentifier(model))
        case .inspector(let model):
            EpicInspectorView(model: model)
                .presentationDragIndicator(.visible)
                .accessibilityIdentifier("epic-inspector-sheet")
        }
    }

    @ViewBuilder private func tabContent(_ tab: IOSWorkspaceTab) -> some View {
        if tab == .projects, let model = workspace.tasks {
            IOSProjectsScreen(model: model, navigation: navigation)
                .id(ObjectIdentifier(model))
        } else {
            NavigationStack {
                content(tab)
                    .navigationTitle(tab == .inbox ? navigation.agenda.title : tab.title)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { IOSWorkspaceToolbar(navigation: navigation, model: workspace.tasks) }
            }
        }
    }

    @ViewBuilder private func content(_ tab: IOSWorkspaceTab) -> some View {
        switch tab {
        case .settings:
            IOSConnectionSettings(navigation: navigation)
        case .portfolio:
            if let model = workspace.portfolio {
                HStack(spacing: 0) {
                    CompactPortfolioList(model: model).frame(maxWidth: .infinity)
                    if sizeClass == .regular, model.showsInspector {
                        Divider()
                        EpicInspectorView(model: model)
                            .frame(minWidth: 250, idealWidth: 310, maxWidth: 340)
                            .accessibilityIdentifier("epic-inspector-column")
                    }
                }
                .id(ObjectIdentifier(model))
            } else {
                connectPlaceholder
            }
        case .overview:
            if let model = workspace.tasks {
                OverviewView(model: model, openEpic: navigation.showEpic, openProject: navigation.showProject)
                    .id(ObjectIdentifier(model))
            } else {
                connectPlaceholder
            }
        case .inbox:
            if let model = workspace.tasks {
                VStack(spacing: 0) {
                    Picker("Agenda", selection: Binding(get: { navigation.agenda }, set: navigation.showAgenda)) {
                        Text("Inbox").tag(WorkspaceDestination.inbox)
                        Text("Today").tag(WorkspaceDestination.today)
                        Text("Upcoming").tag(WorkspaceDestination.upcoming)
                    }
                    .pickerStyle(.segmented)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                    .accessibilityIdentifier("agenda-picker")
                    if tab == selectedTab { WorkspaceTaskScreen(model: model, directNavigation: true, openEpic: navigation.showEpic) }
                }
                .id(ObjectIdentifier(model))
            } else {
                connectPlaceholder
            }
        case .projects:
            connectPlaceholder
        }
    }

    private var connectPlaceholder: some View {
        WorkspaceConnectPlaceholder(workspace: workspace, prompt: "Pin a workspace to see its portfolio and projects.",
                                    connect: navigation.connect)
            .accessibilityIdentifier("workspace-connect")
    }
}

private struct IOSConnectionSettings: View {
    let navigation: IOSWorkspaceNavigation
    @State private var confirmingSignOut = false

    var body: some View {
        let workspace = navigation.workspace
        Form {
            Section("Tailscale connection") {
                LabeledContent("Status", value: navigation.connectionStatus)
                LabeledContent("Server", value: workspace.originAddress ?? String(localized: "Not configured"))
                LabeledContent("Workspace", value: workspace.workspaceName ?? String(localized: "Not selected"))
                if let slug = workspace.workspaceSlug { LabeledContent("Workspace slug", value: slug) }
                Button(workspace.portfolio == nil ? "Connect to workspace" : "Switch workspace", action: navigation.connect)
                    .disabled(workspace.signOutInProgress || workspace.signOutError != nil)
                if workspace.portfolio != nil {
                    Button("Sync now") { Task { await navigation.syncNow() } }
                        .disabled(navigation.syncInProgress || workspace.signOutInProgress || workspace.signOutError != nil)
                }
            }
            if workspace.portfolio != nil {
                Section {
                    Button("Sign out", role: .destructive) { confirmingSignOut = true }
                        .disabled(workspace.signOutInProgress)
                } footer: {
                    Text("Signing out clears offline workspace data on this device. Unsynced changes stay with the original workspace.")
                }
            }
        }
        .confirmationDialog("Sign out of this workspace?", isPresented: $confirmingSignOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await navigation.signOut() } }
        }
    }
}
