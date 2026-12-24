import TaskoidSync

struct CommentEdit: Equatable {
    static func == (left: Self, right: Self) -> Bool { left.comment.id == right.comment.id && left.text == right.text }

    var text: String
    private(set) var comment: WorkspaceComment
    private(set) var changedElsewhere: Bool
    private(set) var isMissing = false
    private var original: String
    private var knownIDs: Set<String>

    init(_ comment: WorkspaceComment, among comments: [WorkspaceComment]) {
        self.comment = comment
        original = comment.rejectedBody ?? comment.body
        text = original
        changedElsewhere = comment.rejectedBody != nil && comment.write?.isConflict == true
        knownIDs = Set(comments.map(\.id))
    }

    var canSave: Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return !isMissing && comment.canModify && !trimmed.isEmpty && trimmed.utf16.count <= WorkspaceComment.bodyLimit
            && (trimmed != comment.body || comment.rejectedBody != nil)
    }

    mutating func refresh(with comments: [WorkspaceComment]) {
        guard let latest = comments.first(where: { $0.id == comment.id }) ?? deliveredCopy(in: comments) else {
            isMissing = true
            return
        }
        isMissing = false
        if latest.body != comment.body {
            if text == original {
                original = latest.body
                text = latest.body
            } else if latest.body != text {
                changedElsewhere = true
            }
        }
        comment = latest
        knownIDs.formUnion(comments.map(\.id))
    }

    private func deliveredCopy(in comments: [WorkspaceComment]) -> WorkspaceComment? {
        guard !comment.isSent else { return nil }
        return comments.first { $0.isSent && !knownIDs.contains($0.id) && $0.canModify && $0.body == comment.body }
    }
}
