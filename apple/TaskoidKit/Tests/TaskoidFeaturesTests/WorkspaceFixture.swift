import Foundation
import TaskoidAPI
import TaskoidStore
@testable import TaskoidSync

struct WorkspaceFixture {
    static let now = Date(timeIntervalSince1970: 1_767_312_000)
    let folder: URL
    let store: GRDBTaskoidStore
    let transport: WorkspaceStub
    let repository: WorkspaceRepository

    init(workspaceID: String = "workspace", origin: String = "https://taskoid.example.test") throws {
        folder = FileManager.default.temporaryDirectory.appending(component: "taskoid-workspace-\(UUID())")
        let identity = StoreIdentity(origin: origin, principalId: "owner", workspaceId: workspaceID)
        store = try GRDBTaskoidStore.open(at: folder.appending(component: "store.sqlite"), identity: identity,
                                          options: .init(observesSuspensionNotifications: false))
        transport = try WorkspaceStub(scope: identity, binding: store.installID)
        repository = try WorkspaceRepository(store: store, transport: transport, timezone: "Europe/Warsaw", clock: .init { Self.now })
    }

    func cleanup() {
        try? store.close()
        try? FileManager.default.removeItem(at: folder)
    }

    static func snapshot(title: String = "Triage inbox", version: Int = 4, descriptions: [String: String] = [:],
                         sentComments: [String] = [], sentAt: String = "2026-01-02T00:00:01Z",
                         createdTasks: [(title: String, project: String)] = [], organized: Bool = false,
                         fields: [String: String] = [:], inboxCategories: [String] = [], branchInInbox: Bool = false,
                         rewriting: KeyValuePairs<String, String> = [:]) throws -> SyncSnapshot {
        let timestamp = "2026-01-01T10:00:00Z"
        let fields = organized ? organizedFields.merging(branchInInbox ? unsectionedFields : [:]) { $1 }.merging(fields) { $1 } : fields
        func project(_ id: String, _ key: String, _ title: String, inbox: Bool = false, sensitive: Bool = false) -> String {
            """
            {"id":"\(id)","key":"\(key)","name":"\(title)","isInbox":\(inbox),"sensitivity":"\(sensitive ? "sensitive" : "normal")",
             "description":"","color":"gray","estimateScheme":"count","createdAt":"\(timestamp)","updatedAt":"\(timestamp)","version":1}
            """
        }
        func status(_ id: String, _ project: String, _ name: String, _ category: String, rank: String = "a") -> String {
            """
            {"id":"\(id)","projectId":"\(project)","name":"\(name)","category":"\(category)","color":"gray","rank":"\(rank)","isDefault":false}
            """
        }
        func task(_ id: String, _ name: String, project: String, status: String, category: String = "unstarted",
                  due: String = "null", blocked: Bool = false, labels: String = "", version: Int = 1) -> String {
            """
            {"id":"\(id)","title":"\(name)","description":"\(descriptions[id] ?? "")","projectId":"\(project)","statusId":"\(status)","rank":"\(id)",
             "statusCategory":"\(category)","ref":"T-\(id)","priority":2,"blocked":\(blocked),"labelIds":[\(labels)],"externalRefs":[],\(fields[id].map { $0 + "," } ?? "")
             "createdAt":"\(timestamp)","updatedAt":"\(timestamp)","createdBy":"owner","createdByActorId":"actor","tenantId":"acme",
             "updatedByActorId":"actor","workspaceId":"workspace","due":\(due),"version":\(version)}
            """
        }
        let projects = [project("inb", "INB", "Inbox", inbox: true), project("app", "APP", "App"),
                        project("private", "PVT", "Sensitive", sensitive: true)]
        let statuses = [status("inbox-todo", "inb", "To do", "unstarted"), status("todo", "app", "To do", "unstarted"),
                        status("doing", "app", "Doing", "started", rank: "b"), status("done", "app", "Done", "completed", rank: "c")] +
            inboxCategories.map { status("inbox-\($0)", "inb", $0.capitalized, $0, rank: "b") }
        func branchTask(_ id: String, _ name: String, status: String, category: String = "unstarted",
                        blocked: Bool = false, labels: String = "", version: Int = 1) -> String {
            let inboxStatus = category == "unstarted" ? "inbox-todo" : "inbox-\(category)"
            return task(id, name, project: branchInInbox ? "inb" : "app", status: branchInInbox ? inboxStatus : status, category: category,
                        blocked: blocked, labels: labels, version: branchInInbox ? version + 1 : version)
        }
        let plan = !organized ? [] : [
            branchTask("p", "Plan the launch", status: "todo", blocked: true, labels: #""home","work""#, version: 7),
            branchTask("p1", "Book the venue", status: "todo"),
            branchTask("p2", "Pick a date", status: "done", category: "completed"),
            branchTask("p3", "Dropped idea", status: "cancelled", category: "cancelled"),
            branchTask("p11", "Call the venue", status: "doing", category: "started"),
        ]
        let sections = !organized ? [] : [("now", "app", "Now", "null"), ("later", "app", "Later", "null"),
                                          ("old", "app", "Old", "\"\(timestamp)\""), ("calls", "private", "Calls", "null")]
            .enumerated().map { rank, section in
                """
                {"id":"\(section.0)","projectId":"\(section.1)","name":"\(section.2)","rank":"\(rank)","archivedAt":\(section.3),"version":1}
                """
            }
        let labels = !organized ? [] : ["home", "work", "phone"].map { id in
            """
            {"id":"\(id)","workspaceId":"workspace","name":"\(id.capitalized)","color":"gray","rank":"\(id)",
             "createdAt":"\(timestamp)","updatedAt":"\(timestamp)","version":1}
            """
        }
        let epics = !organized ? [] : [("launch", "active"), ("growth", "planned"), ("retired", "completed")].map { id, state in
            """
            {"id":"\(id)","workspaceId":"workspace","ref":"E-\(id)","name":"\(id.capitalized)","description":"","state":"\(state)","color":"gray",
             "rank":"\(id)","ownerActorId":null,"startOn":null,"targetOn":null,"startedAt":null,"completedAt":null,"cancelledAt":null,
             "createdByActorId":"actor","updatedByActorId":"actor","createdAt":"\(timestamp)","updatedAt":"\(timestamp)","version":1,
             "progress":{"total":0,"completed":0,"started":0,"notStarted":0,"cancelled":0,"percent":null,"points":null}}
            """
        }
        let tasks = plan + [
            task("a", title, project: "inb", status: "inbox-todo", due: #"{"kind":"date","date":"2026-01-01"}"#, version: version),
            task("b", "Today in Warsaw", project: "app", status: "todo", due: #"{"kind":"instant","at":"2026-01-01T23:30:00Z","tz":"UTC"}"#),
            task("c", "Tomorrow", project: "app", status: "doing", category: "started", due: #"{"kind":"date","date":"2026-01-03"}"#, blocked: true),
            task("d", "Done", project: "app", status: "done", category: "completed", due: #"{"kind":"date","date":"2026-01-02"}"#),
            task("e", "Too far", project: "app", status: "todo", due: #"{"kind":"date","date":"2026-01-10"}"#),
            task("f", "Sensitive title", project: "private", status: "private-todo", due: #"{"kind":"date","date":"2026-01-01"}"#),
        ] + createdTasks.enumerated().map { index, created in
            task("created-\(index)", created.title, project: created.project, status: created.project == "app" ? "todo" : "inbox-todo")
        }
        let sent = sentComments.enumerated().map { index, body in
            """
            ,{"id":"sent-\(index)","taskId":"a","kind":"note","body":"\(body)","authorActorId":"actor","createdAt":"\(sentAt)","version":1}
            """
        }
        let json = """
            {"seq":"\(version)","snapshot": {
              "workspace":{"id":"workspace","name":"Acme","slug":"acme","timezone":"Europe/Warsaw","weekStart":1,"locale":"en","createdAt":"\(timestamp)"},
              "projects":[\(projects.joined(separator: ","))],"statuses":[\(statuses.joined(separator: ","))],
              "tasks":[\(tasks.joined(separator: ","))],"epics":[\(epics.joined(separator: ","))],"labels":[\(labels.joined(separator: ","))],
              "sections":[\(sections.joined(separator: ","))],"taskRelations":[],
              "comments":[{"id":"note","taskId":"a","kind":"note","body":"Existing note","authorActorId":"actor","createdAt":"\(timestamp)","version":1}\(sent.joined())]
            }}
            """
        return try WireJSON.decode(SyncSnapshot.self, from: Data(rewriting.reduce(json) { $0.replacing($1.key, with: $1.value) }.utf8))
    }

    private static let organizedFields = [
        "p": #""sectionId":"now","epicId":"launch","blockedReason":"Waiting for the offer","deadline":{"kind":"date","date":"2026-02-01"}"#,
        "p1": #""parentId":"p","epicId":"launch""#, "p2": #""parentId":"p","epicId":"launch""#,
        "p3": #""parentId":"p","epicId":"launch""#, "p11": #""parentId":"p1","epicId":"launch","sectionId":"later""#,
    ]

    private static let unsectionedFields = [
        "p": #""epicId":"launch","blockedReason":"Waiting for the offer","deadline":{"kind":"date","date":"2026-02-01"}"#,
        "p11": #""parentId":"p1","epicId":"launch""#,
    ]

    static func overview(_ name: String) throws -> SyncOverview {
        try WireJSON.decode(SyncOverview.self, from: Data("""
            {"projects":[{"id":"app","key":"APP","name":"\(name)","color":"gray","openCount":2,"startedCount":1,"lastActivityAt":"2026-01-01T10:00:00Z"}],
             "epics":[],"blocked":[],"needsDecision":[],"activeWorkLogs":[],"unroutedWorkLogs":[]}
            """.utf8))
    }
}

actor WorkspaceStub: WorkspaceReadTransport {
    struct Attempt: Sendable {
        let key: String
        let command: SyncCommand
    }

    nonisolated let scope: StoreIdentity
    nonisolated let receiptBinding: String
    private var currentSnapshot: SyncSnapshot
    private var currentOverview: SyncOverview
    private var verification: SyncError?
    private var snapshotError: SyncError?
    private var reject: SyncError?
    private var blockers = false
    private var snapshotHook: (@Sendable () async -> Void)?
    private var overviewHook: (@Sendable () async throws -> Void)?
    private(set) var verifications = 0
    private(set) var snapshots = 0
    private(set) var overviews = 0
    private(set) var attempts: [Attempt] = []
    private var acceptedComments = 0
    private var acceptedTasks = 0
    private(set) var quickRequests: [QuickRequest] = []
    private(set) var logTaskIDs: [String] = []
    private var taskLogPages: [String: PortfolioPage<EpicWorkLog>] = [:]
    private(set) var openedLogIDs: [String] = []

    init(scope: StoreIdentity, binding: String) throws {
        self.scope = scope
        receiptBinding = binding
        currentSnapshot = try WorkspaceFixture.snapshot()
        currentOverview = try WorkspaceFixture.overview("Saved App")
    }

    func setSnapshotError(_ error: SyncError?) { snapshotError = error }
    func setVerification(_ error: SyncError?) { verification = error }
    func setWriteError(_ error: SyncError?) { reject = error }
    func setBlockers(_ value: Bool) { blockers = value }
    func setSnapshot(_ value: SyncSnapshot) { currentSnapshot = value }
    func setOverview(_ value: SyncOverview) { currentOverview = value }
    func onNextSnapshot(_ callback: @escaping @Sendable () async -> Void) { snapshotHook = callback }
    func onNextOverview(_ callback: @escaping @Sendable () async throws -> Void) { overviewHook = callback }

    func verifyScope() throws -> VerifiedScope {
        verifications += 1
        try Task.checkCancellation()
        if let verification { throw verification }
        return .init(identity: scope, workspaceSlug: "acme", timezone: "Europe/Warsaw", inboxProjectId: "inb", actorID: "actor")
    }

    func hasChanges(since: String) -> Bool { currentSnapshot.seq != since }
    func snapshot() async throws -> SyncSnapshot {
        if let snapshotError { throw snapshotError }
        snapshots += 1
        let hook = snapshotHook
        snapshotHook = nil
        await hook?()
        return currentSnapshot
    }
    func overview() async throws -> SyncOverview {
        overviews += 1
        let value = currentOverview
        let hook = overviewHook
        overviewHook = nil
        try await hook?()
        return value
    }

    func portfolio(_ query: PortfolioQuery) -> SyncPortfolio {
        .init(today: "2026-01-02", timezone: "Europe/Warsaw", projects: [], unassignedEpics: [])
    }

    func previewQuick(_ request: QuickRequest) -> QuickPreview {
        quickRequests.append(request)
        return .init(blockers: blockers ? [.init(.unknownName, request.text)] : [])
    }

    func send(_ command: SyncCommand, idempotencyKey: String) throws -> SyncReceipt {
        attempts.append(.init(key: idempotencyKey, command: command))
        if let reject { throw reject }
        switch command {
        case .addComment:
            defer { acceptedComments += 1 }
            return .init(idempotentReplayed: false, commentID: "sent-\(acceptedComments)")
        case .createTask, .quickCapture:
            defer { acceptedTasks += 1 }
            return .init(idempotentReplayed: false, taskID: "created-\(acceptedTasks)")
        case .createProject:
            return .init(idempotentReplayed: false, projectID: "created-project")
        case .createEpic:
            return .init(idempotentReplayed: false, epicID: "created-epic")
        default:
            return .init(idempotentReplayed: false)
        }
    }

    func workLog(id: String) -> EpicWorkLog {
        openedLogIDs.append(id)
        return .init(id: id, title: "Linked WorkLog", host: "host", agentKind: "t3", state: "active",
                     timestamp: WorkspaceFixture.now, action: nil)
    }

    func setTaskLogPages(_ value: [String: PortfolioPage<EpicWorkLog>]) { taskLogPages = value }

    func taskWorkLogs(taskID: String, cursor: String?) -> PortfolioPage<EpicWorkLog> {
        logTaskIDs.append(taskID)
        if let page = taskLogPages[cursor ?? ""] { return page }
        let newer = EpicWorkLog(id: "new", title: "New log", host: "host", agentKind: "t3", state: "open",
                                timestamp: WorkspaceFixture.now, action: .url("https://example.test/threads/one"))
        let older = EpicWorkLog(id: "old", title: "Old log", host: "host", agentKind: "codex", state: "ended",
                                timestamp: WorkspaceFixture.now.addingTimeInterval(-1), action: .terminal(["codex", "resume", "one"]))
        return .init(items: [newer, older], nextCursor: nil)
    }
}
