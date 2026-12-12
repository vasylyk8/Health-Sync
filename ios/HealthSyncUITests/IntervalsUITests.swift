import XCTest

/// Intervals.icu on Home and its sheet, against the fake backend (`-intervals` offers it; signing in succeeds at once).
final class IntervalsUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTesting", "-onboarded"] + extra
        app.launch()
        return app
    }

    /// The chip is last in a row that can scroll sideways: swipe the row until it can be tapped.
    private func openSheet(_ app: XCUIApplication) {
        let chip = app.buttons["intervals"]
        if !chip.waitForExistence(timeout: 10) { app.swipeUp() }
        XCTAssertTrue(chip.waitForExistence(timeout: 5))
        if !chip.isHittable { app.scrollViews["servicesRow"].swipeLeft() }
        chip.tap()
        XCTAssertTrue(app.buttons["intervalsDone"].waitForExistence(timeout: 5))
    }

    private func capture(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testIntervalsIsHiddenUntilOffered() {
        let app = launch()
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["intervals"].exists)
    }

    /// Order on Home: Strava, Final Surge, Intervals.icu.
    func testChipsAreInOrder() {
        let app = launch(["-strava", "-finalSurge", "-intervals"])
        let strava = app.buttons["strava"], fs = app.buttons["finalSurge"], icu = app.buttons["intervals"]
        XCTAssertTrue(icu.waitForExistence(timeout: 10))
        XCTAssertLessThan(strava.frame.minX, fs.frame.minX)
        XCTAssertLessThan(fs.frame.minX, icu.frame.minX)
        XCTAssertEqual(icu.label, "Connect Intervals.icu")
    }

    func testConnectAndDisconnect() {
        let app = launch(["-intervals"])
        openSheet(app)
        sleep(1)
        capture(app, "review-intervals-connect")
        app.buttons["intervalsConnect"].tap()
        XCTAssertTrue(app.buttons["intervalsDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        capture(app, "review-intervals-connected")
        app.buttons["intervalsDisconnect"].tap()
        let confirm = app.sheets.buttons["Disconnect"].exists ? app.sheets.buttons["Disconnect"] : app.buttons["Disconnect"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 3))
        confirm.tap()
        XCTAssertTrue(app.buttons["intervalsConnect"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["intervalsDisconnect"].exists)
        app.buttons["intervalsDone"].tap()
        XCTAssertTrue(app.buttons["intervals"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons["intervals"].label, "Connect Intervals.icu")
    }
}
