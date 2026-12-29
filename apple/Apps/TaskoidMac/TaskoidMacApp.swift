import SwiftUI
import TaskoidFeatures

@main
struct TaskoidMacApp: App {
    @NSApplicationDelegateAdaptor private var quickAddShortcut: MacQuickAddShortcut
    @Environment(\.openWindow) private var openWindow

    var body: some Scene {
        Window("Taskoid", id: "portfolio") {
            MacRootView(workspace: quickAddShortcut.workspace)
                .onAppear { quickAddShortcut.openWorkspaceWindow = { [openWindow] in openWindow(id: "portfolio") } }
                .handlesExternalEvents(preferring: ["*"], allowing: ["*"])
        }
        .handlesExternalEvents(matching: ["*"])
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
    @State private var onboardingPresented: Bool

    init(workspace: MacWorkspaceModel) {
        self.workspace = workspace
        _onboardingPresented = State(initialValue: workspace.requiresOnboarding)
    }

    init(defaults: UserDefaults) {
        self.init(workspace: MacWorkspaceModel(defaults: defaults))
    }

    var requiresOnboarding: Bool { workspace.requiresOnboarding }

    var body: some View {
        Group {
            if let tasks = workspace.tasks {
                split.modifier(WorkspaceSheets(model: tasks, workspace: workspace))
                    .focusedSceneValue(\.workspaceCommands, modalPresented ? nil : tasks)
                    .background(WorkspaceKeyMonitor(model: tasks, blocked: modalPresented))
            } else {
                split
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if let tasks = workspace.tasks {
                WorkspaceAccessNotice(tasks: tasks, retry: {
                    guard !workspace.signOutInProgress else { return }
                    await tasks.retryAccessConfirmation()
                    guard workspace.tasks === tasks, !workspace.signOutInProgress else { return }
                    workspace.portfolio?.refresh()
                }) {
                    guard !workspace.signOutInProgress else { return }
                    workspace.prepareOnboarding()
                    onboardingPresented = true
                }
            }
        }
        .frame(minWidth: 850, minHeight: 540)
        .sheet(isPresented: Binding(get: { auxiliaryPresented }, set: { shown in
            if !shown {
                workspace.dismissLinkedCapture()
                onboardingPresented = false
            }
        })) {
            Group {
                if let capture = workspace.linkedCapture {
                    LinkedQuickAddView(workspace: workspace, capture: capture).id(capture.id)
                } else {
                    OnboardingView(workspace: workspace)
                }
            }
            .overlay(alignment: .topTrailing) { DeepLinkNoticeView(router: workspace.deepLinkRouter) }
        }
        .overlay(alignment: .topTrailing) {
            if !modalPresented { DeepLinkNoticeView(router: workspace.deepLinkRouter) }
        }
        .onChange(of: onboardingPresented) { _, presented in
            if !presented { workspace.endOnboarding() }
        }
        .onOpenURL { url in _ = receiveURL(url) }
        .task(id: workspace.deepLinkRouter.notice?.id) {
            if let notice = workspace.deepLinkRouter.notice {
                do {
                    try await Task.sleep(for: .seconds(6))
                    workspace.deepLinkRouter.dismiss(notice)
                } catch { return }
            }
        }
    }

    @MainActor func receiveURL(_ url: URL) -> Task<Void, Never>? {
        workspace.receiveDeepLink(url, formPresented: onboardingPresented)
    }

    private var auxiliaryPresented: Bool { onboardingPresented || (workspace.tasks == nil && workspace.linkedCapture != nil) }

    private var modalPresented: Bool { auxiliaryPresented || workspace.linkedCapture != nil || workspace.tasks?.showsSheet == true }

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
            WorkspaceTaskScreen(model: tasks, openEpic: workspace.showEpic)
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
                WorkspaceConnectPlaceholder(workspace: workspace, prompt: "Pin a workspace to open its portfolio timeline.") {
                    workspace.prepareOnboarding()
                    onboardingPresented = true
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
    @Bindable var workspace: MacWorkspaceModel
    let shortcut: MacQuickAddShortcut

    var body: some View {
        Form {
            Section("Tailscale connection") {
                LabeledContent("Server", value: workspace.originAddress ?? String(localized: "Not configured"))
                LabeledContent("Workspace", value: workspace.workspaceName ?? String(localized: "Not selected"))
                if let slug = workspace.workspaceSlug { LabeledContent("Workspace slug", value: slug) }
                Button(workspace.portfolio == nil ? "Connect to workspace…" : "Change connection…") {
                    workspace.prepareOnboarding()
                    workspace.connectionSettingsPresented = true
                }
                .disabled(workspace.signOutInProgress)
                if let message = workspace.startupError {
                    Label(message, systemImage: "exclamationmark.circle").foregroundStyle(.orange)
                }
            }
            SignOutSection(workspace: workspace) { await workspace.disconnect() }
            MacQuickAddSettings(shortcut: shortcut)
        }
        .formStyle(.grouped)
        .frame(width: 480)
        .sheet(isPresented: $workspace.connectionSettingsPresented) {
            OnboardingView(workspace: workspace)
                .overlay(alignment: .topTrailing) { DeepLinkNoticeView(router: workspace.deepLinkRouter) }
        }
    }
}
