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
        XCTAssertEqual(connect.label, "Connect with Strava", "Strava's official button reads as its words")
        capture(app, "review-strava-connect-button")
        connect.tap()

        XCTAssertTrue(element(app, "stravaStatus").waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["stravaDone"].exists, "nothing changed yet: Done")
        XCTAssertFalse(app.buttons["stravaSave"].exists)
        // "Automatically sync": Some workouts lists the person's own types inside the same box.
        XCTAssertFalse(app.switches["stravaType.Running"].exists, "no type list while All workouts is chosen")
        let some = app.buttons["Some workouts"]
        scrollTo(app, some)
        some.tap()
        // A change waits for Save; Cancel appears.
        XCTAssertTrue(app.buttons["stravaSave"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["stravaCancel"].exists)
        XCTAssertFalse(app.buttons["stravaDone"].exists)
        let running = app.switches["stravaType.Running"]
        XCTAssertTrue(scrollTo(app, running))
        // Tap the switch itself (the right end of the row): a tap on the label does not flip it on newer iOS.
        running.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        XCTAssertEqual(running.value as? String, "1", "Running is ticked")
        XCTAssertTrue(scrollTo(app, app.switches["stravaType.Cycling"]))
        XCTAssertFalse(app.switches["stravaType.Downhill Skiing"].exists)
        XCTAssertFalse(app.switches["stravaKrokLine"].exists, "the KROK line is always on")
        XCTAssertFalse(app.staticTexts["Compatible with Strava"].exists, "no brand line on the connected screen")
        app.swipeDown()
        sleep(1)
        capture(app, "review-strava-settings-unsaved")

        // Cancel asks first; keeping the edits leaves Save in place. (Newer iOS shows the question as a pop-over without
        // its cancel button: tapping outside it keeps editing.)
        app.buttons["stravaCancel"].tap()
        let discard = app.buttons["Discard changes"].firstMatch
        XCTAssertTrue(discard.waitForExistence(timeout: 5))
        sleep(1)
        capture(app, "review-strava-discard")
        let keep = app.buttons["Keep editing"].firstMatch
        if keep.exists && keep.isHittable {
            keep.tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
        }
        XCTAssertTrue(discard.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["stravaSave"].waitForExistence(timeout: 3))
        XCTAssertTrue(scrollTo(app, running))
        XCTAssertEqual(running.value as? String, "1", "keeping the edits kept Running ticked")

        // Save closes the sheet; reopening shows the saved choice and Done again.
        app.buttons["stravaSave"].tap()
        XCTAssertTrue(app.buttons["strava"].waitForExistence(timeout: 10))
        openSheet(app)
        XCTAssertTrue(app.buttons["stravaDone"].waitForExistence(timeout: 5))
        XCTAssertTrue(scrollTo(app, app.switches["stravaType.Running"]), "Some workouts was saved")
        XCTAssertEqual(app.switches["stravaType.Running"].value as? String, "1")

        // Recent workouts: date, distance and the recording app; the run from before connecting can be synced by hand.
        let recentRow = element(app, "stravaRecent")
        XCTAssertTrue(scrollTo(app, recentRow))
        recentRow.tap()
        let runId = "0F0F0F0F-0000-4000-8000-000000000001"
        let sync = app.buttons["stravaSync.\(runId)"]
        XCTAssertTrue(sync.waitForExistence(timeout: 10))
        let detail = element(app, "stravaDetail.\(runId)")
        XCTAssertTrue(detail.label.contains("Runna"), "the recording app is named: \(detail.label)")
        XCTAssertTrue(detail.label.contains("5.0 km") || detail.label.contains("3.1 mi"), detail.label)
        XCTAssertTrue(element(app, "stravaCantSync.0F0F0F0F-0000-4000-8000-000000000002").exists)
        capture(app, "review-strava-recent")
        sync.tap()
        let synced = element(app, "stravaSynced.\(runId)")
        XCTAssertTrue(synced.waitForExistence(timeout: 10))
        XCTAssertFalse(sync.exists)
        capture(app, "review-strava-recent-synced")

        // Tapping a synced workout offers "Sync again"; the fake Strava still has it, so the row says so for a moment.
        element(app, "stravaRow.\(runId)").tap()
        // The question shows as a pop-over on newer iOS, an action sheet on older; take the button inside it.
        let inPopover = app.popovers.buttons["Sync again"].firstMatch, inSheet = app.sheets.buttons["Sync again"].firstMatch
        _ = inPopover.waitForExistence(timeout: 5) || inSheet.waitForExistence(timeout: 1)
        let again = inPopover.exists ? inPopover : inSheet.exists ? inSheet : app.buttons["Sync again"].firstMatch
        XCTAssertTrue(again.waitForExistence(timeout: 5))
        sleep(1)
        capture(app, "review-strava-sync-again")
        again.tap()
        XCTAssertTrue(element(app, "stravaAlready.\(runId)").waitForExistence(timeout: 10))
        capture(app, "review-strava-already")
        XCTAssertTrue(synced.waitForExistence(timeout: 10), "back to Synced")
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
