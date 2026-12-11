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
    enum Destination: String, CaseIterable, Identifiable {
        case portfolio = "Portfolio"
        case inbox = "Inbox"
        case today = "Today"
        case upcoming = "Upcoming"
        case overview = "Overview"
        case projects = "Projects"
        case workLogs = "WorkLogs"
        case unsynced = "Unsynced"

        var id: Self { self }

        var symbol: String {
            switch self {
            case .portfolio: "chart.bar.xaxis"
            case .inbox: "tray"
            case .today: "calendar"
            case .upcoming: "calendar.badge.clock"
            case .overview: "rectangle.grid.2x2"
            case .projects: "folder"
            case .workLogs: "clock.arrow.circlepath"
            case .unsynced: "arrow.trianglehead.clockwise.icloud"
            }
        }
    }

    let workspace: MacWorkspaceModel
    let initialDestination: Destination = .portfolio
    @State private var destination: Destination? = .portfolio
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
        NavigationSplitView {
            List(selection: $destination) {
                Section("Workspace") {
                    ForEach(Destination.allCases) { item in
                        Label(item.rawValue, systemImage: item.symbol).tag(item)
                    }
                }
            }
            .listStyle(.sidebar)
            .navigationTitle(workspace.workspaceName ?? "Taskoid")
            .navigationSplitViewColumnWidth(min: 155, ideal: 182, max: 250)
        } detail: {
            detail
                .navigationTitle((destination ?? initialDestination).rawValue)
                .toolbar {
                    if (destination ?? initialDestination) == .portfolio, let model = workspace.portfolio {
                        ToolbarItemGroup { PortfolioToolbar(model: model) }
                    }
                    ToolbarItem {
                        SettingsLink { Label("Settings", systemImage: "gearshape") }.help("Settings")
                    }
                }
        }
        .frame(minWidth: 850, minHeight: 540)
        .sheet(isPresented: $onboardingPresented) { OnboardingView(workspace: workspace) }
    }

    @ViewBuilder private var detail: some View {
        let current = destination ?? initialDestination
        if current == .portfolio {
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
        } else {
            ContentUnavailableView(current.rawValue, systemImage: current.symbol, description: Text("This view is not available in this build."))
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
