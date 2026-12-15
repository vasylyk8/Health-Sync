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

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// Rows below the fold of a Form are not in the accessibility tree until scrolled to (smaller phones).
    @discardableResult
    private func scrollTo(_ app: XCUIApplication, _ e: XCUIElement) -> Bool {
        var tries = 0
        while !(e.exists && e.isHittable) && tries < 8 { app.swipeUp(); tries += 1 }
        return e.waitForExistence(timeout: 2)
    }

    /// Before connecting: what is read and what is sent; once connected: the plan, "Automatically sync", Recent workouts.
    func testConnectAndDisconnect() {
        let app = launch(["-intervals"])
        openSheet(app)
        XCTAssertTrue(element(app, "intervalsConsent2").waitForExistence(timeout: 5), "says what is sent, and to whom")
        sleep(1)
        capture(app, "review-intervals-connect")
        XCTAssertTrue(scrollTo(app, app.buttons["intervalsConnect"]))
        app.buttons["intervalsConnect"].tap()
        XCTAssertTrue(element(app, "intervalsStatus").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "intervalsMode").exists)
        sleep(1)
        capture(app, "review-intervals-connected")
        let disconnect = app.buttons["intervalsDisconnect"]
        XCTAssertTrue(scrollTo(app, disconnect))
        disconnect.tap()
        let confirm = app.sheets.buttons["Disconnect"].exists ? app.sheets.buttons["Disconnect"] : app.buttons["Disconnect"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 3))
        confirm.tap()
        XCTAssertTrue(app.buttons["intervalsConnect"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["intervalsDisconnect"].exists)
        app.buttons["intervalsDone"].tap()
        XCTAssertTrue(app.buttons["intervals"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons["intervals"].label, "Connect Intervals.icu")
    }

    /// Recent workouts: the run from before connecting can be sent by hand, and then reads Synced.
    func testRecentWorkoutsSyncByHand() {
        let app = launch(["-intervalsConnected"])
        openSheet(app)
        let recent = element(app, "intervalsRecent")
        XCTAssertTrue(scrollTo(app, recent))
        recent.tap()
        let runId = "0F0F0F0F-0000-4000-8000-000000000001"
        let sync = app.buttons["intervalsSync.\(runId)"]
        XCTAssertTrue(sync.waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "intervalsCantSync.0F0F0F0F-0000-4000-8000-000000000002").exists, "Strava's own copy is never sent")
        capture(app, "review-intervals-recent")
        sync.tap()
        XCTAssertTrue(element(app, "intervalsSynced.\(runId)").waitForExistence(timeout: 10))
        capture(app, "review-intervals-recent-synced")
    }

    /// The person unticked "activities" on Intervals.icu's page: sending says it's off and offers the sign-in again.
    func testSendingOffOffersConnectAgain() {
        let app = launch(["-intervalsSendOff"])
        openSheet(app)
        XCTAssertTrue(element(app, "intervalsSendOff").waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["intervalsConnect"].exists)
        XCTAssertFalse(element(app, "intervalsRecent").exists)
        sleep(1)
        capture(app, "review-intervals-send-off")
    }

    /// The person unticked the calendar on Intervals.icu's page: the plan says it isn't read and offers the sign-in again,
    /// while sending carries on.
    func testPlanOffOffersConnectAgain() {
        let app = launch(["-intervalsPlanOff"])
        openSheet(app)
        XCTAssertTrue(element(app, "intervalsStatus").waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["intervalsConnect"].exists)
        XCTAssertTrue(element(app, "intervalsMode").exists, "sending stays on")
        sleep(1)
        capture(app, "review-intervals-plan-off")
    }
}
