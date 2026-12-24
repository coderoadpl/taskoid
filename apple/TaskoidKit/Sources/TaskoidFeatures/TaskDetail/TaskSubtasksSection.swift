import SwiftUI
import TaskoidSync

struct TaskSubtasksSection: View {
    let model: MacTasksModel
    let task: WorkspaceTask
    let canLeave: Bool
    @State private var newTitle = ""

    private var subtasks: [WorkspaceTask] { model.subtasks(of: task.id) }
    private var unsent: [WorkspaceUnsentTask] { model.unsentSubtasks(of: task.id) }
    private var canAdd: Bool { model.canAddSubtask(to: task.id) }

    var body: some View {
        if let parent = task.parentID.flatMap({ model.task($0) }) {
            Section("Parent task") {
                Button(parent.title) { model.inspect(parent.id) }
                    .disabled(!canLeave)
                    .accessibilityIdentifier("task-parent")
            }
        }
        if canAdd || !subtasks.isEmpty || !unsent.isEmpty {
            Section {
                ForEach(subtasks) { row($0) }
                ForEach(unsent) { UnsentTaskButton(model: model, task: $0).disabled(!canLeave) }
                if canAdd { addField }
            } header: {
                HStack {
                    Text("Subtasks")
                    Spacer()
                    if !subtasks.isEmpty {
                        Text(verbatim: "\(subtasks.count(where: \.isClosed))/\(subtasks.count + unsent.count)")
                            .monospacedDigit()
                            .accessibilityIdentifier("subtask-progress")
                    }
                }
            } footer: {
                if !task.isClosed, model.hasOpenSubtasks(task.id) {
                    Text("Finish the open subtasks before completing this task.")
                }
            }
        }
    }

    private func row(_ subtask: WorkspaceTask) -> some View {
        HStack(spacing: 10) {
            Button { model.toggle(subtask.id) } label: {
                Label(subtask.isClosed ? "Reopen" : "Complete", systemImage: subtask.isClosed ? "checkmark.circle.fill" : "circle")
                    .labelStyle(.iconOnly)
                    .foregroundStyle(subtask.isClosed ? Color.accentColor : .secondary)
            }
            .buttonStyle(.borderless)
            .disabled(subtask.pending || model.writing)
            .accessibilityIdentifier("subtask-toggle-\(subtask.id)")
            Button { model.inspect(subtask.id) } label: {
                HStack {
                    Text(subtask.title).strikethrough(subtask.isClosed).lineLimit(2)
                    Spacer(minLength: 0)
                    if subtask.pending {
                        Image(systemName: "clock").foregroundStyle(.secondary).accessibilityLabel("Pending sync")
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canLeave)
            .accessibilityIdentifier("subtask-\(subtask.id)")
        }
    }

    private var addField: some View {
        HStack(spacing: 12) {
            TextField("Add a subtask", text: $newTitle)
                .onSubmit(add)
                .accessibilityIdentifier("subtask-title")
            Button(action: add) { Label("Add subtask", systemImage: "plus.circle.fill") }
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
                .imageScale(.large)
                .disabled(!canSubmit)
                .accessibilityIdentifier("subtask-add")
        }
    }

    private var canSubmit: Bool {
        !newTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && newTitle.utf16.count <= 500 && !model.writing
    }

    private func add() {
        guard canSubmit else { return }
        let title = newTitle
        Task {
            if await model.addSubtask(to: task.id, title: title), newTitle == title { newTitle = "" }
        }
    }
}
