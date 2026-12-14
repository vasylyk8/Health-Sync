import XCTest

/// The Connections screen and new home against the fake backend (`-connections` switches them on). Checks the scope's
/// definition of done: today's sheets open from the hub unchanged, the AI setup still starts, a switched-off service
/// isn't connectable, and Home is unchanged with the switch off.
final class ConnectionsUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func launch(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTesting", "-onboarded", "-noSpecialEdition"] + extra
        app.launch()
        return app
    }

    private func openConnections(_ app: XCUIApplication) {
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
    }

    /// Scrolls the list until the row exists and can be tapped.
    private func row(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        let el = app.descendants(matching: .any)[id].firstMatch
        for _ in 0..<6 where !(el.exists && el.isHittable) { app.swipeUp() }
        XCTAssertTrue(el.waitForExistence(timeout: 3), id)
        return el
    }

    func testSwitchOffKeepsTodaysHome() {
        let app = launch(["-strava", "-finalSurge", "-intervals"])
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["intervals"].exists)
        XCTAssertFalse(app.buttons["connectYourAI"].exists)
        XCTAssertFalse(app.buttons["connectionsButton"].exists)
    }

    func testIntervalsOpensItsOwnSheetFromConnections() {
        let app = launch(["-connections", "-intervals"])
        openConnections(app)
        row(app, "connection.intervals").tap()
        XCTAssertTrue(app.buttons["intervalsConnect"].waitForExistence(timeout: 10))
        app.buttons["intervalsConnect"].tap()
        XCTAssertTrue(app.buttons["intervalsDisconnect"].waitForExistence(timeout: 10))
        app.buttons["intervalsDone"].tap()
        // Back on Connections, Intervals.icu has moved up to Connected.
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["connection.intervals"].firstMatch.label.contains("Brings in your planned workouts"))
    }

    func testStravaAndFinalSurgeOpenTheirSheets() {
        let app = launch(["-connections", "-strava", "-finalSurge"])
        openConnections(app)
        row(app, "connection.final_surge").tap()
        XCTAssertTrue(app.textFields["finalSurgeEmail"].waitForExistence(timeout: 10))
        app.swipeDown(velocity: .fast)
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 5))
        row(app, "connection.strava").tap()
        XCTAssertTrue(app.buttons["stravaDone"].waitForExistence(timeout: 10))
    }

    func testSwitchedOffServiceIsNotConnectable() {
        // Intervals.icu isn't offered to this account: its row asks for a Request, never Connect.
        let app = launch(["-connections"])
        openConnections(app)
        let icu = row(app, "connection.intervals")
        XCTAssertTrue(icu.label.contains("not in KROK yet"), icu.label)
        XCTAssertTrue(icu.buttons["Request"].exists)
        icu.buttons["Request"].tap()
        XCTAssertTrue(icu.staticTexts["Requested"].waitForExistence(timeout: 5))
    }

    func testYourAIStartsTheUsualSetup() {
        let app = launch(["-connections", "-noAutoSetUp"])
        XCTAssertTrue(app.buttons["connectYourAI"].waitForExistence(timeout: 10))
        app.buttons["connectYourAI"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        app.descendants(matching: .any)["connection.claude"].firstMatch.tap()
        XCTAssertTrue(app.buttons["consentContinue"].waitForExistence(timeout: 10))
    }
}
