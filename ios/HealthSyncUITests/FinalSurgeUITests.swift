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

    func testConnectShareAndDisconnect() {
        let app = launch(["-finalSurge"])
        openSheet(app)
        signIn(app, password: "ui-test-password")
        XCTAssertTrue(app.buttons["finalSurgeDisconnect"].waitForExistence(timeout: 10))
        let share = app.switches["finalSurgeShare"]
        XCTAssertTrue(share.waitForExistence(timeout: 5))
        XCTAssertEqual(share.value as? String, "0", "sharing with AI must start off")
        // Tap the switch itself: tapping the row's label does not toggle it.
        if share.switches.firstMatch.exists { share.switches.firstMatch.tap() } else { share.tap() }
        expectation(for: NSPredicate(format: "value == '1'"), evaluatedWith: share)
        waitForExpectations(timeout: 5)
        app.buttons["finalSurgeDisconnect"].tap()
        let confirm = app.sheets.buttons["Disconnect"].exists ? app.sheets.buttons["Disconnect"] : app.buttons["Disconnect"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 3))
        confirm.tap()
        XCTAssertTrue(app.textFields["finalSurgeEmail"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["finalSurgeDisconnect"].exists)
    }
}
