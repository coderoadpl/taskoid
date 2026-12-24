import SwiftUI
import TaskoidSystem

struct MacQuickAddSettings: View {
    let shortcut: MacQuickAddShortcut
    @State private var draft: HotKeyBinding

    init(shortcut: MacQuickAddShortcut) {
        self.shortcut = shortcut
        _draft = State(initialValue: shortcut.binding)
    }

    var body: some View {
        Section("Quick Add shortcut") {
            LabeledContent("Current shortcut", value: shortcut.binding.displayName)
            Picker("Key", selection: $draft.key) {
                ForEach(HotKeyBinding.Key.allCases, id: \.self) { Text(verbatim: $0.title).tag($0) }
            }
            HStack {
                ForEach(HotKeyBinding.Modifier.allCases, id: \.self) { modifier in
                    Toggle(modifier.rawValue, isOn: Binding {
                        draft.modifiers.contains(modifier)
                    } set: { enabled in
                        if enabled { draft.modifiers.insert(modifier) } else { draft.modifiers.remove(modifier) }
                    })
                }
            }
            HStack {
                Button("Use \(draft.displayName)") { shortcut.update(draft) }.disabled(!draft.isValid)
                Button("Use default") {
                    draft = .quickAdd
                    shortcut.update(draft)
                }
            }
            if let error = shortcut.error { Label(error, systemImage: "exclamationmark.triangle").font(.callout) }
        }
    }
}
