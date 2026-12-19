import Foundation
import TaskoidAPI
import TaskoidStore

package typealias SyncChangePage = Components.Schemas.ChangesResponse.DataPayload
package typealias SyncChange = SyncChangePage.ItemsPayloadPayload
package typealias SyncTaskWire = SyncSnapshot.SnapshotPayload.TasksPayloadPayload
package typealias SyncEpicWire = SyncSnapshot.SnapshotPayload.EpicsPayloadPayload
package typealias SyncCommentWire = SyncSnapshot.SnapshotPayload.CommentsPayloadPayload

package protocol ChangeFeedTransport: SyncTransport {
    func changes(since: String, limit: Int) async throws -> SyncChangePage
    func task(id: String) async throws -> SyncTaskWire
    func epic(id: String) async throws -> SyncEpicWire
    func comments(taskID: String) async throws -> [SyncCommentWire]
}

enum ChangeFeed {
    struct Unsupported: Error {}

    static let pageSize = 200
    static let pageLimit = 10
    static let entityLimit = 100

    private static let taskActions: Set<String> = ["task.create", "task.update", "task.completed"]
    private static let commentActions: Set<String> = ["comment.create", "comment.update", "comment.delete", "comment.restore"]

    static func isUnavailable(_ error: SyncError) -> Bool {
        [.problem(.notFound), .problem(.validation), .invalidResponse, .unknownProblem].contains(error)
    }

    static func pull(_ feed: any ChangeFeedTransport, since base: String, cached: [TaskRecord]) async throws -> ChangeDelta? {
        do {
            let plan = try await drain(feed, since: base)
            return try await fetch(plan, from: feed, base: base, cached: cached)
        } catch let error as SyncError where error != .network {
            return nil
        } catch is Unsupported {
            return nil
        }
    }

    private struct Plan {
        var head: String
        var tasks: Set<String> = []
        var comments: Set<String> = []
    }

    private static func drain(_ feed: any ChangeFeedTransport, since base: String) async throws -> Plan {
        var plan = Plan(head: base)
        for _ in 0..<pageLimit {
            let page = try await feed.changes(since: plan.head, limit: pageSize)
            try Task.checkCancellation()
            try advance(&plan, with: page)
            if !page.hasMore { return plan }
        }
        throw Unsupported()
    }

    private static func advance(_ plan: inout Plan, with page: SyncChangePage) throws {
        guard let since = sequence(plan.head), let next = sequence(page.nextSeq) else { throw Unsupported() }
        var previous = since
        for change in page.items {
            guard let seq = sequence(change.seq), seq > previous else { throw Unsupported() }
            previous = seq
            try classify(change, into: &plan)
        }
        guard next >= previous, !page.hasMore || next > since else { throw Unsupported() }
        guard plan.tasks.count + plan.comments.count <= entityLimit else { throw Unsupported() }
        plan.head = page.nextSeq
    }

    private static func classify(_ change: SyncChange, into plan: inout Plan) throws {
        switch change.entityType {
        case "task" where taskActions.contains(change.action):
            plan.tasks.insert(change.entityId)
        case "comment" where commentActions.contains(change.action) && !change.taskIds.isEmpty:
            plan.comments.formUnion(change.taskIds)
        case "work_log":
            break
        default:
            throw Unsupported()
        }
    }

    private static func sequence(_ value: String) -> Int64? {
        guard let number = Int64(value), number >= 0, String(number) == value else { return nil }
        return number
    }

    private static func fetch(_ plan: Plan, from feed: any ChangeFeedTransport, base: String, cached: [TaskRecord]) async throws -> ChangeDelta {
        let workspaceID = feed.scope.workspaceId
        var tasks: [SyncTaskWire] = []
        for id in plan.tasks.sorted() {
            let task = try await feed.task(id: id)
            guard task.id == id, task.workspaceId == workspaceID else { throw Unsupported() }
            tasks.append(task)
        }
        var comments: [String: [SyncCommentWire]] = [:]
        for id in plan.comments.sorted() {
            let items = try await feed.comments(taskID: id)
            guard items.allSatisfy({ $0.taskId == id }), Set(items.map(\.id)).count == items.count else { throw Unsupported() }
            comments[id] = items
        }
        let previousEpics = cached.filter { plan.tasks.contains($0.id) }.compactMap(\.epicId)
        var epics: [SyncEpicWire] = []
        for id in Set(previousEpics + tasks.compactMap(\.epicId)).sorted() {
            let epic = try await feed.epic(id: id)
            guard epic.id == id, epic.workspaceId == workspaceID else { throw Unsupported() }
            epics.append(epic)
        }
        try Task.checkCancellation()
        return ChangeDelta(base: base, head: plan.head, tasks: tasks, comments: comments, epics: epics)
    }
}

struct ChangeDelta: Sendable {
    let base: String
    let head: String
    let tasks: [SyncTaskWire]
    let comments: [String: [SyncCommentWire]]
    let epics: [SyncEpicWire]

    func apply(to transaction: StoreTransaction) throws {
        let projects = Set(try transaction.projects().filter(WidgetVisibility.isNormal).map(\.id))
        let fetched = Set(tasks.map(\.id))
        for task in tasks {
            guard projects.contains(task.projectId) else { throw ChangeFeed.Unsupported() }
            if let parentID = task.parentId, !fetched.contains(parentID), try transaction.task(id: parentID) == nil {
                throw ChangeFeed.Unsupported()
            }
            if let current = try transaction.task(id: task.id), try transaction.hasSubtasks(of: task.id),
               current.projectId != task.projectId || current.epicId != task.epicId || current.statusCategory != task.statusCategory {
                throw ChangeFeed.Unsupported()
            }
            try transaction.upsert(SnapshotProjection.taskRecord(task))
            try transaction.replaceLabels(ofTask: task.id, with: SnapshotProjection.labelRecords(task))
        }
        for (taskID, items) in comments {
            guard let task = try transaction.task(id: taskID), projects.contains(task.projectId) else { throw ChangeFeed.Unsupported() }
            try transaction.replaceComments(ofTask: taskID, with: items.map(SnapshotProjection.commentRecord))
        }
        for epic in epics { try transaction.upsert(SnapshotProjection.epicRecord(epic)) }
    }
}
