import SwiftUI
import TaskoidSync

struct TaskCommentsSection: View {
    let model: MacTasksModel
    let task: WorkspaceTask?
    let taskID: String
    @Binding var newComment: String
    @Binding var edit: CommentEdit?
    @State private var deletion: WorkspaceComment?

    private var comments: [WorkspaceComment] { (model.contents?.comments ?? []).filter { $0.taskID == taskID } }

    var body: some View {
        Section("Comments") {
            ForEach(comments) { row in
                if edit?.comment.id == row.id { editor } else { commentRow(row) }
            }
            if let edit, !comments.contains(where: { $0.id == edit.comment.id }) { editor }
            HStack(alignment: .top, spacing: 12) {
                TextField("Add a comment", text: $newComment, axis: .vertical)
                    .lineLimit(2...5)
                    .accessibilityIdentifier("task-comment")
                Button { post() } label: { Label("Post comment", systemImage: "arrow.up.circle.fill") }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.borderless)
                    .imageScale(.large)
                    .disabled(newComment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.writing)
            }
        }
        .onChange(of: comments.map(\.revision)) { edit?.refresh(with: comments) }
        .confirmationDialog("Delete this comment?", isPresented: Binding(get: { deletion != nil }, set: { if !$0 { deletion = nil } }),
                            titleVisibility: .visible, presenting: deletion) { row in
            Button("Delete comment", role: .destructive) { delete(row) }
        } message: { row in
            Text(verbatim: String(row.body.prefix(200)))
        }
    }

    private func commentRow(_ row: WorkspaceComment) -> some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 4) {
                MarkdownText(row.body)
                HStack(spacing: 8) {
                    if let date = row.createdAt { Text(date, format: .dateTime) }
                    if row.isEdited { Text("edited") }
                    switch row.delivery {
                    case .confirmed: EmptyView()
                    case .pending: Label("Pending sync", systemImage: "clock")
                    case .notSent: Label("Not sent, see Unsynced", systemImage: "exclamationmark.triangle")
                    }
                }
                .font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            if row.canModify {
                Menu {
                    Button("Edit") { edit = CommentEdit(row, among: comments) }
                        .disabled(edit != nil)
                        .accessibilityIdentifier("comment-edit")
                    Button("Delete", role: .destructive) { deletion = row }.accessibilityIdentifier("comment-delete")
                } label: {
                    Label("Comment actions", systemImage: "ellipsis.circle")
                }
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
                .fixedSize()
                .disabled(model.writing)
                .accessibilityIdentifier("comment-menu")
            }
        }
        .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
    }

    @ViewBuilder private var editor: some View {
        if let current = edit {
            VStack(alignment: .leading, spacing: 8) {
                TextField("Edit comment", text: Binding(get: { edit?.text ?? "" }, set: { edit?.text = $0 }), axis: .vertical)
                    .lineLimit(2...12)
                    .accessibilityIdentifier("comment-editor")
                if current.isMissing {
                    Text("This comment no longer exists. Copy your text before closing the editor.").foregroundStyle(.orange)
                } else if current.changedElsewhere {
                    Text("This comment changed elsewhere. Its latest text is below; save again to replace it.").foregroundStyle(.orange)
                    MarkdownText(current.comment.body)
                } else if !current.comment.canModify {
                    Text("This comment is being sent. You can save your edit after it syncs.").foregroundStyle(.secondary)
                }
                HStack {
                    Button("Cancel") { edit = nil }.accessibilityIdentifier("comment-cancel")
                    Button("Save comment") { save(current) }
                        .disabled(!current.canSave || model.writing)
                        .accessibilityIdentifier("comment-save")
                }
                .buttonStyle(.borderless)
            }
            .font(.callout)
        }
    }

    private func post() {
        guard let task else { return }
        let body = newComment
        Task {
            if await model.mutate({ try await model.repository.comment(task, body: body) }), newComment == body { newComment = "" }
        }
    }

    private func save(_ current: CommentEdit) {
        Task {
            if await model.mutate({ try await model.repository.edit(current.comment, body: current.text) }), edit?.text == current.text {
                edit = nil
            }
        }
    }

    private func delete(_ row: WorkspaceComment) {
        Task {
            if await model.mutate({ try await model.repository.delete(row) }), edit?.comment.id == row.id { edit = nil }
        }
    }
}
