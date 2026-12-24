import Foundation
import TaskoidAPI
import TaskoidStore

package struct WorkspaceProject: Identifiable, Equatable, Sendable {
    package static let maximumDepth = 3

    package let id: String
    package let key: String
    package let name: String
    package let description: String
    package let color: String
    package let icon: String?
    package let parentID: String?
    package let isInbox: Bool
    package let isArchived: Bool
    package let etag: String
    package var pending = false

    init(_ record: ProjectRecord) throws {
        let fields = try WireJSON.decode(Fields.self, from: record.json)
        id = record.id
        key = fields.key
        name = record.name
        description = fields.description ?? ""
        color = fields.color ?? WorkspaceColor.gray.rawValue
        icon = fields.icon
        parentID = record.parentId
        isInbox = record.isInbox
        isArchived = record.archivedAt != nil
        etag = "\"\(fields.version)\""
    }

    private struct Fields: Decodable {
        let key: String
        let description: String?
        let color: String?
        let icon: String?
        let version: Int
    }

    package static func possibleParents(of projectID: String?, in projects: [WorkspaceProject]) -> [WorkspaceProject] {
        let byID = Dictionary(projects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        guard projectID.flatMap({ byID[$0] })?.isInbox != true else { return [] }
        let height = projectID.map { subtreeHeight(of: $0, in: projects) } ?? 1
        return projects.filter { candidate in
            guard !candidate.isInbox, !candidate.isArchived else { return false }
            let path = ancestry(of: candidate, in: byID)
            return !path.contains { $0 == projectID } && path.count + height <= maximumDepth
        }
    }

    private static func ancestry(of project: WorkspaceProject, in projects: [String: WorkspaceProject]) -> [String] {
        var path = [project.id]
        var next = project.parentID
        while let id = next, !path.contains(id), let parent = projects[id] {
            path.append(id)
            next = parent.parentID
        }
        return path
    }

    private static func subtreeHeight(of id: String, in projects: [WorkspaceProject]) -> Int {
        let children = Dictionary(grouping: projects.filter { !$0.isArchived }) { $0.parentID }
        var seen: Set<String> = []
        var level = [id]
        var height = 0
        while !level.isEmpty {
            height += 1
            seen.formUnion(level)
            level = level.flatMap { children[$0] ?? [] }.map(\.id).filter { !seen.contains($0) }
        }
        return height
    }
}

package struct WorkspaceEpic: Identifiable, Equatable, Sendable {
    package enum State: String, CaseIterable, Sendable { case active, planned, completed, cancelled }

    package let id: String
    package let ref: String
    package let name: String
    package let description: String
    package let color: String
    package let startOn: String?
    package let targetOn: String?
    package let etag: String
    package let state: State
    package var pending = false
    private let hasStarted: Bool

    package var isOpen: Bool { state == .active || state == .planned }

    package var actions: [EpicTransition.Action] {
        switch state {
        case .planned: [.start, .complete, .cancel]
        case .active: [.complete, .cancel]
        case .completed, .cancelled: [.reopen]
        }
    }

    init(_ record: EpicRecord) throws {
        let fields = try WireJSON.decode(Fields.self, from: record.json)
        guard let state = State(rawValue: record.state) else { throw SyncError.invalidResponse }
        id = record.id
        ref = fields.ref
        name = fields.name
        description = fields.description ?? ""
        color = fields.color ?? WorkspaceColor.gray.rawValue
        startOn = record.startOn
        targetOn = record.targetOn
        etag = "\"\(fields.version)\""
        self.state = state
        hasStarted = fields.startedAt != nil
    }

    func state(after action: EpicTransition.Action) -> State {
        switch action {
        case .start: .active
        case .complete: .completed
        case .cancel: .cancelled
        case .reopen: hasStarted ? .active : .planned
        }
    }

    private struct Fields: Decodable {
        let ref: String
        let startedAt: String?
        let name: String
        let description: String?
        let color: String?
        let version: Int
    }
}

package struct WorkspaceUnsentItem: Identifiable, Equatable, Sendable {
    package enum Delivery: Sendable { case pending, notSent }

    package let id: String
    package let name: String
    package let color: String
    package let delivery: Delivery

    init?(_ record: OutboxRecord) {
        switch try? SyncCommand(record) {
        case .createProject(let body): (name, color) = (body.name, body.color ?? WorkspaceColor.gray.rawValue)
        case .createEpic(let body): (name, color) = (body.name, body.color ?? WorkspaceColor.gray.rawValue)
        default: return nil
        }
        id = record.clientMutationId
        delivery = switch record.state {
        case .queued, .attempted, .acknowledged: .pending
        case .needsReview, .blocked: .notSent
        }
    }
}

struct CatalogOverlay {
    private(set) var projects: [ProjectRecord]
    private(set) var epics: [EpicRecord]
    private(set) var pendingIDs: Set<String> = []

    init(projects: [ProjectRecord], epics: [EpicRecord], outbox: [OutboxRecord]) throws {
        self.projects = projects
        self.epics = epics
        for row in outbox where row.isInFlight {
            switch try? SyncCommand(row) {
            case let .updateProject(id, etag, body):
                guard let index = self.projects.firstIndex(where: { $0.id == id }) else { continue }
                pendingIDs.insert(id)
                guard try WorkspaceProject(self.projects[index]).etag == etag else { continue }
                self.projects[index].json = try WireJSON.merging(self.projects[index].json, body)
                var draft = try ProjectDraft(WorkspaceProject(self.projects[index]))
                try draft.apply(body)
                self.projects[index].name = draft.name
                self.projects[index].parentId = draft.parentID
            case let .updateEpic(id, etag, body):
                guard let index = self.epics.firstIndex(where: { $0.id == id }) else { continue }
                pendingIDs.insert(id)
                guard try WorkspaceEpic(self.epics[index]).etag == etag else { continue }
                self.epics[index].json = try WireJSON.merging(self.epics[index].json, body)
                var draft = try EpicDraft(WorkspaceEpic(self.epics[index]))
                try draft.apply(body)
                self.epics[index].startOn = draft.startOn
                self.epics[index].targetOn = draft.targetOn
            case let .transitionEpic(id, etag, transition):
                guard let index = self.epics.firstIndex(where: { $0.id == id }) else { continue }
                pendingIDs.insert(id)
                let epic = try WorkspaceEpic(self.epics[index])
                guard epic.etag == etag else { continue }
                self.epics[index].state = epic.state(after: transition.action).rawValue
            default: break
            }
        }
    }
}

extension OutboxRecord {
    var isInFlight: Bool { state == .queued || state == .attempted || state == .acknowledged }
}

extension WireJSON {
    static func merging(_ json: Data, _ changes: some Encodable) throws -> Data {
        guard var object = try JSONSerialization.jsonObject(with: json) as? [String: Any],
              let fields = try JSONSerialization.jsonObject(with: encode(changes)) as? [String: Any] else { throw SyncError.invalidResponse }
        object.merge(fields) { _, new in new }
        return try JSONSerialization.data(withJSONObject: object, options: .sortedKeys)
    }
}
