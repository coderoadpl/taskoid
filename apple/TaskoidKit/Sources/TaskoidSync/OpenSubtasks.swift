import TaskoidStore

extension [WorkspaceTask] {
    package func descendants(of id: String) -> [WorkspaceTask] {
        let children = Dictionary(grouping: filter { $0.parentID != nil }) { $0.parentID }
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

    func hasOpenSubtasks(of id: String, unsent: [WorkspaceUnsentTask]) -> Bool {
        let descendants = descendants(of: id)
        let branch = Set(descendants.map(\.id)).union([id])
        return descendants.contains { !$0.isClosed } ||
            unsent.contains { $0.delivery == .pending && $0.parentID.map(branch.contains) == true }
    }
}

extension WorkspaceContents {
    package func hasOpenSubtasks(of id: String) -> Bool { tasks.hasOpenSubtasks(of: id, unsent: unsentTasks) }
}

extension StoreTransaction {
    func hasOpenSubtasks(of id: String) throws -> Bool {
        let projects = try projects()
        let records = try tasks()
        let outbox = try outbox()
        let projectIDs = Set(projects.map(\.id))
        let confirmed = try records.filter { projectIDs.contains($0.projectId) }.map(WorkspaceTask.init)
        let local = try WorkspaceContents.applyingPendingWrites(outbox, to: confirmed, statuses: statuses().map(WorkspaceStatus.init))
        let unsent = WorkspaceContents.unsentTasks(in: outbox, projects: projects, serverTaskIDs: Set(records.map(\.id)))
        return local.hasOpenSubtasks(of: id, unsent: unsent)
    }
}
