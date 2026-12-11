import SwiftUI
import TaskoidFeatures

@main
struct TaskoidMacApp: App {
    @NSApplicationDelegateAdaptor private var quickAddShortcut: MacQuickAddShortcut

    var body: some Scene {
        Window("Taskoid", id: "portfolio") {
            MacRootView(workspace: quickAddShortcut.workspace)
        }
        .defaultSize(width: 1250, height: 760)
        .commands { WorkspaceCommands() }

        Settings {
            MacConnectionSettings(workspace: quickAddShortcut.workspace, shortcut: quickAddShortcut)
        }

        MenuBarExtra("Quick Add", systemImage: "plus.circle", isInserted: .constant(!MacQuickAddShortcut.isHostedTest)) {
            MacQuickAddContent(workspace: quickAddShortcut.workspace, shortcutError: { quickAddShortcut.error },
                               dismissPanel: { quickAddShortcut.dismissPanel() })
                .onAppear { quickAddShortcut.dismissPanel() }
        }
        .menuBarExtraStyle(.window)
    }
}

struct MacRootView: View {
    let workspace: MacWorkspaceModel
    let initialDestination: WorkspaceDestination = .portfolio
    @Environment(\.scenePhase) private var scenePhase
    @State private var onboardingPresented: Bool

    init(workspace: MacWorkspaceModel) {
        self.workspace = workspace
        _onboardingPresented = State(initialValue: workspace.portfolio == nil)
    }

    init(defaults: UserDefaults) {
        self.init(workspace: MacWorkspaceModel(defaults: defaults))
    }

    var requiresOnboarding: Bool { workspace.portfolio == nil }

    var body: some View {
        Group {
            if let tasks = workspace.tasks {
                split.modifier(WorkspaceSheets(model: tasks))
                    .focusedSceneValue(\.workspaceCommands, tasks.showsSheet || onboardingPresented ? nil : tasks)
                    .background(WorkspaceKeyMonitor(model: tasks, blocked: onboardingPresented || tasks.showsSheet))
            } else {
                split
            }
        }
        .frame(minWidth: 850, minHeight: 540)
        .sheet(isPresented: $onboardingPresented) { OnboardingView(workspace: workspace) }
        .task(id: activeWorkspace) {
            if scenePhase == .active { await workspace.tasks?.runWhileActive() }
        }
    }

    private var activeWorkspace: ObjectIdentifier? {
        scenePhase == .active ? workspace.tasks.map(ObjectIdentifier.init) : nil
    }

    private var split: some View {
        NavigationSplitView {
            WorkspaceSidebar(model: workspace.tasks)
                .navigationTitle(workspace.workspaceName ?? "Taskoid")
                .navigationSplitViewColumnWidth(min: 155, ideal: 182, max: 250)
        } detail: {
            detail
                .navigationTitle(workspace.tasks?.title ?? initialDestination.title)
                .toolbar {
                    if (workspace.tasks?.destination ?? initialDestination) == .portfolio, let model = workspace.portfolio {
                        ToolbarItemGroup { PortfolioToolbar(model: model) }
                    }
                    ToolbarItem {
                        SettingsLink { Label("Settings", systemImage: "gearshape") }.help("Settings")
                    }
                }
        }
    }

    @ViewBuilder private var detail: some View {
        if let tasks = workspace.tasks, tasks.destination != .portfolio {
            WorkspaceTaskScreen(model: tasks)
        } else {
            if let model = workspace.portfolio {
                HSplitView {
                    PortfolioTimelineView(model: model).frame(minWidth: 390, maxWidth: .infinity)
                    if model.showsInspector {
                        EpicInspectorView(model: model).frame(minWidth: 255, idealWidth: 320, maxWidth: 400)
                    }
                }
                .id(ObjectIdentifier(model))
                .accessibilityIdentifier("portfolio-home")
            } else {
                ContentUnavailableView {
                    Label("Connect to Taskoid", systemImage: "point.3.connected.trianglepath.dotted")
                } description: {
                    Text(workspace.startupError ?? "Pin a workspace to open its portfolio timeline.")
                } actions: {
                    Button("Connect to workspace") {
                        workspace.prepareOnboarding()
                        onboardingPresented = true
                    }
                }
                .accessibilityIdentifier("portfolio-connect")
            }
        }
    }
}

private struct PortfolioToolbar: View {
    @Bindable var model: PortfolioModel

    var body: some View {
        Picker("Zoom", selection: $model.zoom) {
            ForEach(PortfolioZoom.allCases) { zoom in Text(zoom.title).tag(zoom) }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .fixedSize()
        .accessibilityLabel("Timeline zoom")

        Button { model.jumpToToday() } label: { Label("Today", systemImage: "calendar.badge.clock") }.help("Jump to today (T)")
        Button { model.refresh() } label: { Label("Refresh", systemImage: "arrow.clockwise") }.help("Refresh portfolio")
    }
}

private struct MacConnectionSettings: View {
    let workspace: MacWorkspaceModel
    let shortcut: MacQuickAddShortcut
    @State private var editingConnection = false

    var body: some View {
        Form {
            Section("Tailscale connection") {
                LabeledContent("Server", value: workspace.originAddress ?? "Not configured")
                LabeledContent("Workspace", value: workspace.workspaceName ?? "Not selected")
                if let slug = workspace.workspaceSlug { LabeledContent("Workspace slug", value: slug) }
                Button(workspace.portfolio == nil ? "Connect to workspace…" : "Change connection…") {
                    workspace.prepareOnboarding()
                    editingConnection = true
                }
            }
            MacQuickAddSettings(shortcut: shortcut)
        }
        .formStyle(.grouped)
        .frame(width: 480)
        .sheet(isPresented: $editingConnection) { OnboardingView(workspace: workspace) }
    }
}
