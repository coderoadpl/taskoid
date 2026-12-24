import Foundation
import TaskoidSync

extension MacTasksModel {
    static let deepestSubtaskParent = 3

    func movableProjects(including id: String) -> [(id: String, name: String)] {
        let projects = (contents?.projects ?? []).filter { $0.archivedAt == nil || $0.id == id }
        return (projects.filter(\.isInbox) + projects.filter { !$0.isInbox }).map { ($0.id, projectName($0.id)) }
    }

    func projectName(_ id: String) -> String {
        guard let project = contents?.projects.first(where: { $0.id == id }) else { return String(localized: "Unavailable project") }
        return project.isInbox ? WorkspaceDestination.inbox.title : project.name
    }

    func sections(for projectID: String, including id: String? = nil) -> [WorkspaceSection] {
        (contents?.sections ?? []).filter { $0.projectID == projectID && (!$0.isArchived || $0.id == id) }
    }

    func assignableEpics(including id: String?) -> [WorkspaceEpic] {
        (contents?.epics ?? []).filter { $0.isOpen || $0.id == id }
    }

    func labelNames(_ ids: [String]) -> [String] {
        (contents?.labels ?? []).filter { ids.contains($0.id) }.map(\.name)
    }

    func subtasks(of id: String) -> [WorkspaceTask] {
        (contents?.tasks ?? []).filter { $0.parentID == id && $0.category != "cancelled" }
    }

    func unsentSubtasks(of id: String) -> [WorkspaceUnsentTask] {
        (contents?.unsentTasks ?? []).filter { $0.parentID == id }
    }

    func descendants(of id: String) -> [WorkspaceTask] {
        let children = Dictionary(grouping: (contents?.tasks ?? []).filter { $0.parentID != nil }) { $0.parentID }
        var visited: Set<String> = [id]
        var found: [WorkspaceTask] = []
        var queue = [id]
        while let parent = queue.popLast() {
            for child in children[parent] ?? [] where visited.insert(child.id).inserted {
                found.append(child)
                queue.append(child.id)
            }
        }
        return found
    }

    func hasOpenSubtasks(_ id: String) -> Bool {
        let descendants = descendants(of: id)
        let branch = Set(descendants.map(\.id)).union([id])
        return descendants.contains { !$0.isClosed } ||
            contents?.unsentTasks.contains { $0.delivery == .pending && $0.parentID.map(branch.contains) == true } == true
    }

    func canAddSubtask(to id: String) -> Bool {
        guard contents?.accessRevoked == false, let task = task(id), task.projectID == serverTask(id)?.projectID,
              contents?.project(matching: task.projectID) != nil else { return false }
        return depth(of: task) <= Self.deepestSubtaskParent
    }

    func addSubtask(to id: String, title: String) async -> Bool {
        guard canAddSubtask(to: id), let parent = task(id) else { return false }
        return await mutate { try await self.repository.createSubtask(of: parent, title: title) }
    }

    private func depth(of task: WorkspaceTask) -> Int {
        var visited: Set<String> = [task.id]
        var parentID = task.parentID
        while let id = parentID, visited.insert(id).inserted { parentID = self.task(id)?.parentID }
        return visited.count - 1
    }
}
