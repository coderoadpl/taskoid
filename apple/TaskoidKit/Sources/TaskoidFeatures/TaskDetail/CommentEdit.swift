import TaskoidSync

struct CommentEdit: Equatable {
    static func == (left: Self, right: Self) -> Bool { left.comment.id == right.comment.id && left.text == right.text }

    var text: String
    private(set) var comment: WorkspaceComment
    private(set) var changedElsewhere: Bool
    private(set) var isMissing = false
    private var original: String

    init(_ comment: WorkspaceComment) {
        self.comment = comment
        original = comment.rejectedBody ?? comment.body
        text = original
        changedElsewhere = comment.rejectedBody != nil && comment.write?.isConflict == true
    }

    var canSave: Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return !isMissing && comment.canModify && !trimmed.isEmpty && trimmed.utf16.count <= WorkspaceComment.bodyLimit
            && (trimmed != comment.body || comment.rejectedBody != nil)
    }

    mutating func refresh(with comments: [WorkspaceComment]) {
        guard let latest = comments.first(where: { $0.id == comment.id })
            ?? comments.first(where: { $0.clientMutationID == comment.id }) else {
            isMissing = true
            return
        }
        isMissing = false
        if text == original {
            original = latest.rejectedBody ?? latest.body
            text = original
        }
        let isConflict = latest.rejectedBody != nil && latest.write?.isConflict == true
        changedElsewhere = latest.body != text && (changedElsewhere || isConflict || latest.body != comment.body)
        comment = latest
    }
}
