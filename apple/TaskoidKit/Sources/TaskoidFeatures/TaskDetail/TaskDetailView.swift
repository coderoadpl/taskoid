import SwiftUI
import TaskoidSync

struct TaskDetailView: View {
    let model: MacTasksModel
    let review: WorkspacePending?
    @State private var baseline: WorkspaceTask
    @State private var title: String
    @State private var statusID: String?
    @State private var priority: Int
    @State private var due: TaskDueDraft
    @State private var comment = ""
    @FocusState private var editingTitle: Bool

    init(model: MacTasksModel, task: WorkspaceTask, review: WorkspacePending?) {
        self.model = model
        self.review = review
        _baseline = State(initialValue: task)
        var draft = task
        review?.proposedEdit?.apply(to: &draft, statuses: model.statuses(for: task.projectID))
        _title = State(initialValue: draft.title)
        _statusID = State(initialValue: draft.statusID)
        _priority = State(initialValue: draft.priority)
        _due = State(initialValue: TaskDueDraft(draft.due, workspaceZone: model.timezone))
    }

    private var current: WorkspaceTask? { model.serverTask(baseline.id) }
    private var pending: Bool { model.task(baseline.id)?.pending ?? true }
    private var serverChanged: Bool { current?.etag != baseline.etag }
    private var waitingForServer: Bool { review != nil && review?.rejectedETag == current?.etag }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                VStack(alignment: .leading) {
                    Text(baseline.ref).font(.caption.monospaced()).foregroundStyle(.secondary)
                    Text(review == nil ? "Task details" : "Review server version").font(.title2.bold())
                }
                Spacer()
                Button("Done") { close() }.keyboardShortcut(.cancelAction)
            }.padding(16)
            Divider()
            Form {
                if let current, review != nil || serverChanged { conflictSummary(current) }
                if pending { Text("A change to this task is waiting to sync.").foregroundStyle(.secondary) }
                if review == nil || review?.kind == .updateTask {
                    fields
                }
                if review == nil { comments }
                WorkLogTimeline(model: model, taskID: baseline.id)
            }
            .formStyle(.grouped)
            Divider()
            HStack {
                if let error = model.actionError { Text(error).font(.callout).foregroundStyle(.red) }
                Spacer()
                if let current, review == nil || review?.kind != .updateTask {
                    Button(current.isClosed ? "Reopen" : "Complete") { toggle(current) }
                        .disabled(pending || waitingForServer || model.writing || !toggleMatches(current))
                }
                if review == nil || review?.kind == .updateTask {
                    Button(review != nil || serverChanged ? "Apply my edit" : "Save edits") { save() }
                        .keyboardShortcut(.defaultAction)
                        .disabled(pending || waitingForServer || model.writing || !hasChanges || !validFields)
                }
            }.padding(16)
        }
        .workspaceSheetSize(width: 620, height: 630)
        .accessibilityIdentifier("task-detail-sheet")
        .workspaceFocusOnAppear { editingTitle = review == nil }
    }

    private var fields: some View {
        Section(review == nil ? "Fields" : "Your edit") {
            TextField("Title", text: $title)
                .focused($editingTitle)
                .accessibilityIdentifier("task-title")
            Picker("Status", selection: $statusID) {
                let statuses = model.statuses(for: baseline.projectID)
                if statuses.allSatisfy({ $0.id != statusID }) {
                    Text("Current status").tag(statusID)
                }
                ForEach(statuses) { Text($0.name).tag(Optional($0.id)) }
            }
            Picker("Priority", selection: $priority) {
                ForEach(1...4, id: \.self) { Text("P\($0)").tag($0) }
            }
            TaskDueFields(draft: $due)
        }
        .disabled(pending || waitingForServer)
    }

    private var comments: some View {
        Section("Comments") {
            ForEach((model.contents?.comments ?? []).filter { $0.taskID == baseline.id }) { row in
                VStack(alignment: .leading) {
                    Text(row.body)
                    if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(row.createdAt) {
                        Text(date, format: .dateTime).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            TextField("Add a comment", text: $comment, axis: .vertical)
                .lineLimit(2...5)
                .accessibilityIdentifier("task-comment")
            Button("Post comment") { postComment() }
                .disabled(comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.writing)
        }
    }

    private func conflictSummary(_ current: WorkspaceTask) -> some View {
        Section("Current server version") {
            Text(waitingForServer ? "Waiting to refresh this task. Your local edit is still saved in Unsynced." :
                    "Compare the server version with your edit. Only the fields you change will be submitted.")
                .foregroundStyle(.secondary)
            LabeledContent("Title", value: current.title)
            LabeledContent("Status", value: current.statusID.flatMap { model.statusByID[$0]?.name } ?? current.category.capitalized)
            LabeledContent("Priority", value: "P\(current.priority)")
            LabeledContent("Due", value: current.due?.display ?? "None")
            if waitingForServer {
                Button("Refresh server version") { Task { await model.synchronize() } }.disabled(model.syncing)
            }
        }
    }

    private var hasChanges: Bool {
        title != baseline.title || statusID != baseline.statusID || priority != baseline.priority || due.due != baseline.due
    }

    private var validFields: Bool {
        !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && title.utf16.count <= 500 &&
        (statusID == baseline.statusID || model.statuses(for: baseline.projectID).contains { $0.id == statusID })
    }

    private func toggleMatches(_ task: WorkspaceTask) -> Bool {
        review == nil || review?.kind == (task.isClosed ? .reopenTask : .completeTask)
    }

    private func save() {
        guard let current, !waitingForServer else { return }
        let edit = WorkspaceTaskEdit(title: title == baseline.title ? nil : title,
                                     statusID: statusID == baseline.statusID ? nil : statusID,
                                     priority: priority == baseline.priority ? nil : priority,
                                     due: due.due == baseline.due ? .unchanged : .change(due.due))
        Task {
            if await model.saveTaskEdit(current, change: edit, replacing: review) { close() }
        }
    }

    private func toggle(_ current: WorkspaceTask) {
        Task {
            if await model.mutate({ try await model.repository.toggle(current, replacing: review) }) { close() }
        }
    }

    private func postComment() {
        guard let current else { return }
        let body = comment
        Task {
            if await model.mutate({ try await model.repository.comment(current, body: body) }), comment == body { comment = "" }
        }
    }

    private func close() { model.sheet = review == nil ? nil : .unsynced }
}
