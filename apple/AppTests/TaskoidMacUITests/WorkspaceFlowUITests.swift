import XCTest

final class WorkspaceFlowUITests: XCTestCase {
    @MainActor
    func testSecondaryScreensAndCommandPalette() {
        let app = launchWorkspace()
        require(element("portfolio-home", in: app))

        navigate("o", in: app)
        require(app.staticTexts["1 open · 0 started"])
        navigate("i", in: app)
        require(app.staticTexts["Triage inbox"])
        navigate("t", in: app)
        require(app.staticTexts["Overdue"])
        require(app.staticTexts["Due today"])
        navigate("u", in: app)
        require(app.staticTexts["2026-01-03"])
        require(app.staticTexts["Ship tomorrow"])
        navigate("p", in: app)
        require(element("portfolio-home", in: app))

        openPalette(in: app).typeText("Projects")
        app.typeKey(XCUIKeyboardKey.return, modifierFlags: [])
        require(element("projects-screen", in: app))
        let project = app.buttons["Release"].firstMatch
        require(project)
        project.click()
        require(app.staticTexts["Ship tomorrow"])
        let board = app.radioButtons["Board"].firstMatch
        require(board)
        board.click()
        require(app.staticTexts["Backlog"])
        require(app.staticTexts["In review"])
        app.typeKey("j", modifierFlags: [])
        require(app.menuButtons["Move selected task"])
    }

    @MainActor
    func testTaskDetailAndUnsyncedReviewKeepDrafts() {
        let app = launchWorkspace()
        require(element("portfolio-home", in: app))
        navigate("i", in: app)
        require(app.staticTexts["Triage inbox"])
        app.typeKey("j", modifierFlags: [])
        app.typeKey("k", modifierFlags: [])
        app.typeKey("e", modifierFlags: [])
        let title = app.textFields["task-title"]
        require(title)
        require(app.staticTexts["Recorded a WorkLog"])
        require(app.buttons["Copy note"])
        title.click()
        title.typeKey("a", modifierFlags: .command)
        title.typeText("queue local draft")
        XCTAssertEqual(title.value as? String, "queue local draft")
        app.buttons["Save edits"].click()
        require(app.buttons["Review changes"])

        app.typeKey("q", modifierFlags: [])
        let capture = element("quick-add-text", in: app)
        require(capture)
        capture.click()
        capture.typeText("quick capture with g t")
        XCTAssertEqual(capture.value as? String, "quick capture with g t")
        app.buttons["Add task"].click()
        require(app.buttons["unsynced-badge"])
        app.buttons["unsynced-badge"].click()
        require(app.buttons["Fix quick add"])
        require(app.buttons["Copy local change"].firstMatch)
        let review = app.buttons["Review server version"]
        require(review)
        review.click()
        require(app.buttons["Apply my edit"])
        XCTAssertEqual(title.value as? String, "queue local draft")
        require(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Server-side title")).firstMatch)
    }

    @MainActor
    private func launchWorkspace() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["--workspace-ui-test", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launchEnvironment = ["TASKOID_TEST_SNAPSHOT": Self.snapshot(title: "Triage inbox", version: 1),
                                 "TASKOID_TEST_CONFLICT": Self.snapshot(title: "Server-side title", version: 2),
                                 "TASKOID_TEST_OVERVIEW": Self.overview]
        app.launch()
        return app
    }

    @MainActor
    private func openPalette(in app: XCUIApplication) -> XCUIElement {
        app.typeKey("k", modifierFlags: .command)
        let field = app.textFields["palette-search"]
        require(field)
        return field
    }

    @MainActor
    private func navigate(_ key: String, in app: XCUIApplication) {
        app.typeKey("g", modifierFlags: [])
        app.typeKey(key, modifierFlags: [])
    }

    @MainActor
    private func element(_ id: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    @MainActor
    private func require(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 8), "\(element)", file: file, line: line)
    }

    private static let overview = """
        {"projects":[{"id":"release","key":"REL","name":"Release","openCount":1,"startedCount":0,
        "lastActivityAt":"2026-01-01T10:00:00Z"}],"epics":[],"needsDecision":[],"blocked":[],"activeWorkLogs":[],"unroutedWorkLogs":[]}
        """

    private static func snapshot(title: String, version: Int) -> String {
        let date = "2026-01-01T10:00:00Z"
        func project(_ id: String, _ key: String, _ name: String, inbox: Bool) -> String {
            """
            {"id":"\(id)","key":"\(key)","name":"\(name)","isInbox":\(inbox),"sensitivity":"normal","description":"",
             "color":"gray","estimateScheme":"count","createdAt":"\(date)","updatedAt":"\(date)","version":1}
            """
        }
        func status(_ id: String, _ project: String, _ name: String, _ category: String, rank: String = "a") -> String {
            """
            {"id":"\(id)","projectId":"\(project)","name":"\(name)","category":"\(category)","color":"gray","rank":"\(rank)","isDefault":false}
            """
        }
        func task(_ id: String, _ name: String, _ project: String, _ status: String, due: String?, version: Int = 1) -> String {
            let dueValue = due.map { "{\"kind\":\"date\",\"on\":\"\($0)\"}" } ?? "null"
            return """
            {"id":"\(id)","title":"\(name)","description":"","projectId":"\(project)","statusId":"\(status)","rank":"\(id)",
             "statusCategory":"unstarted","ref":"T-\(id)","priority":2,"blocked":false,"labelIds":[],"externalRefs":[],
             "createdAt":"\(date)","updatedAt":"\(date)","createdBy":"test-owner","createdByActorId":"actor","tenantId":"ui-tests",
             "updatedByActorId":"actor","workspaceId":"test-workspace","due":\(dueValue),"version":\(version)}
            """
        }
        let projects = [project("inbox", "INB", "Inbox", inbox: true), project("release", "REL", "Release", inbox: false)]
        let statuses = [status("inbox-open", "inbox", "Open", "unstarted"), status("backlog", "release", "Backlog", "unstarted"),
                        status("review", "release", "In review", "started", rank: "b")]
        let tasks = [task("1", title, "inbox", "inbox-open", due: "2026-01-01", version: version),
                     task("2", "Due today", "release", "backlog", due: "2026-01-02"),
                     task("3", "Ship tomorrow", "release", "backlog", due: "2026-01-03")]
        return """
        {"seq":"\(version)","snapshot":{
          "workspace":{"id":"test-workspace","name":"Test workspace","slug":"ui-tests","timezone":"UTC","weekStart":1,"locale":"en","createdAt":"\(date)"},
          "projects":[\(projects.joined(separator: ","))],"statuses":[\(statuses.joined(separator: ","))],"tasks":[\(tasks.joined(separator: ","))],
          "sections":[],"labels":[],"epics":[],"comments":[],"taskRelations":[]}}
        """
    }
}
