import XCTest

/// Strava on Home and its sheet, against the fake backend (`-strava` offers it and connects at once; `-stravaFull` is a full pilot).
final class StravaUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTesting", "-onboarded"] + extra
        app.launch()
        return app
    }

    private func openSheet(_ app: XCUIApplication) {
        let row = app.buttons["strava"]
        if !row.waitForExistence(timeout: 10) { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func scrollTo(_ app: XCUIApplication, _ e: XCUIElement) {
        var tries = 0
        while !e.isHittable && tries < 6 { app.swipeUp(); tries += 1 }
    }

    func testStravaIsHiddenUntilOffered() {
        let app = launch()
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["strava"].exists)
    }

    func testConsentThenConnectSettingsAndDisconnect() {
        let app = launch(["-strava"])
        openSheet(app)
        // What is sent and to whom comes before the connect button.
        XCTAssertTrue(app.staticTexts[Self.consentWho].waitForExistence(timeout: 5))
        let connect = app.buttons["stravaConnect"]
        scrollTo(app, connect)
        connect.tap()

        XCTAssertTrue(element(app, "stravaStatus").waitForExistence(timeout: 10))
        // Choose workout types: only the person's own types are listed.
        let choose = app.buttons["Choose workout types"]
        scrollTo(app, choose)
        choose.tap()
        let running = app.switches["stravaType.Running"]
        XCTAssertTrue(running.waitForExistence(timeout: 5))
        XCTAssertTrue(app.switches["stravaType.Cycling"].exists)
        XCTAssertFalse(app.switches["stravaType.Downhill Skiing"].exists)

        // Turning off the Apple skip shows the duplicate warning.
        let skip = app.switches["stravaSkipApple"]
        scrollTo(app, skip)
        XCTAssertTrue(skip.waitForExistence(timeout: 5))
        // The switch itself sits at the right end of the row.
        skip.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        XCTAssertTrue(app.staticTexts[Self.duplicateWarning].waitForExistence(timeout: 5))

        let disconnect = app.buttons["stravaDisconnect"]
        scrollTo(app, disconnect)
        disconnect.tap()
        let confirm = app.sheets.buttons["Disconnect"].exists ? app.sheets.buttons["Disconnect"] : app.buttons["Disconnect"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 3))
        confirm.tap()
        XCTAssertTrue(app.buttons["stravaConnect"].waitForExistence(timeout: 5))
    }

    func testFullPilotSaysSo() {
        let app = launch(["-stravaFull"])
        openSheet(app)
        let connect = app.buttons["stravaConnect"]
        XCTAssertTrue(connect.waitForExistence(timeout: 5))
        scrollTo(app, connect)
        connect.tap()
        XCTAssertTrue(element(app, "stravaError").waitForExistence(timeout: 5))
        XCTAssertFalse(element(app, "stravaStatus").exists)
    }

    static let consentWho = "Who gets it: Strava, Inc. in the United States. Strava decides how it uses your workouts under its own privacy policy."
    static let duplicateWarning = "Turn off Strava’s own Apple Health upload in the Strava app, or you may get duplicate workouts or lose Fitness+ details."
}
