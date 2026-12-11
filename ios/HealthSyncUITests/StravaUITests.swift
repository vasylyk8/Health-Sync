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

    /// Rows below the fold of a Form are not in the accessibility tree until scrolled to (smaller phones).
    @discardableResult
    private func scrollTo(_ app: XCUIApplication, _ e: XCUIElement) -> Bool {
        var tries = 0
        while !(e.exists && e.isHittable) && tries < 8 { app.swipeUp(); tries += 1 }
        return e.waitForExistence(timeout: 2)
    }

    /// Back to the Strava screen. Newer Xcode versions may not list the back button under the navigation bar, so fall
    /// back to a button named after the screen, then to the edge swipe.
    private func goBack(_ app: XCUIApplication) {
        let disconnect = app.buttons["stravaDisconnect"]
        let inBar = app.navigationBars.buttons.firstMatch
        if inBar.waitForExistence(timeout: 2) && inBar.isHittable {
            inBar.tap()
        } else if app.buttons["Strava"].firstMatch.exists && app.buttons["Strava"].firstMatch.isHittable {
            app.buttons["Strava"].firstMatch.tap()
        } else if app.buttons["BackButton"].firstMatch.exists {
            app.buttons["BackButton"].firstMatch.tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.5))
                .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        }
        if !element(app, "stravaRecent").waitForExistence(timeout: 3) && !disconnect.exists {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.5))
                .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        }
    }

    /// A screenshot for review, exported from the test results by CI (attachments named review-*).
    private func capture(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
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
        XCTAssertTrue(element(app, "stravaConsent0").waitForExistence(timeout: 5))
        capture(app, "review-strava-consent")
        let connect = app.buttons["stravaConnect"]
        scrollTo(app, connect)
        connect.tap()

        XCTAssertTrue(element(app, "stravaStatus").waitForExistence(timeout: 10))
        // "Automatically sync": Some workouts shows the person's own types in their own box below.
        XCTAssertFalse(app.switches["stravaType.Running"].exists, "no type list while All workouts is chosen")
        let some = app.buttons["Some workouts"]
        scrollTo(app, some)
        some.tap()
        let running = app.switches["stravaType.Running"]
        XCTAssertTrue(scrollTo(app, running))
        XCTAssertTrue(scrollTo(app, app.switches["stravaType.Cycling"]))
        XCTAssertFalse(app.switches["stravaType.Downhill Skiing"].exists)
        XCTAssertFalse(app.switches["stravaSkipApple"].exists)
        XCTAssertFalse(app.switches["stravaKrokLine"].exists, "the KROK line is always on")
        capture(app, "review-strava-settings")

        // Recent workouts: the run from before connecting can be synced by hand; Strava's own copy can't.
        let recentRow = element(app, "stravaRecent")
        XCTAssertTrue(scrollTo(app, recentRow))
        recentRow.tap()
        let sync = app.buttons["stravaSync.0F0F0F0F-0000-4000-8000-000000000001"]
        XCTAssertTrue(sync.waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "stravaCantSync.0F0F0F0F-0000-4000-8000-000000000002").exists)
        capture(app, "review-strava-recent")
        sync.tap()
        XCTAssertTrue(element(app, "stravaSynced.0F0F0F0F-0000-4000-8000-000000000001").waitForExistence(timeout: 10))
        XCTAssertFalse(sync.exists)
        capture(app, "review-strava-recent-synced")
        goBack(app)

        let disconnect = app.buttons["stravaDisconnect"]
        scrollTo(app, disconnect)
        disconnect.tap()
        let confirm = app.sheets.buttons["Disconnect"].exists ? app.sheets.buttons["Disconnect"] : app.buttons["Disconnect"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 3))
        confirm.tap()
        XCTAssertTrue(element(app, "stravaConsent0").waitForExistence(timeout: 5))
        XCTAssertTrue(scrollTo(app, app.buttons["stravaConnect"]))
    }

    func testFullPilotSaysSo() {
        let app = launch(["-stravaFull"])
        openSheet(app)
        XCTAssertTrue(element(app, "stravaConsent0").waitForExistence(timeout: 5))
        let connect = app.buttons["stravaConnect"]
        XCTAssertTrue(scrollTo(app, connect))
        connect.tap()
        // The message sits at the top of the sheet.
        let error = element(app, "stravaError")
        var tries = 0
        while !error.exists && tries < 8 { app.swipeDown(); tries += 1 }
        XCTAssertTrue(error.waitForExistence(timeout: 5))
        XCTAssertFalse(element(app, "stravaStatus").exists)
    }
}
