import Foundation
import TaskoidSync

struct TaskDetailDraft {
    var title: String
    var description: String
    private(set) var projectID: String
    private(set) var parentID: String?
    var sectionID: String?
    var statusID: String?
    var priority: Int
    var labelIDs: [String]
    var epicID: String?
    var due: TaskDueDraft
    var deadline: TaskDueDraft
    var blocked: Bool
    var blockedReason: String

    init(_ task: WorkspaceTask, workspaceZone: TimeZone) {
        title = task.title
        description = task.description
        projectID = task.projectID
        parentID = task.parentID
        sectionID = task.sectionID
        statusID = task.statusID
        priority = task.priority
        labelIDs = task.labelIDs
        epicID = task.epicID
        due = TaskDueDraft(task.due, workspaceZone: workspaceZone)
        deadline = TaskDueDraft(task.deadline, workspaceZone: workspaceZone)
        blocked = task.blocked
        blockedReason = task.blockedReason ?? ""
    }

    mutating func select(project id: String, movedFrom baseline: WorkspaceTask, statuses: [WorkspaceStatus]) {
        guard id != projectID else { return }
        projectID = id
        let returned = id == baseline.projectID
        parentID = returned ? baseline.parentID : nil
        sectionID = returned ? baseline.sectionID : nil
        statusID = returned ? baseline.statusID : landingStatusID(for: baseline, statuses: statuses)
    }

    mutating func toggle(label id: String) {
        if labelIDs.contains(id) { labelIDs.removeAll { $0 == id } } else { labelIDs.append(id) }
    }

    func edit(from baseline: WorkspaceTask, statuses: [WorkspaceStatus]) -> WorkspaceTaskEdit {
        let moves = projectID != baseline.projectID
        let automaticStatusID = moves ? landingStatusID(for: baseline, statuses: statuses) : baseline.statusID
        return WorkspaceTaskEdit(
            title: title == baseline.title ? nil : title,
            description: description == baseline.description ? nil : description,
            projectID: moves ? projectID : nil,
            parentID: .init(from: baseline.parentID, to: parentID),
            sectionID: .init(from: moves ? nil : baseline.sectionID, to: sectionID),
            statusID: statusID == automaticStatusID ? nil : statusID,
            priority: priority == baseline.priority ? nil : priority,
            labels: .init(from: baseline.labelIDs, to: labelIDs),
            epicID: .init(from: baseline.epicID, to: epicID),
            due: .init(from: baseline.due, to: due.due),
            deadline: .init(from: baseline.deadline, to: deadline.due),
            blocked: blocked == baseline.blocked ? nil : blocked,
            blockedReason: reasonChange(from: baseline)
        )
    }

    func isValid(from baseline: WorkspaceTask, applyingTo current: WorkspaceTask, descendants: [WorkspaceTask], statuses: [WorkspaceStatus],
                 sections: [WorkspaceSection], canComplete: Bool) -> Bool {
        let edit = edit(from: baseline, statuses: statuses)
        let status = statuses.first { $0.id == statusID && $0.projectID == projectID && !$0.isArchived }
        let staysInDraftProject = edit.projectID != nil || current.projectID == projectID
        let requestsMove = edit.projectID != nil && projectID != current.projectID
        let needsStatus = requestsMove || edit.statusID != nil
        let sectionFits = sectionID == nil || sections.contains { $0.id == sectionID && $0.projectID == projectID && !$0.isArchived }
        return !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && title.utf16.count <= 500 &&
            WorkspaceTaskEdit.isValidDescription(description) && WorkspaceTaskEdit.isValidBlockedReason(blockedReason) &&
            labelIDs.count <= WorkspaceTaskEdit.labelLimit &&
            (!needsStatus || (status != nil && staysInDraftProject)) &&
            taskBlockingMove(from: baseline, applyingTo: current, descendants: descendants, statuses: statuses) == nil &&
            (edit.sectionID == .unchanged || (sectionFits && staysInDraftProject)) &&
            (canComplete || edit.statusID == nil || status?.category != "completed" || baseline.category == "completed")
    }

    func taskBlockingMove(from baseline: WorkspaceTask, applyingTo current: WorkspaceTask, descendants: [WorkspaceTask],
                          statuses: [WorkspaceStatus]) -> WorkspaceTask? {
        let edit = edit(from: baseline, statuses: statuses)
        guard let target = edit.projectID, target != current.projectID else { return nil }
        let remapped = (edit.statusID == nil ? [current] : []) + descendants
        return remapped.first { WorkspaceStatus.landing(in: target, category: $0.category, statuses: statuses) == nil }
    }

    private func landingStatusID(for baseline: WorkspaceTask, statuses: [WorkspaceStatus]) -> String? {
        WorkspaceStatus.landing(in: projectID, category: baseline.category, statuses: statuses)?.id
    }

    private func reasonChange(from baseline: WorkspaceTask) -> WorkspaceTaskEdit.Change<String> {
        guard !baseline.isBlockedReasonHidden, blocked || baseline.blocked else { return .unchanged }
        let entered = blockedReason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : blockedReason
        return .init(from: baseline.blockedReason, to: blocked ? entered : nil)
    }
}
