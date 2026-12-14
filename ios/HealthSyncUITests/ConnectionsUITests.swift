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

    /// Home has one button: "Connect your AI" before any AI is set up, "Connections" after. Both open Connections.
    private func openConnections(_ app: XCUIApplication) {
        let button = app.buttons.matching(NSPredicate(format: "identifier IN %@", ["connectionsButton", "connectYourAI"])).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        button.tap()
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
        // Back on Connections, Intervals.icu is on (it moves to the top of Data in).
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

    /// One button on Home: "Connect your AI" until an AI is set up, then "Connections" for good; no AI buttons.
    func testHomeHasOneButton() {
        var app = launch(["-connections", "-noAutoSetUp"])
        XCTAssertTrue(app.buttons["connectYourAI"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["connectionsButton"].exists)
        app.terminate()
        app = launch(["-connections", "-claudeSetUp", "-chatgptSetUp"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["connectYourAI"].exists)
        XCTAssertFalse(app.buttons["openAI.claude"].exists, "the AI is opened from the link that shows after copying")
        app.buttons["askCopy"].tap()
        XCTAssertTrue(app.buttons["openAI.claude"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["openAI.chatgpt"].exists)
    }

    /// No "Connected" group: Apple Health says On at the top of Data in, and what is on leads its own group.
    func testConnectedServicesLeadTheirGroup() {
        let app = launch(["-connections", "-claudeSetUp", "-intervalsConnected", "-finalSurge", "-stravaConnected"])
        openConnections(app)
        XCTAssertFalse(app.staticTexts["Connected"].exists)
        let health = app.descendants(matching: .any)["connection.apple_health"].firstMatch
        XCTAssertTrue(health.waitForExistence(timeout: 5))
        XCTAssertTrue(health.label.contains("On"), health.label)
        let claude = app.descendants(matching: .any)["connection.claude"].firstMatch
        let chatgpt = app.descendants(matching: .any)["connection.chatgpt"].firstMatch
        XCTAssertLessThan(claude.frame.minY, chatgpt.frame.minY, "a set-up AI comes first")
        let icu = app.descendants(matching: .any)["connection.intervals"].firstMatch
        let fs = app.descendants(matching: .any)["connection.final_surge"].firstMatch
        let garmin = app.descendants(matching: .any)["connection.garmin"].firstMatch
        XCTAssertLessThan(health.frame.minY, icu.frame.minY)
        XCTAssertLessThan(icu.frame.minY, fs.frame.minY, "on before connectable")
        XCTAssertLessThan(fs.frame.minY, garmin.frame.minY, "connectable before Request")
    }

    func testPullDebug() {
        continueAfterFailure = true
        let app = launch(["-connections", "-claudeSetUp", "-slowPull", "-pullDebug"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        let dbg = app.staticTexts["pullDebug"]
        XCTFail("PULLDEBUG start exists=\(dbg.exists) label=\(dbg.exists ? dbg.label : "-")")
        let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25))
        top.press(forDuration: 0.05, thenDragTo: top.withOffset(CGVector(dx: 0, dy: 300)), withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTFail("PULLDEBUG after slow label=\(dbg.exists ? dbg.label : "-") status=\(app.buttons["homeStatus"].label)")
        app.swipeDown()
        XCTFail("PULLDEBUG after swipe label=\(dbg.exists ? dbg.label : "-") status=\(app.buttons["homeStatus"].label)")
        XCTFail("PULLDEBUG tree \(app.debugDescription.prefix(1500).replacingOccurrences(of: "\n", with: " | "))")
    }
}
