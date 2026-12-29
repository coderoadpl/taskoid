import SwiftUI
import TaskoidSystem
import TaskoidSync

struct UnsyncedView: View {
    let model: MacTasksModel
    @State private var discard: WorkspacePending?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Unsynced changes").font(.title2.bold())
                Spacer()
                Button("Done") { model.sheet = nil }.keyboardShortcut(.cancelAction)
            }
            if model.pendings.isEmpty {
                ContentUnavailableView("Everything is synced", systemImage: "checkmark.circle")
            } else {
                List {
                    section("Needs attention", model.pendings.filter { !$0.isRetryable })
                    section("Pending", model.pendings.filter(\.isRetryable))
                }
                .listStyle(.inset)
            }
            if let error = model.actionError ?? model.connectionMessage {
                Text(error).font(.callout).foregroundStyle(.secondary)
            }
        }
        .padding(16)
        .workspaceSheetSize(width: 580, height: 410)
        .accessibilityIdentifier("unsynced-sheet")
        .confirmationDialog("Discard this local change?", isPresented: .init(get: { discard != nil }, set: { if !$0 { discard = nil } }),
                            titleVisibility: .visible, presenting: discard) { item in
            Button("Discard change", role: .destructive) {
                Task { await model.mutate(sync: false) { try await model.repository.discard(item) } }
            }
        } message: { item in
            Text(item.isRetryable ? "Discarding stops future retries. It does not undo a change already received by the server." :
                    "The local edit will be removed. The server version will not change.")
        }
    }

    @ViewBuilder private func section(_ title: LocalizedStringKey, _ items: [WorkspacePending]) -> some View {
        if !items.isEmpty {
            Section(title) {
                ForEach(items) { item in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(item.label).font(.headline)
                        if let task = item.taskID.flatMap({ model.serverTask($0) }) {
                            Text(verbatim: "\(task.ref) · \(task.title)").lineLimit(2)
                        } else if model.contents?.accessRevoked != true, let text = item.rawText ?? item.createdTitle ?? model.contents?.subject(of: item) {
                            Text(verbatim: text).lineLimit(2)
                        }
                        Text(item.reason).font(.callout).foregroundStyle(.secondary)
                        ViewThatFits(in: .horizontal) {
                            HStack { rowActions(item) }
                            VStack(alignment: .leading) { rowActions(item) }
                        }
                    }
                    .padding(.vertical, 6)
                    .accessibilityIdentifier("unsynced-\(item.state.rawValue)")
                }
            }
        }
    }

    @ViewBuilder private func rowActions(_ item: WorkspacePending) -> some View {
        Group {
            if item.canRetryUnsent, model.contents?.accessRevoked == false {
                Button("Retry") { Task { await model.mutate { try await model.repository.retry(item) } } }
                    .disabled(model.writing || model.syncing)
            } else if item.isRetryable {
                Button("Retry") { Task { await model.synchronize() } }.disabled(model.syncing)
            }
            if item.canEditCapture, model.contents?.accessRevoked == false {
                Button("Fix quick add") { model.sheet = .quickAdd(item) }
                Button("Save as plain Inbox title") {
                    guard let text = item.rawText else { return }
                    Task { await model.mutate { try await model.repository.capture(text, projectID: nil, replacing: item, plain: true) } }
                }.disabled(model.writing || (item.rawText?.utf16.count ?? 0) > 500)
            }
            if item.isConflict, let id = item.taskID, model.serverTask(id) != nil {
                Button("Review server version") { model.inspect(id, review: item) }
            }
            if let sheet = model.catalogReview(of: item) {
                Button(item.isConflict ? "Review server version" : "Review change") { model.sheet = sheet }
                    .accessibilityIdentifier("unsynced-review")
            }
            if let id = model.commentedTask(of: item) {
                Button("Open task") { model.inspect(id) }
            }
            Button("Copy local change") { _ = SystemPasteboardWriter().write(item.copyText) }
            if item.canDiscard { Button("Discard", role: .destructive) { discard = item } }
        }
        .buttonStyle(.borderless)
    }
}

extension WorkspacePending {
    var label: String {
        switch kind {
        case .quickCapture: String(localized: "Quick add")
        case .createTask: String(localized: "Create task")
        case .updateTask: String(localized: "Edit task")
        case .completeTask: String(localized: "Complete task")
        case .reopenTask: String(localized: "Reopen task")
        case .addComment: String(localized: "Add comment")
        case .updateComment: String(localized: "Edit comment")
        case .deleteComment: String(localized: "Delete comment")
        case .createProject: String(localized: "Create project")
        case .updateProject: String(localized: "Edit project")
        case .createEpic: String(localized: "Create epic")
        case .updateEpic: String(localized: "Edit epic")
        case .transitionEpic: String(localized: "Change epic state")
        }
    }
}

struct WorkspaceCaptureSheet: View {
    let model: MacTasksModel
    let review: WorkspacePending?
    @State private var text: String
    @FocusState private var typing: Bool

    init(model: MacTasksModel, review: WorkspacePending?) {
        self.model = model
        self.review = review
        _text = State(initialValue: review?.rawText ?? "")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(review == nil ? "Quick add" : "Fix quick add").font(.title2.bold())
            TextField("What needs doing?", text: $text)
                .textFieldStyle(.roundedBorder)
                .focused($typing)
                .accessibilityIdentifier("quick-add-text")
            Text("Taskoid saves the original text locally and parses it when connected. Check Unsynced if the parse needs review.")
                .font(.callout).foregroundStyle(.secondary)
            if let error = model.actionError { Text(error).foregroundStyle(.red) }
            HStack {
                Spacer()
                Button("Cancel") { model.sheet = review == nil ? nil : .unsynced }.keyboardShortcut(.cancelAction)
                Button("Add task") { save() }.keyboardShortcut(.defaultAction)
                    .disabled(model.writing || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || text.utf16.count > 2000)
            }
        }
        .padding(16)
        .workspaceSheetSize(width: 450)
        .onAppear { typing = true }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("quick-add-sheet")
    }

    private func save() {
        Task {
            if await model.mutate({ try await model.repository.capture(text, projectID: nil, replacing: review) }) {
                model.sheet = review == nil ? nil : .unsynced
            }
        }
    }
}
