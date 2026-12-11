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
        return env["TASKOID_MAC_TEST_HOST"] == "1" || env["XCTestConfigurationFilePath"] != nil
    }

    let workspace = MacWorkspaceModel(defaults: MacQuickAddShortcut.isHostedTest
        ? UserDefaults(suiteName: "taskoid.test.\(UUID())") ?? .standard : .standard)
    private(set) var binding: HotKeyBinding = MacQuickAddShortcut.isHostedTest ? .quickAdd : .load()
    private(set) var error: String?
    private let hotKey = CarbonHotKey()
    private var panel: NSPanel?

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard !Self.isHostedTest else { return }
        register(binding)
    }

    func applicationWillTerminate(_ notification: Notification) { hotKey.unbind() }

    func update(_ candidate: HotKeyBinding) {
        guard register(candidate) else { return }
        do {
            try candidate.save()
            binding = candidate
        } catch {
            self.error = "The shortcut could not be saved."
        }
    }

    func dismissPanel() { panel?.orderOut(nil) }

    @discardableResult
    private func register(_ candidate: HotKeyBinding) -> Bool {
        do {
            try hotKey.bind(candidate) { [weak self] in self?.showPanel() }
            error = nil
            return true
        } catch {
            self.error = "\(candidate.displayName) is unavailable. Try a different shortcut."
            return false
        }
    }

    private func showPanel() {
        let panel = panel ?? makePanel()
        self.panel = panel
        panel.contentViewController = NSHostingController(rootView:
            ScrollView {
                MacQuickAddContent(workspace: workspace)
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

    var body: some View {
        if let model = workspace.quickAdd {
            QuickAddView(model: model).id(ObjectIdentifier(model))
        } else {
            VStack(alignment: .leading, spacing: 10) {
                Label("Quick Add", systemImage: "plus.circle.fill").font(.headline)
                Text("Connect to a Taskoid workspace to save captures.").foregroundStyle(.secondary)
                SettingsLink { Text("Open Settings") }
            }
            .padding(16)
        }
    }
}
