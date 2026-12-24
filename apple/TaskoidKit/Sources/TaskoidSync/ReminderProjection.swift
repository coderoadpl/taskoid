import Foundation
import TaskoidAPI
import TaskoidStore

extension ReminderProjection {
    package func applyingPendingWrites() throws -> [TaskRecord] {
        guard !pendingWrites.isEmpty else { return tasks }
        let commands = pendingWrites.compactMap { try? SyncCommand($0) }
        let pendingIDs = Set(commands.compactMap(\.taskID))
        let affectsSubtasks = commands.contains(where: \.movesToAnotherProject)
        let confirmed = try tasks.filter { affectsSubtasks || pendingIDs.contains($0.id) }.map(WorkspaceTask.init)
        let statuses = try statuses.map(WorkspaceStatus.init)
        let projected = try WorkspaceContents.applyingPendingWrites(pendingWrites, to: confirmed, statuses: statuses)
        let byID = Dictionary(uniqueKeysWithValues: projected.map { ($0.id, $0) })
        return try tasks.map { record in
            guard let task = byID[record.id] else { return record }
            var updated = record
            updated.title = task.title
            updated.projectId = task.projectID
            updated.statusCategory = task.category
            if task.due != WorkspaceDue(record) {
                switch task.due {
                case .date(let date): (updated.dueDate, updated.dueAt, updated.dueTz) = (date, nil, nil)
                case .instant(let date, let timezone):
                    (updated.dueDate, updated.dueAt, updated.dueTz) = (nil, try DateTranscoding().encode(date), timezone)
                case nil: (updated.dueDate, updated.dueAt, updated.dueTz) = (nil, nil, nil)
                }
            }
            return updated
        }
    }
}

private extension SyncCommand {
    var movesToAnotherProject: Bool {
        guard case .updateTask(_, _, let body) = self else { return false }
        return body.projectId != nil
    }
}
