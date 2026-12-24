import XCTest

final class PortfolioUITests: XCTestCase {
    private static let epic = "portfolio-epic-epc_01arz3ndektsv4rrffq69g5fav"

    @MainActor
    func testSavedPortfolioIsVisibleOfflineAndStillOpensTheInspector() {
        let app = launchPortfolio(offline: true)
        XCTAssertTrue(app.staticTexts["Offline · Saved"].waitForExistence(timeout: 10))
        let epic = app.buttons[Self.epic]
        XCTAssertTrue(epic.waitForExistence(timeout: 5))
        XCTAssertTrue(epic.label.contains("Prepare the late January release"))
        XCTAssertTrue(epic.label.contains("Blocked"))
        XCTAssertTrue(epic.label.contains("Derived end"))
        XCTAssertTrue(app.windows.firstMatch.frame.contains(epic.frame))
        attachScreenshot("Saved Portfolio", app: app)
        epic.tap()
        let presentation = app.windows.firstMatch.frame.width >= 700 ? "epic-inspector-column" : "epic-inspector-sheet"
        XCTAssertTrue(app.descendants(matching: .any)[presentation].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Close inspector"].exists)
        attachScreenshot("Epic Inspector", app: app)
    }

    @MainActor
    func testOpenThreadHandsTheHTTPSURLToTheEnvironmentOpener() {
        let app = launchPortfolio(offline: false)
        let epic = app.buttons[Self.epic]
        XCTAssertTrue(epic.waitForExistence(timeout: 10))
        epic.tap()
        let open = app.buttons["Open thread"]
        XCTAssertTrue(open.waitForExistence(timeout: 5))
        if !open.isHittable { app.swipeUp() }
        open.tap()
        app.buttons["Close inspector"].tap()
        let opened = app.staticTexts["fixture-opened-url"]
        XCTAssertTrue(opened.waitForExistence(timeout: 5))
        XCTAssertEqual(opened.label, "https://app.t3.codes/threads/test-env/test-thread")
    }

    @MainActor
    private func attachScreenshot(_ name: String, app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    private func launchPortfolio(offline: Bool) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launchEnvironment["TASKOID_IOS_PORTFOLIO_FIXTURE"] = offline ? "offline" : "online"
        app.launch()
        return app
    }
}
