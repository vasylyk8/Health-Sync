import XCTest

/// Final Surge on Home and its sheet, against the fake backend (`-finalSurge` offers it; the fake accepts "ui-test-password").
final class FinalSurgeUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTesting", "-onboarded"] + extra
        app.launch()
        return app
    }

    private func openSheet(_ app: XCUIApplication) {
        let row = app.buttons["finalSurge"]
        if !row.waitForExistence(timeout: 10) { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        XCTAssertTrue(app.textFields["finalSurgeEmail"].waitForExistence(timeout: 5))
    }

    private func signIn(_ app: XCUIApplication, password: String) {
        let email = app.textFields["finalSurgeEmail"]
        email.tap()
        email.typeText("runner@example.com")
        let pw = app.secureTextFields["finalSurgePassword"]
        pw.tap()
        pw.typeText(password)
        app.buttons["finalSurgeConnect"].tap()
    }

    /// A screenshot for review, exported from the test results by CI (attachments named review-*).
    private func capture(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// Home with both lesser links (Final Surge, Strava) under the assistant buttons, for review.
    func testHomeLinksForReview() {
        let app = launch(["-finalSurge", "-strava"])
        XCTAssertTrue(app.buttons["finalSurge"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["strava"].exists)
        XCTAssertTrue(app.buttons["messageUsButton"].exists)
        capture(app, "review-home-links")
    }

    func testFinalSurgeIsHiddenUntilOffered() {
        let app = launch()
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["finalSurge"].exists)
    }

    func testWrongPasswordShowsTheReasonAndStoresNothing() {
        let app = launch(["-finalSurge"])
        openSheet(app)
        signIn(app, password: "wrong")
        XCTAssertTrue(app.staticTexts["finalSurgeError"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["finalSurgeDisconnect"].exists)
    }

    func testConnectAndDisconnect() {
        let app = launch(["-finalSurge"])
        openSheet(app)
        capture(app, "review-finalsurge-login")
        signIn(app, password: "ui-test-password")
        XCTAssertTrue(app.buttons["finalSurgeDisconnect"].waitForExistence(timeout: 10))
        capture(app, "review-finalsurge-connected")
        // Connecting is the choice to let the assistants read the plan: there is no separate switch.
        XCTAssertFalse(app.switches["finalSurgeShare"].exists)
        app.buttons["finalSurgeDisconnect"].tap()
        let confirm = app.sheets.buttons["Disconnect"].exists ? app.sheets.buttons["Disconnect"] : app.buttons["Disconnect"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 3))
        confirm.tap()
        XCTAssertTrue(app.textFields["finalSurgeEmail"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["finalSurgeDisconnect"].exists)
    }
}
