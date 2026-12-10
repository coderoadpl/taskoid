import AppKit
import SwiftUI
import TaskoidFeatures

extension FocusedValues {
    @Entry var workspaceCommands: MacTasksModel?
}

struct WorkspaceCommands: Commands {
    @FocusedValue(\.workspaceCommands) private var model

    var body: some Commands {
        CommandMenu("Workspace") {
            Button("Command Palette…") { model?.dispatch(.palette) }
                .keyboardShortcut("k", modifiers: .command)
                .disabled(model == nil || model?.showsSheet == true)
            Button("Quick Add…") { model?.dispatch(.quickAdd) }
                .disabled(model == nil || model?.showsSheet == true)
            Button("Unsynced Changes…") { model?.dispatch(.unsynced) }
                .disabled(model == nil || model?.showsSheet == true)
            Divider()
            ForEach(WorkspaceDestination.primary, id: \.self) { destination in
                Button("Go to \(destination.title)") { model?.dispatch(.navigate(destination)) }
                    .disabled(model == nil || model?.showsSheet == true)
            }
        }
    }
}

@MainActor
struct MacShortcutInput {
    private var shortcuts = WorkspaceShortcuts()

    mutating func route(_ event: NSEvent, firstResponder: NSResponder?, blocked: Bool) -> (WorkspaceAction?, consumed: Bool) {
        let flags = event.modifierFlags.intersection([.command, .control, .option, .shift, .function])
        let key = event.charactersIgnoringModifiers ?? ""
        let typing = firstResponder is NSTextInputClient || firstResponder is NSTextField
        if blocked || (event.isARepeat && key != "j" && key != "k") {
            shortcuts.reset()
            return (nil, false)
        }
        return shortcuts.route(key, at: event.timestamp, typing: typing, modified: !flags.isEmpty)
    }
}

struct WorkspaceKeyMonitor: NSViewRepresentable {
    let model: MacTasksModel
    let blocked: Bool

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        let coordinator = context.coordinator
        coordinator.monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak view, weak coordinator] event in
            let consumed = MainActor.assumeIsolated {
                guard let window = view?.window, event.window === window, window.attachedSheet == nil,
                      let coordinator, let model = coordinator.model else { return false }
                let (action, consumed) = coordinator.input.route(event, firstResponder: window.firstResponder,
                                                                blocked: coordinator.blocked || model.showsSheet)
                if let action { return model.dispatch(action) }
                return consumed
            }
            return consumed ? nil : event
        }
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        context.coordinator.model = model
        context.coordinator.blocked = blocked
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    static func dismantleNSView(_ nsView: NSView, coordinator: Coordinator) {
        if let monitor = coordinator.monitor { NSEvent.removeMonitor(monitor) }
    }

    @MainActor
    final class Coordinator {
        var monitor: Any?
        weak var model: MacTasksModel?
        var blocked = false
        var input = MacShortcutInput()
    }
}
