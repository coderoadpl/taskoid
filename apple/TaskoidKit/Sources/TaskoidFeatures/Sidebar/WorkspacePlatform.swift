import SwiftUI
import TaskoidSync
import TaskoidSystem

extension View {
    func workspaceFocusOnAppear(_ action: @escaping () -> Void) -> some View {
        #if os(macOS)
        onAppear(perform: action)
        #else
        self
        #endif
    }

    func workspaceExitCommand(_ action: @escaping () -> Void) -> some View {
        #if os(macOS)
        onExitCommand(perform: action)
        #else
        self
        #endif
    }

    func workspaceTaskToolbar(model: MacTasksModel) -> some View {
        #if os(macOS)
        toolbar {
            ToolbarItemGroup {
                Button { model.dispatch(.quickAdd) } label: { Label("Quick add", systemImage: "plus") }
                    .disabled(model.contents?.accessRevoked == true)
                Button { Task { await model.synchronize() } } label: { Label("Sync workspace", systemImage: "arrow.clockwise") }
                    .disabled(model.syncing)
            }
        }
        #else
        self
        #endif
    }

    func workspaceSheetSize(width: CGFloat, height: CGFloat? = nil) -> some View {
        #if os(macOS)
        frame(width: width, height: height)
        #else
        frame(maxWidth: .infinity, maxHeight: height == nil ? nil : .infinity)
        #endif
    }
}

struct WorkspaceMultilineField: View {
    let title: String
    @Binding var text: String

    var body: some View {
        #if os(macOS)
        LabeledContent(title) {
            TextEditor(text: $text)
                .font(.body)
                .frame(minHeight: 72, maxHeight: 180)
                .accessibilityLabel(title)
        }
        #else
        TextField(title, text: $text, axis: .vertical).lineLimit(3...12)
        #endif
    }
}

@MainActor
func workspaceWorkLogActions(openURL: OpenURLAction, rejected: @escaping () -> Void) -> WorkLogActions {
    #if os(macOS)
    .init(links: WorkspaceLinkOpener(), pasteboard: SystemPasteboardWriter())
    #else
    .init(links: SwiftUILinkOpener(action: openURL, rejected: rejected), pasteboard: SystemPasteboardWriter())
    #endif
}

@MainActor
struct SwiftUILinkOpener: LinkOpener {
    let action: OpenURLAction
    let rejected: () -> Void

    func open(_ url: URL) -> Bool {
        action(url) { accepted in
            if !accepted { rejected() }
        }
        return true
    }
}

struct WorkspaceTaskListRows: View {
    @Bindable var model: MacTasksModel
    let rawInboxItems: [WorkspacePending]

    var body: some View {
        #if os(macOS)
        ScrollViewReader { reader in
            List(selection: $model.selectedTaskID) { sections }
                .onChange(of: model.selectedTaskID) { _, selected in
                    if let selected { reader.scrollTo(selected) }
                }
        }
        #else
        List { sections }
            .scrollDismissesKeyboard(.interactively)
        #endif
    }

    private var sections: some View {
        Group {
            ForEach(model.taskGroups) { group in
                Section(group.title) { ForEach(group.tasks) { row($0) } }
            }
            if !rawInboxItems.isEmpty {
                Section("Unparsed quick adds") {
                    ForEach(rawInboxItems) { item in
                        Button { model.dispatch(.unsynced) } label: {
                            Label(item.rawText ?? "Quick add", systemImage: "clock")
                        }.buttonStyle(.plain)
                    }
                }
            }
        }
    }

    @ViewBuilder private func row(_ task: WorkspaceTask) -> some View {
        let label = WorkspaceTaskRow(task: task, status: task.statusID.flatMap { model.statusByID[$0]?.name })
        #if os(macOS)
        label.tag(task.id).id(task.id)
            .onTapGesture(count: 2) { model.inspect(task.id) }
            .contextMenu { TaskRowActions(model: model, task: task) }
        #else
        Button { model.inspect(task.id) } label: { label }
            .buttonStyle(.plain)
            .accessibilityIdentifier("task-\(task.id)")
            .contextMenu { TaskRowActions(model: model, task: task) }
            .swipeActions(edge: .leading, allowsFullSwipe: false) {
                Button { model.toggle(task.id) } label: {
                    Label(task.isClosed ? "Reopen" : "Complete", systemImage: task.isClosed ? "arrow.uturn.backward" : "checkmark")
                }
                .tint(task.isClosed ? .blue : .green)
                .disabled(task.pending || model.writing)
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                Button { model.schedule(task.id) } label: { Label("Schedule", systemImage: "calendar") }
                    .tint(.indigo)
                    .disabled(task.pending || model.writing)
            }
        #endif
    }
}
