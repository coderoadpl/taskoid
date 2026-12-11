import SwiftUI
import TaskoidFeatures

@main
struct TaskoidIOSApp: App {
    var body: some Scene {
        WindowGroup {
            #if DEBUG
            if let fixture = ProcessInfo.processInfo.environment["TASKOID_IOS_PORTFOLIO_FIXTURE"] {
                IOSPortfolioUITestRoot(offline: fixture == "offline")
            } else {
                IOSRootView(workspace: MacWorkspaceModel())
            }
            #else
            IOSRootView(workspace: MacWorkspaceModel())
            #endif
        }
    }
}

struct IOSRootView: View {
    private enum Sheet: Identifiable {
        case onboarding, capture(LinkedCapture), inspector(PortfolioModel)

        var id: String {
            switch self {
            case .onboarding: "onboarding"
            case .capture(let capture): capture.id.uuidString
            case .inspector: "inspector"
            }
        }
    }

    @State private var navigation: IOSWorkspaceNavigation
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.scenePhase) private var scenePhase

    init(workspace: MacWorkspaceModel) {
        _navigation = State(initialValue: IOSWorkspaceNavigation(workspace: workspace))
    }

    var selectedTab: IOSWorkspaceTab { navigation.tab }
    var showsOnboarding: Bool { navigation.onboardingPresented }
    private var workspace: MacWorkspaceModel { navigation.workspace }
    private var activeWorkspace: ObjectIdentifier? {
        scenePhase == .active ? workspace.tasks.map(ObjectIdentifier.init) : nil
    }

    var body: some View {
        TabView(selection: Binding(get: { selectedTab }, set: navigation.select)) {
            ForEach(IOSWorkspaceTab.allCases) { tab in
                Tab(tab.title, systemImage: tab.icon, value: tab) {
                    NavigationStack {
                        content(tab)
                            .navigationTitle(tab.title)
                            .navigationBarTitleDisplayMode(.inline)
                    }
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
        .onChange(of: scenePhase) { _, phase in
            IOSWorkspaceNavigation.setStoreSuspended(phase == .background)
        }
        .task(id: activeWorkspace) {
            guard activeWorkspace != nil else { return }
            await workspace.tasks?.runWhileActive()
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
        if showsOnboarding { return .onboarding }
        if let capture = workspace.linkedCapture { return .capture(capture) }
        if sizeClass != .regular, selectedTab == .portfolio, let model = workspace.portfolio, model.showsInspector {
            return .inspector(model)
        }
        return nil
    }

    private func dismissSheet() {
        switch sheet {
        case .onboarding: navigation.onboardingPresented = false
        case .capture: workspace.dismissLinkedCapture()
        case .inspector(let model): model.closeInspector()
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
        case .inspector(let model):
            EpicInspectorView(model: model)
                .presentationDragIndicator(.visible)
                .accessibilityIdentifier("epic-inspector-sheet")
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
                OverviewView(model: model, linksEnabled: false).id(ObjectIdentifier(model))
            } else {
                connectPlaceholder
            }
        case .inbox, .projects:
            if let model = workspace.tasks {
                IOSWorkspacePreview(model: model, tab: tab).id(ObjectIdentifier(model))
            } else {
                connectPlaceholder
            }
        }
    }

    private var connectPlaceholder: some View {
        ContentUnavailableView {
            Label("Connect to Taskoid", systemImage: "point.3.connected.trianglepath.dotted")
        } description: {
            Text(workspace.startupError ?? "Pin a workspace to see its portfolio and projects.")
        } actions: {
            Button("Connect to workspace", action: navigation.connect)
        }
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
                LabeledContent("Server", value: workspace.originAddress ?? "Not configured")
                LabeledContent("Workspace", value: workspace.workspaceName ?? "Not selected")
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
