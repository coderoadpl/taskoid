import Foundation
import TaskoidSync

struct CatalogFormAccess {
    let isLocked: Bool
    let lockedMessage: String
    let isWaitingForServer: Bool
    let isRejected: Bool
    private let reason: String

    init(isPending: Bool, etag: String?, write: WorkspacePending?, creation: WorkspacePending?, pendings: [WorkspacePending]) {
        if let creation {
            isLocked = pendings.first { $0.id == creation.id }?.canReplace != true
            lockedMessage = String(localized: "This was sent while you were editing it. Close this form and open the saved version.")
        } else {
            isLocked = isPending && write?.canReplace != true
            lockedMessage = String(localized: "An earlier change is still being sent. You can edit again after it syncs.")
        }
        isWaitingForServer = write?.isConflict == true && write?.ifMatch == etag
        isRejected = write.map { !$0.isRetryable } ?? false
        reason = write?.reason ?? ""
    }

    var canSave: Bool { !isLocked && !isWaitingForServer }

    func notice(changedElsewhere: Bool) -> String {
        changedElsewhere || reason.isEmpty
            ? String(localized: "This was changed elsewhere. Your edits are kept: save again to apply them on top of the latest version.")
            : reason
    }
}
