import AppKit
import Observation
import SwiftUI
import TaskoidFeatures
import TaskoidSystem

@MainActor
@Observable
final class MacQuickAddShortcut: NSObject, NSApplicationDelegate {
    static var isHostedTest: Bool {
        let env = ProcessInfo.processInfo.environment
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--workspace-ui-test") { return true }
        #endif
        return env["TASKOID_MAC_TEST_HOST"] == "1" || env["XCTestConfigurationFilePath"] != nil
    }

    private enum ShortcutError: Error { case persistence }

    let workspace: MacWorkspaceModel
    private(set) var binding: HotKeyBinding
    private(set) var error: String?
    private let defaults: UserDefaults
    private let testSuite: String?
    private let hotKey = CarbonHotKey()
    private var panel: NSPanel?
    private var notificationDelegate: MacNotificationDelegate?
    private var syncTriggers: MacSyncTriggers?
    var openWorkspaceWindow: (() -> Void)?

    override init() {
        testSuite = Self.isHostedTest ? "taskoid.test.\(UUID())" : nil
        defaults = testSuite.flatMap(UserDefaults.init(suiteName:)) ?? .standard
        workspace = Self.makeWorkspace(defaults: defaults)
        binding = Self.isHostedTest ? .quickAdd : .load(from: defaults)
        super.init()
    }

    private static func makeWorkspace(defaults: UserDefaults) -> MacWorkspaceModel {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--workspace-ui-test") {
            do {
                return try MacWorkspaceModel.uiTestFixture(environment: ProcessInfo.processInfo.environment, defaults: defaults)
            } catch {
                preconditionFailure("Invalid workspace UI test fixture: \(error)")
            }
        }
        #endif
        let group = Bundle.main.object(forInfoDictionaryKey: "TaskoidAppGroup") as? String
        guard !isHostedTest else { return MacWorkspaceModel(defaults: defaults) }
        guard let group, !group.isEmpty else { return MacWorkspaceModel(defaults: defaults, localReminders: true) }
        let reloadGate = TaskoidWidgetReloadGate(appGroup: group)
        Task { await reloadGate.reloadIfChanged() }
        return MacWorkspaceModel(defaults: defaults, appGroup: group, localReminders: true,
                                 widgetsInvalidated: { await reloadGate.forceReloadAll() },
                                 widgetsChanged: { await reloadGate.reloadIfChanged() })
    }

    isolated deinit { removeTestDefaults() }

    func applicationWillFinishLaunching(_ notification: Notification) {
        if !Self.isHostedTest {
            registerQuickCaptureIntent { [weak self] url in
                guard let self else { return nil }
                NSApp.activate()
                openWorkspaceWindow?()
                return workspace.receiveDeepLink(url, formPresented: workspace.portfolio == nil && workspace.linkedCapture != nil)
            }
        }
        let delegate = MacNotificationDelegate { [weak self] response in
            guard let self else { return }
            await workspace.receiveReminderResponse(response) {
                NSApp.activate()
                self.openWorkspaceWindow?()
            }
        }
        notificationDelegate = delegate
        delegate.install(isHostedTest: Self.isHostedTest)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let triggers = MacSyncTriggers(workspace: workspace)
        triggers.start()
        syncTriggers = triggers
        guard !Self.isHostedTest else { return }
        workspace.setQuickAddForegroundActive(true)
        register(binding)
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        syncTriggers?.didBecomeActive()
    }

    func applicationWillTerminate(_ notification: Notification) {
        syncTriggers?.stop()
        hotKey.unbind()
        removeTestDefaults()
    }

    func update(_ candidate: HotKeyBinding) {
        register(candidate, persisting: {
            do { try candidate.save(to: defaults) } catch { throw ShortcutError.persistence }
        })
    }

    func dismissPanel() { panel?.orderOut(nil) }

    private func removeTestDefaults() {
        if let testSuite { defaults.removePersistentDomain(forName: testSuite) }
    }

    private func register(_ candidate: HotKeyBinding, persisting persist: () throws -> Void = {}) {
        do {
            try hotKey.bind(candidate, persisting: persist) { [weak self] in self?.showPanel() }
            binding = candidate
            error = nil
        } catch ShortcutError.persistence {
            error = String(localized: "The shortcut could not be saved.")
        } catch {
            self.error = String(localized: "\(candidate.displayName) is unavailable. Try a different shortcut.")
        }
    }

    private func showPanel() {
        let panel = panel ?? makePanel()
        self.panel = panel
        panel.contentViewController = NSHostingController(rootView:
            ScrollView {
                MacQuickAddContent(workspace: workspace, shortcutError: { [weak self] in self?.error },
                                   dismissPanel: { [weak self] in self?.dismissPanel() })
                    .onExitCommand { [weak self] in self?.dismissPanel() }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(width: 440, height: 330, alignment: .top)
        )
        if !panel.isVisible {
            let pointer = NSEvent.mouseLocation
            if let screen = NSScreen.screens.first(where: { $0.frame.contains(pointer) }) {
                panel.setFrameOrigin(NSPoint(x: screen.visibleFrame.midX - panel.frame.width / 2,
                                             y: screen.visibleFrame.midY - panel.frame.height / 2))
            } else {
                panel.center()
            }
        }
        panel.makeKeyAndOrderFront(nil)
    }

    private func makePanel() -> NSPanel {
        let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 440, height: 330),
                            styleMask: [.titled, .closable, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.title = "Taskoid"
        panel.isFloatingPanel = true
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        return panel
    }
}

struct MacQuickAddContent: View {
    let workspace: MacWorkspaceModel
    let shortcutError: () -> String?
    let dismissPanel: () -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openSettings) private var openSettings

    var body: some View {
        let error = shortcutError()
        VStack(alignment: .leading, spacing: 0) {
            if let model = workspace.quickAdd {
                quickAddView(for: model)
                    .id(ObjectIdentifier(model))
            } else {
                VStack(alignment: .leading, spacing: 10) {
                    Label("Quick Add", systemImage: "plus.circle.fill").font(.headline)
                    Text("Connect to a Taskoid workspace to save captures.").foregroundStyle(.secondary)
                    if error == nil { settingsButton }
                }
                .padding(16)
            }
            if let error {
                VStack(alignment: .leading, spacing: 6) {
                    Label(error, systemImage: "exclamationmark.triangle").font(.callout)
                    settingsButton
                }
                .padding(16)
            }
        }
        .frame(width: 440, alignment: .leading)
    }

    func quickAddView(for model: QuickAddModel) -> QuickAddView {
        QuickAddView(model: model, close: {
            dismissPanel()
            dismiss()
        }, didSave: { Task { await workspace.captureSaved() } })
    }

    private var settingsButton: some View {
        Button("Open Settings") {
            NSApp.activate()
            dismissPanel()
            openSettings()
        }
    }
}
