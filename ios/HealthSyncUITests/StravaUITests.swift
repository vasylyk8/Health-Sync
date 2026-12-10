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
        let connect = app.buttons["stravaConnect"]
        scrollTo(app, connect)
        connect.tap()

        XCTAssertTrue(element(app, "stravaStatus").waitForExistence(timeout: 10))
        // Choose workout types: only the person's own types are listed.
        let choose = app.buttons["Choose workout types"]
        scrollTo(app, choose)
        choose.tap()
        let running = app.switches["stravaType.Running"]
        XCTAssertTrue(scrollTo(app, running))
        XCTAssertTrue(scrollTo(app, app.switches["stravaType.Cycling"]))
        XCTAssertFalse(app.switches["stravaType.Downhill Skiing"].exists)
        // The Apple-workout switch is gone, and nothing is sent yet, so no empty "Recent" list.
        XCTAssertFalse(app.switches["stravaSkipApple"].exists)
        XCTAssertFalse(app.staticTexts["RECENT"].exists || app.staticTexts["Recent"].exists)
        XCTAssertTrue(scrollTo(app, app.switches["stravaKrokLine"]), "the KROK line can be turned off")

        // Past workouts: the run from before connecting can be sent by hand, then leaves the list.
        let pastRow = element(app, "stravaPast")
        XCTAssertTrue(scrollTo(app, pastRow))
        pastRow.tap()
        let send = app.buttons["stravaSend.0F0F0F0F-0000-4000-8000-000000000001"]
        XCTAssertTrue(send.waitForExistence(timeout: 10))
        send.tap()
        XCTAssertTrue(element(app, "stravaPastEmpty").waitForExistence(timeout: 10))
        app.navigationBars.buttons.element(boundBy: 0).tap()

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
