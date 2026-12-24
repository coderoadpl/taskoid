import SwiftUI
import TaskoidSync

struct TaskDetailView: View {
    let model: MacTasksModel
    let review: WorkspacePending?
    @State private(set) var baseline: WorkspaceTask
    @State private(set) var draft: TaskDetailDraft
    @State private var comment = ""
    @FocusState private var editingTitle: Bool

    init(model: MacTasksModel, task: WorkspaceTask, review: WorkspacePending?) {
        self.model = model
        self.review = review
        let baseline = review == nil ? model.task(task.id) ?? task : task
        _baseline = State(initialValue: baseline)
        var proposed = baseline
        review?.proposedEdit?.apply(to: &proposed, statuses: model.contents?.statuses ?? [])
        _draft = State(initialValue: TaskDetailDraft(proposed, workspaceZone: model.timezone))
    }

    var description: String { draft.description }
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
                Button("Done") { close() }.keyboardShortcut(.cancelAction).accessibilityIdentifier("task-close")
            }.padding(16)
            Divider()
            Form {
                if let current, review != nil || serverChanged { conflictSummary(current) }
                if pending { Text("A change to this task is waiting to sync.").foregroundStyle(.secondary) }
                if review == nil || review?.kind == .updateTask {
                    fields
                }
                if review == nil {
                    TaskSubtasksSection(model: model, task: model.task(baseline.id) ?? baseline, canLeave: !hasChanges && comment.isEmpty)
                    comments
                }
                WorkLogTimeline(model: model, taskID: baseline.id)
            }
            .formStyle(.grouped)
            .accessibilityIdentifier("task-form")
            Divider()
            HStack {
                if let error = model.actionError { Text(error).font(.callout).foregroundStyle(.red) }
                Spacer()
                if let current, review == nil || review?.kind != .updateTask {
                    Button(current.isClosed ? "Reopen" : "Complete") { toggle(current) }
                        .disabled(pending || waitingForServer || model.writing || !toggleMatches(current) || !canToggle(current))
                }
                if review == nil || review?.kind == .updateTask {
                    Button(review != nil || serverChanged ? "Apply my edit" : "Save edits") { save() }
                        .keyboardShortcut(.defaultAction)
                        .accessibilityIdentifier("task-save")
                        .disabled(pending || waitingForServer || model.writing || !hasChanges || !validFields)
                }
            }.padding(16)
        }
        .workspaceSheetSize(width: 620, height: 630)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("task-detail-sheet")
        .workspaceFocusOnAppear { editingTitle = review == nil }
        .onChange(of: pending) {
            if !pending, review == nil, !hasChanges, let current { resetFields(to: current) }
        }
    }

    private var fields: some View {
        Group {
            Section(review == nil ? "Fields" : "Your edit") {
                TextField("Title", text: $draft.title)
                    .focused($editingTitle)
                    .accessibilityIdentifier("task-title")
                if baseline.isDescriptionHidden {
                    LabeledContent("Description", value: Self.hiddenText)
                } else {
                    WorkspaceMultilineField(title: String(localized: "Description"), text: $draft.description)
                        .accessibilityIdentifier("task-description")
                }
                statusPicker
                Picker("Priority", selection: $draft.priority) {
                    ForEach(1...4, id: \.self) { Text(verbatim: "P\($0)").tag($0) }
                }
                TaskDueFields(draft: $draft.due)
                TaskDueFields(field: .deadline, draft: $draft.deadline)
                blockedFields
            }
            organization
        }
        .disabled(pending || waitingForServer)
    }

    private var statusPicker: some View {
        Picker("Status", selection: $draft.statusID) {
            let statuses = model.statuses(for: draft.projectID)
            if statuses.allSatisfy({ $0.id != draft.statusID }) {
                Text(draft.statusID == nil ? "Choose a status" : "Current status").tag(draft.statusID)
            }
            ForEach(statuses) { Text($0.name).tag(Optional($0.id)) }
        }
        .accessibilityIdentifier("task-status")
    }

    @ViewBuilder private var blockedFields: some View {
        Toggle("Blocked", isOn: $draft.blocked)
            .accessibilityIdentifier("task-blocked")
        if draft.blocked {
            if baseline.isBlockedReasonHidden {
                LabeledContent("Blocked reason", value: Self.hiddenText)
            } else {
                WorkspaceMultilineField(title: String(localized: "Blocked reason"), text: $draft.blockedReason)
                    .accessibilityIdentifier("task-blocked-reason")
                if !WorkspaceTaskEdit.isValidBlockedReason(draft.blockedReason) {
                    Text("Use at most \(WorkspaceTaskEdit.blockedReasonLimit) characters.").font(.caption).foregroundStyle(.red)
                }
            }
        }
    }

    private var organization: some View {
        Section("Organization") {
            Picker("Project", selection: projectSelection) {
                ForEach(model.movableProjects(including: draft.projectID), id: \.id) { Text($0.name).tag($0.id) }
            }
            .accessibilityIdentifier("task-project")
            if baseline.parentID != nil, draft.parentID == nil {
                if draft.projectID == baseline.projectID {
                    LabeledContent("Parent task", value: Self.none)
                } else {
                    Text("Moving this subtask to another project detaches it from its parent task.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            if let task = taskBlockingMove {
                Text("“\(task.title)” needs a “\(task.categoryTitle)” status, which the selected project does not have. Choose another project or change the status of that task first.")
                    .font(.caption).foregroundStyle(.red)
                    .accessibilityIdentifier("task-move-blocked")
            }
            let sections = model.sections(for: draft.projectID, including: draft.sectionID)
            if !sections.isEmpty || draft.sectionID != nil {
                Picker("Section", selection: $draft.sectionID) {
                    Text("No section").tag(String?.none)
                    ForEach(sections) { Text($0.name).tag(Optional($0.id)) }
                }
                .accessibilityIdentifier("task-section")
            }
            epicField
            labelsField
        }
    }

    @ViewBuilder private var epicField: some View {
        if baseline.parentID == nil {
            Picker("Epic", selection: $draft.epicID) {
                Text("No epic").tag(String?.none)
                ForEach(model.assignableEpics(including: draft.epicID)) { Text($0.name).tag(Optional($0.id)) }
            }
            .accessibilityIdentifier("task-epic")
        } else {
            LabeledContent("Epic") {
                VStack(alignment: .trailing) {
                    Text(epicSummary(baseline))
                    Text("Set on the parent task").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
    }

    private var labelsField: some View {
        LabeledContent("Labels") {
            Menu {
                ForEach(model.contents?.labels ?? []) { label in
                    Toggle(label.name, isOn: Binding(get: { draft.labelIDs.contains(label.id) }, set: { _ in draft.toggle(label: label.id) }))
                }
            } label: {
                Text(labelSummary(draft.labelIDs))
            }
            .workspaceMenuKeepsOpen()
            .disabled(model.contents?.labels.isEmpty != false)
            .accessibilityIdentifier("task-labels")
        }
    }

    private var projectSelection: Binding<String> {
        Binding(get: { draft.projectID }, set: { draft.select(project: $0, movedFrom: baseline, statuses: model.contents?.statuses ?? []) })
    }

    private var comments: some View {
        Section("Comments") {
            ForEach((model.contents?.comments ?? []).filter { $0.taskID == baseline.id }) { row in
                VStack(alignment: .leading) {
                    Text(row.body)
                    HStack(spacing: 8) {
                        if let date = row.createdAt { Text(date, format: .dateTime) }
                        switch row.delivery {
                        case .confirmed: EmptyView()
                        case .pending: Label("Pending sync", systemImage: "clock")
                        case .notSent: Label("Not sent, see Unsynced", systemImage: "exclamationmark.triangle")
                        }
                    }
                    .font(.caption).foregroundStyle(.secondary)
                }
                .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
            }
            HStack(alignment: .top, spacing: 12) {
                TextField("Add a comment", text: $comment, axis: .vertical)
                    .lineLimit(2...5)
                    .accessibilityIdentifier("task-comment")
                Button { postComment() } label: { Label("Post comment", systemImage: "arrow.up.circle.fill") }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.borderless)
                    .imageScale(.large)
                    .disabled(comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.writing)
            }
        }
    }

    private func conflictSummary(_ current: WorkspaceTask) -> some View {
        Section("Current server version") {
            Text(waitingForServer ? "Waiting to refresh this task. Your local edit is still saved in Unsynced." :
                    "Compare the server version with your edit. Only the fields you change will be submitted.")
                .foregroundStyle(.secondary)
            LabeledContent("Title", value: current.title)
            LabeledContent("Description", value: descriptionSummary(current))
            LabeledContent("Status", value: current.statusID.flatMap { model.statusByID[$0]?.name } ?? current.categoryTitle)
            LabeledContent("Priority", value: "P\(current.priority)")
            LabeledContent("Due", value: current.due?.display ?? Self.none)
            differingFields(from: current)
            if waitingForServer {
                Button("Refresh server version") { Task { await model.synchronize() } }.disabled(model.syncing)
            }
        }
    }

    @ViewBuilder private func differingFields(from current: WorkspaceTask) -> some View {
        let difference = draft.edit(from: current, statuses: model.contents?.statuses ?? [])
        if difference.deadline != .unchanged {
            LabeledContent("Deadline", value: current.deadline?.display ?? Self.none)
        }
        if difference.blocked != nil || difference.blockedReason != .unchanged {
            LabeledContent("Blocked", value: blockedSummary(current))
        }
        if difference.projectID != nil {
            LabeledContent("Project", value: model.projectName(current.projectID))
        }
        if difference.parentID != .unchanged {
            LabeledContent("Parent task", value: current.parentID.flatMap { model.serverTask($0)?.title } ?? Self.none)
        }
        if draft.sectionID != current.sectionID {
            LabeledContent("Section", value: sectionSummary(current))
        }
        if difference.epicID != .unchanged {
            LabeledContent("Epic", value: epicSummary(current))
        }
        if Set(draft.labelIDs) != Set(current.labelIDs) {
            LabeledContent("Labels", value: labelSummary(current.labelIDs))
        }
    }

    private static var hiddenText: String { String(localized: "Hidden because this project is sensitive") }
    private static var none: String { String(localized: "None") }

    private func descriptionSummary(_ task: WorkspaceTask) -> String {
        if task.isDescriptionHidden { return Self.hiddenText }
        return task.description.isEmpty ? Self.none : task.description
    }

    private func blockedSummary(_ task: WorkspaceTask) -> String {
        guard task.blocked else { return String(localized: "No") }
        return task.isBlockedReasonHidden ? Self.hiddenText : task.blockedReason ?? String(localized: "Yes")
    }

    private func sectionSummary(_ task: WorkspaceTask) -> String {
        model.sections(for: task.projectID, including: task.sectionID).first { $0.id == task.sectionID }?.name ?? String(localized: "No section")
    }

    private func epicSummary(_ task: WorkspaceTask) -> String {
        model.assignableEpics(including: task.epicID).first { $0.id == task.epicID }?.name ?? String(localized: "No epic")
    }

    private func labelSummary(_ ids: [String]) -> String {
        let names = model.labelNames(ids)
        return names.isEmpty ? String(localized: "No labels") : names.formatted(.list(type: .and, width: .narrow))
    }

    private var edit: WorkspaceTaskEdit { draft.edit(from: baseline, statuses: model.contents?.statuses ?? []) }
    private var hasChanges: Bool { !edit.isEmpty }

    private var validFields: Bool {
        guard let current, let contents = model.contents else { return false }
        return draft.isValid(from: baseline, applyingTo: current, descendants: model.descendants(of: baseline.id),
                             statuses: contents.statuses, sections: contents.sections,
                             canComplete: !model.hasOpenSubtasks(baseline.id))
    }

    private var taskBlockingMove: WorkspaceTask? {
        guard let current, let contents = model.contents else { return nil }
        return draft.taskBlockingMove(from: baseline, applyingTo: current, descendants: model.descendants(of: baseline.id),
                                      statuses: contents.statuses)
    }

    private func canToggle(_ task: WorkspaceTask) -> Bool { task.isClosed || !model.hasOpenSubtasks(task.id) }

    private func toggleMatches(_ task: WorkspaceTask) -> Bool {
        review == nil || review?.kind == (task.isClosed ? .reopenTask : .completeTask)
    }

    private func resetFields(to task: WorkspaceTask) {
        baseline = task
        draft = TaskDetailDraft(task, workspaceZone: model.timezone)
    }

    private func save() {
        guard let current, !waitingForServer else { return }
        let change = edit
        Task {
            if await model.saveTaskEdit(current, change: change, replacing: review) { close() }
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
