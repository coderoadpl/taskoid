import XCTest

@MainActor
final class WorkspaceUITests: XCTestCase {
    func testPortfolioAgendaProjectBoardAndWorkLogTimeline() {
        let app = launch()
        XCTAssertTrue(app.navigationBars["Portfolio"].waitForExistence(timeout: 10))
        tab("Overview", in: app).tap()
        XCTAssertTrue(app.staticTexts["Release planning"].waitForExistence(timeout: 5))
        tab("Inbox", in: app).tap()
        XCTAssertTrue(app.buttons["task-inbox-task"].waitForExistence(timeout: 5))
        agenda("Today", in: app).tap()
        XCTAssertTrue(app.buttons["task-today-task"].waitForExistence(timeout: 5))
        agenda("Upcoming", in: app).tap()
        XCTAssertTrue(app.buttons["task-next-task"].waitForExistence(timeout: 5))
        openProject(in: app)
        XCTAssertTrue(app.buttons["task-today-task"].waitForExistence(timeout: 5))
        app.segmentedControls.buttons["Board"].tap()
        XCTAssertTrue(app.staticTexts["To do"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["task-today-task"].tap()
        XCTAssertTrue(app.textFields["task-title"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["task-title"].value as? String, "Prepare release")
        let first = app.staticTexts["Started verification"]
        let second = app.staticTexts["Recorded a WorkLog"]
        reveal(second, in: app)
        XCTAssertTrue(first.exists)
        XCTAssertLessThan(first.frame.minY, second.frame.minY)
        let thread = app.buttons["Open thread"]
        reveal(thread, in: app)
        thread.tap()
        app.buttons["Done"].tap()
        let opened = app.staticTexts["fixture-opened-url"]
        XCTAssertTrue(opened.waitForExistence(timeout: 5))
        XCTAssertEqual(opened.label, "https://example.test/threads/fixture")
    }

    func testOfflineSwipesCompleteAndReopenAndBoardMoveQueues() {
        let app = launch(offline: true)
        tab("Inbox", in: app).tap()
        let inbox = app.buttons["task-inbox-task"]
        XCTAssertTrue(inbox.waitForExistence(timeout: 10))
        inbox.swipeRight()
        app.buttons["Complete"].tap()
        XCTAssertTrue(inbox.waitForNonExistence(timeout: 5))
        openProject(in: app)
        let closed = app.buttons["task-done-task"]
        XCTAssertTrue(closed.waitForExistence(timeout: 5))
        reveal(closed, in: app)
        closed.swipeRight()
        app.buttons["Reopen"].tap()

        app.segmentedControls.buttons["Board"].tap()
        let move = app.buttons["move-today-task"]
        reveal(move, in: app)
        move.tap()
        app.buttons["Doing"].tap()
        let unsynced = app.buttons["unsynced-button"]
        XCTAssertTrue(unsynced.waitForExistence(timeout: 5))
        let threeQueued = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "3"), object: unsynced)
        XCTAssertEqual(XCTWaiter.wait(for: [threeQueued], timeout: 5), .completed)
        unsynced.tap()
        XCTAssertTrue(app.staticTexts["Unsynced changes"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Complete task"].exists)
        XCTAssertTrue(app.staticTexts["Reopen task"].exists)
        XCTAssertTrue(app.staticTexts["Edit task"].exists)
    }

    func testScheduleUsesTheDueEditorAndOffersReviewAfterServerConflict() {
        let app = launch()
        tab("Inbox", in: app).tap()
        let task = app.buttons["task-inbox-task"]
        XCTAssertTrue(task.waitForExistence(timeout: 10))
        task.swipeLeft()
        app.buttons["Schedule"].tap()
        XCTAssertTrue(app.buttons["Save due date"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["task-due-picker"].firstMatch.exists)
        app.buttons["Save due date"].tap()
        let review = app.buttons["Review changes"]
        XCTAssertTrue(review.waitForExistence(timeout: 8))
        review.tap()
        app.buttons["Review server version"].tap()
        XCTAssertTrue(app.staticTexts["Current server version"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["task-title"].value as? String, "Server-side triage")
    }

    func testSearchOpensATaskWithItsDescriptionAndKeepsAnOfflineComment() {
        let app = launch(offline: true)
        tab("Inbox", in: app).tap()
        XCTAssertTrue(app.buttons["task-inbox-task"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.navigationBars.buttons.matching(NSPredicate(format: "label IN %@", ["Quick add", "Quick Capture"])).count, 1)
        app.buttons["search-button"].tap()
        let field = app.textFields["search-field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("supplier")
        let match = app.buttons["search-task-inbox-task"]
        XCTAssertTrue(match.waitForExistence(timeout: 5))
        keepScreenshot("search-results", of: app)
        match.tap()
        let description = app.descendants(matching: .any)["task-description"].firstMatch
        XCTAssertTrue(description.waitForExistence(timeout: 5))
        XCTAssertEqual(description.value as? String, "Call the supplier")
        keepScreenshot("task-description", of: app)
        let comment = app.descendants(matching: .any)["task-comment"].firstMatch
        reveal(comment, in: app)
        comment.tap()
        comment.typeText("Left a voicemail")
        let post = app.buttons["Post comment"]
        XCTAssertTrue(post.isHittable)
        post.tap()
        XCTAssertTrue(app.staticTexts["Left a voicemail"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Pending sync"].waitForExistence(timeout: 5))
        keepScreenshot("pending-comment", of: app)
        app.buttons["Done"].tap()
        XCTAssertEqual(app.buttons["unsynced-button"].value as? String, "1")
    }

    func testSearchOpensAProject() {
        let app = launch(offline: true)
        app.buttons["search-button"].tap()
        let field = app.textFields["search-field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("planning")
        let match = app.buttons["search-project-release"]
        XCTAssertTrue(match.waitForExistence(timeout: 5))
        match.tap()
        XCTAssertTrue(app.buttons["task-today-task"].waitForExistence(timeout: 5))
        XCTAssertTrue(field.waitForNonExistence(timeout: 5))
    }

    func testQuickCaptureSavesRawTextOnlyAfterTappingSave() {
        let app = launch(offline: true)
        let capture = app.buttons["quick-capture-button"]
        XCTAssertTrue(capture.waitForExistence(timeout: 5))
        capture.tap()
        let input = app.descendants(matching: .any)["quick-add-text"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        input.tap()
        input.typeText("Capture from iOS")
        let save = app.buttons["quick-add-save"]
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true AND label == %@", "Save offline"), object: save)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 5), .completed)
        XCTAssertFalse(app.buttons["unsynced-button"].exists)
        save.tap()
        XCTAssertTrue(app.staticTexts["Saved on this device"].waitForExistence(timeout: 5))
        app.buttons["quick-add-close"].tap()
        let unsynced = app.buttons["unsynced-button"]
        XCTAssertTrue(unsynced.waitForExistence(timeout: 5))
        XCTAssertEqual(unsynced.value as? String, "1")
        tab("Inbox", in: app).tap()
        let row = app.buttons["unsent-task"]
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertTrue(row.label.contains("Capture from iOS") && row.label.contains("Pending sync"), row.label)
        keepScreenshot("offline-task-in-inbox", of: app)
        row.tap()
        XCTAssertTrue(app.staticTexts["Unsynced changes"].waitForExistence(timeout: 5))
    }

    func testOverviewRowsOpenTheEpicInspectorAndWorkLogDetail() {
        let app = launch()
        tab("Overview", in: app).tap()
        for id in ["active-log", "unrouted-log"] {
            let row = app.buttons["overview-worklog-\(id)"]
            XCTAssertTrue(row.waitForExistence(timeout: 5))
            reveal(row, in: app)
            row.tap()
            XCTAssertTrue(app.staticTexts["Recorded a WorkLog"].waitForExistence(timeout: 5))
            keepScreenshot("overview-\(id)", of: app)
            app.buttons["Close"].tap()
            XCTAssertTrue(app.staticTexts["Recorded a WorkLog"].waitForNonExistence(timeout: 5))
        }
        let epic = app.buttons["overview-epic-epic"]
        reveal(epic, in: app)
        keepScreenshot("overview-rows", of: app)
        epic.tap()
        XCTAssertTrue(app.staticTexts["Everything needed for launch day"].waitForExistence(timeout: 5))
        keepScreenshot("overview-epic-inspector", of: app)
        app.buttons["Close inspector"].tap()
        XCTAssertTrue(app.navigationBars["Portfolio"].waitForExistence(timeout: 5))
    }

    func testAddDeepLinkPrefillsWithoutWriting() throws {
        let app = launch(offline: true)
        let url = try XCTUnwrap(URL(string: "taskoid://add?title=Test"))
        XCUIDevice.shared.system.open(url)
        let title = app.descendants(matching: .any)["linked-capture-title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        XCTAssertEqual(title.value as? String, "Test")
        XCTAssertTrue(app.buttons["Add task"].isEnabled)
        app.buttons["Cancel"].tap()
        XCTAssertTrue(title.waitForNonExistence(timeout: 5))
        XCTAssertFalse(app.buttons["unsynced-button"].exists)
    }

    private func keepScreenshot(_ name: String, of app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func tab(_ title: String, in app: XCUIApplication) -> XCUIElement {
        let button = app.tabBars.buttons[title].firstMatch
        return button.exists ? button : app.buttons[title].firstMatch
    }

    private func agenda(_ title: String, in app: XCUIApplication) -> XCUIElement {
        let button = app.segmentedControls.buttons[title].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 5))
        return button
    }

    private func openProject(in app: XCUIApplication) {
        tab("Projects", in: app).tap()
        let project = app.buttons["project-release"]
        XCTAssertTrue(project.waitForExistence(timeout: 5))
        project.tap()
    }

    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<4 {
            if element.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(element.isHittable)
    }

    private func launch(offline: Bool = false) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment = [
            "TASKOID_IOS_WORKSPACE_FIXTURE": offline ? "offline" : "online",
            "TASKOID_TEST_SNAPSHOT": Self.snapshot(version: 1, inboxTitle: "Triage inbox"),
            "TASKOID_TEST_CONFLICT": Self.snapshot(version: 2, inboxTitle: "Server-side triage"),
            "TASKOID_TEST_OVERVIEW": """
            {"projects":[{"id":"release","key":"REL","name":"Release planning","color":"gray","openCount":2,"startedCount":0,"lastActivityAt":"2026-01-02T00:00:00Z"}],
             "blocked":[],"needsDecision":[],
             "epics":[{"id":"epic","ref":"E-1","name":"Launch the app","state":"active",
                       "progress":{"total":2,"notStarted":1,"started":0,"completed":1,"cancelled":0,"percent":50,"points":null}}],
             "activeWorkLogs":[{"id":"active-log","agentKind":"codex","projectId":"release","taskIds":["today-task"],"host":"studio",
                                "lastActivityAt":"2026-01-02T00:00:00Z","open":{"kind":"copy","text":"codex","label":"Copy"}}],
             "unroutedWorkLogs":[{"id":"unrouted-log","agentKind":"codex","state":"active","displayState":"active","host":"studio",
                                  "title":"Loose session","lastActivityAt":"2026-01-02T00:00:00Z",
                                  "open":{"kind":"copy","text":"codex","label":"Copy"}}]}
            """,
        ]
        app.launch()
        XCTAssertTrue(tab("Inbox", in: app).waitForExistence(timeout: 10), app.debugDescription)
        return app
    }

    private static func snapshot(version: Int, inboxTitle: String) -> String {
        let timestamp = "2026-01-02T00:00:00Z"
        func project(_ id: String, _ key: String, _ title: String, inbox: Bool = false) -> String {
            """
            {"id":"\(id)","key":"\(key)","name":"\(title)","isInbox":\(inbox),"sensitivity":"normal","description":"",
             "color":"gray","estimateScheme":"count","createdAt":"\(timestamp)","updatedAt":"\(timestamp)","version":1}
            """
        }
        func status(_ id: String, _ project: String, _ title: String, _ category: String, _ rank: String) -> String {
            """
            {"id":"\(id)","projectId":"\(project)","name":"\(title)","category":"\(category)","color":"gray","rank":"\(rank)","isDefault":false}
            """
        }
        func task(_ id: String, _ ref: String, _ title: String, _ project: String, _ status: String, _ category: String,
                  _ rank: String, description: String = "", due: String = "null") -> String {
            """
            {"id":"\(id)","ref":"\(ref)","title":"\(title)","description":"\(description)","projectId":"\(project)","statusId":"\(status)","rank":"\(rank)",
             "statusCategory":"\(category)","priority":2,"blocked":false,"labelIds":[],"externalRefs":[],
             "createdAt":"\(timestamp)","updatedAt":"\(timestamp)","createdBy":"owner","createdByActorId":"actor","tenantId":"acme",
             "updatedByActorId":"actor","workspaceId":"test-workspace","due":\(due),"version":\(version)}
            """
        }
        let projects = [project("inbox", "INB", "Inbox", inbox: true), project("release", "REL", "Release planning")]
        let statuses = [status("inbox-todo", "inbox", "To do", "unstarted", "a"),
                        status("todo", "release", "To do", "unstarted", "a"),
                        status("doing", "release", "Doing", "started", "b"),
                        status("done", "release", "Done", "completed", "c")]
        let tasks = [task("inbox-task", "INB-1", inboxTitle, "inbox", "inbox-todo", "unstarted", "a", description: "Call the supplier"),
                     task("today-task", "REL-1", "Prepare release", "release", "todo", "unstarted", "a",
                          due: #"{"kind":"date","date":"2026-01-02"}"#),
                     task("next-task", "REL-2", "Review handoff", "release", "doing", "started", "b",
                          due: #"{"kind":"date","date":"2026-01-03"}"#),
                     task("done-task", "REL-3", "Archive checklist", "release", "done", "completed", "c")]
        return """
        {"seq":"\(version)","snapshot":{
          "workspace":{"id":"test-workspace","name":"Test workspace","slug":"ui-tests","timezone":"UTC","weekStart":1,"locale":"en","createdAt":"\(timestamp)"},
          "projects":[\(projects.joined(separator: ","))],"statuses":[\(statuses.joined(separator: ","))],
          "tasks":[\(tasks.joined(separator: ","))],"epics":[],"labels":[],"sections":[],"taskRelations":[],"comments":[]}}
        """
    }
}
