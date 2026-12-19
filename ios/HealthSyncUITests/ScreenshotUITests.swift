import XCTest

/// Screenshots of new or changed screens for the owner to review before merge: light mode, regular iPhone only.
/// ios-ci prints them into its log (names start with "review-"); `scripts/ci/review-shots.py` saves them as images.
/// When a change touches a screen, add or update its screenshot here (AGENTS.md, "Screen changes").
final class ScreenshotUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func launch(_ args: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTesting", "-onboarded", "-noSpecialEdition"] + args
        app.launch(); return app
    }
    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
    private func screen(_ name: String, _ body: (XCUIApplication) -> Void) {
        let app = launch(name == "settings" ? ["-insightsOffered"] : ["-showCard", name])
        body(app)
        sleep(1) // let the sheet finish animating
        shot("review-\(name)")
        app.terminate()
    }

    func testInsightsCard() {
        screen("insights") { app in XCTAssertTrue(app.buttons["insightsYes"].waitForExistence(timeout: 10)) }
    }

    func testNotificationsCard() {
        screen("notifications") { app in XCTAssertTrue(app.buttons["notificationsAllow"].waitForExistence(timeout: 10)) }
    }

    func testHomeMessageUsButton() {
        let app = launch([])
        XCTAssertTrue(app.buttons["messageUsButton"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-home-message-button")
        app.terminate()
    }

    /// Each step of the two feedback cards: write → thank you + optional email → email saved.
    private func feedbackSteps(_ card: String, text: String) {
        let app = launch(["-showCard", card])
        let field = app.textFields["feedbackText"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        sleep(1)
        shot("review-\(card)-1-write")
        field.tap()
        field.typeText(text)
        sleep(1)
        shot("review-\(card)-2-typed")
        app.buttons["feedbackSend"].tap()
        let email = app.textFields["feedbackEmail"]
        XCTAssertTrue(email.waitForExistence(timeout: 10))
        sleep(1)
        shot("review-\(card)-3-thanks-ask-email")
        email.tap()
        email.typeText("me@example.com")
        app.buttons["feedbackSendEmail"].tap()
        XCTAssertTrue(app.staticTexts["feedbackEmailSaved"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-\(card)-4-email-saved")
        app.terminate()
    }

    func testTopUserCardSteps() { feedbackSteps("topUser", text: "Garmin sync and a weekly summary") }

    /// "Message us": one step with message and email, Send only when both are filled, then "Thank you".
    func testMessageUsCardSteps() {
        let app = launch(["-showCard", "messageUs"])
        let field = app.textFields["feedbackText"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        sleep(1)
        shot("review-messageUs-1-write")
        field.tap()
        field.typeText("How do I connect Claude?")
        XCTAssertFalse(app.buttons["feedbackSend"].isEnabled, "no email yet")
        let email = app.textFields["feedbackEmail"]
        email.tap()
        email.typeText("me@example.com")
        sleep(1)
        shot("review-messageUs-2-filled")
        XCTAssertTrue(app.buttons["feedbackSend"].isEnabled)
        app.buttons["feedbackSend"].tap()
        XCTAssertTrue(app.staticTexts["feedbackThanks"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-messageUs-3-thanks")
        app.terminate()
    }

    /// iOS 27 "Past 30 Days": the explanation opens by itself on Home, then Home keeps a line that opens it again.
    func testLimitedHistoryExplanationAndHomeLine() {
        let app = launch(["-limitedHistory"])
        XCTAssertTrue(app.buttons["historyAccessDone"].waitForExistence(timeout: 20))
        sleep(1)
        shot("review-history-limited-explanation")
        app.buttons["historyAccessDone"].tap()
        XCTAssertTrue(app.buttons["historyLimited"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-history-limited-home")
        app.buttons["historyLimited"].tap()
        XCTAssertTrue(app.buttons["historyAccessDone"].waitForExistence(timeout: 10), "the line opens the steps again")
        app.terminate()
    }

    /// All Recorded Data shared: Home has no history line and nothing opens.
    func testAllRecordedDataShowsNoHistoryLine() {
        let app = launch([])
        XCTAssertTrue(app.buttons["messageUsButton"].waitForExistence(timeout: 10))
        sleep(3)
        XCTAssertFalse(app.buttons["historyLimited"].exists)
        XCTAssertFalse(app.buttons["historyAccessDone"].exists)
        app.terminate()
    }

    /// The hint under "Connect to Apple Health": iOS 27's permission sheet ends by asking how much history to share.
    func testWelcomeHistoryHint() throws {
        guard #available(iOS 27, *) else { throw XCTSkip("Only iOS 27 asks how much history to share.") }
        let app = XCUIApplication()
        app.launchArguments = ["-uiTesting", "-noSpecialEdition"]
        app.launch()
        XCTAssertTrue(app.buttons["connectHealth"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["historyHint"].waitForExistence(timeout: 5))
        sleep(2)
        shot("review-welcome-history-hint")
        app.terminate()
    }

    /// Claude setup goes through KROK's listing in Claude's directory, the same steps as ChatGPT.
    func testClaudeSetupSteps() {
        let app = launch(["-noAutoSetUp"])
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 10))
        app.buttons["provider.claude"].tap()
        if app.buttons["consentContinue"].waitForExistence(timeout: 10) {
            sleep(1)
            shot("review-claude-1-consent")
            app.buttons["consentContinue"].tap()
        }
        XCTAssertTrue(app.buttons["openPlugin"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-claude-2-directory")
        app.terminate()
    }

    /// Gemini: the same consent naming Google, then setup on a computer (short link to copy or send), then Home with three
    /// assistants (Gemini connected) and the same row with the largest text size.
    func testGeminiSetupSteps() {
        var app = launch(["-noAutoSetUp"])
        XCTAssertTrue(app.buttons["provider.gemini"].waitForExistence(timeout: 10))
        app.buttons["provider.gemini"].tap()
        XCTAssertTrue(app.buttons["consentContinue"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-gemini-1-consent")
        app.buttons["consentContinue"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["copyLink"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-gemini-2-computer")
        app.terminate()

        app = launch(["-geminiSetUp"])
        XCTAssertTrue(app.buttons["provider.gemini"].waitForExistence(timeout: 10))
        sleep(2)
        shot("review-home-gemini-connected")
        app.terminate()

        app = launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        XCTAssertTrue(app.buttons["provider.gemini"].waitForExistence(timeout: 10))
        sleep(2)
        shot("review-home-three-xxxl")
        app.terminate()
    }

    func testSettings() {
        screen("settings") { app in
            XCTAssertTrue(app.buttons["moreMenu"].waitForExistence(timeout: 10))
            app.buttons["moreMenu"].tap()
            XCTAssertTrue(app.buttons["settingsMenu"].waitForExistence(timeout: 5))
            app.buttons["settingsMenu"].tap()
            XCTAssertTrue(app.switches["settingsNotifications"].waitForExistence(timeout: 10))
        }
    }

    /// Home with Strava, Final Surge and Intervals.icu as chips under the assistants: none connected, then some connected
    /// (green dot on the left, the same on Claude), then swiped to the end of the row.
    func testHomeServiceChips() {
        var app = launch(["-strava", "-finalSurge", "-intervals"])
        XCTAssertTrue(app.buttons["intervals"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-home-chips")
        app.terminate()

        app = launch(["-claudeSetUp", "-stravaConnected", "-finalSurge", "-intervalsConnected"])
        XCTAssertTrue(app.buttons["intervals"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 10))
        sleep(2)
        shot("review-home-chips-connected")
        app.scrollViews["servicesRow"].swipeLeft()
        sleep(1)
        shot("review-home-chips-swiped")
        app.terminate()
    }

    /// The new Home and the Connections screen (docs/integrations/plans/connections-hub.md), switched on with `-connections`:
    /// before any AI, with Claude and services connected (and a run two hours ago), two AIs, then the Connections list.
    func testConnectionsHub() {
        var app = launch(["-connections", "-strava", "-finalSurge", "-intervals"])
        XCTAssertTrue(app.buttons["connectYourAI"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["askCopy"].exists, "nothing to paste into before an AI is connected")
        sleep(2)
        shot("review-hub-home-no-ai")
        app.terminate()

        app = launch(["-connections", "-claudeSetUp", "-chatgptSetUp", "-stravaConnected"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["openAI.claude"].exists, "no AI buttons on Home")
        sleep(2)
        shot("review-hub-home-two-ais")
        app.buttons["askCopy"].tap()
        XCTAssertTrue(app.buttons["openAI.chatgpt"].waitForExistence(timeout: 5), "two AIs: a link to each after copying")
        shot("review-hub-home-two-ais-copied")
        app.terminate()

        app = launch(["-connections", "-claudeSetUp", "-chatgptSetUp", "-geminiSetUp", "-stravaConnected"])
        XCTAssertTrue(app.buttons["askCopy"].waitForExistence(timeout: 10))
        app.buttons["askCopy"].tap()
        XCTAssertTrue(app.buttons["openAI.gemini"].waitForExistence(timeout: 5), "three AIs: a link to each after copying")
        XCTAssertTrue(app.buttons["openAI.claude"].isHittable && app.buttons["openAI.chatgpt"].isHittable && app.buttons["openAI.gemini"].isHittable, "all three fit on one line")
        shot("review-hub-home-three-ais-copied")
        app.terminate()

        app = launch(["-connections", "-claudeSetUp", "-stravaConnected", "-intervalsConnected", "-finalSurge", "-recentRun", "-slowPull"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["askCopy"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["connectYourAI"].exists, "the black button gives way to Connections once an AI is set up")
        XCTAssertFalse(app.buttons["provider.claude"].exists, "the assistant pills are gone")
        // The run ended two hours ago: "today’s run", or "yesterday’s run" when the test runs just after midnight.
        let firstQuestion = app.descendants(matching: .any)["askQuestion"].firstMatch.label
        XCTAssertTrue(firstQuestion.contains("today’s run") || firstQuestion.contains("yesterday’s run"), "a run two hours ago comes first: \(firstQuestion)")
        sleep(2)
        shot("review-hub-home")
        app.descendants(matching: .any)["askQuestion"].firstMatch.swipeLeft()
        sleep(1)
        shot("review-hub-home-next-question")
        let copiedText = app.descendants(matching: .any)["askQuestion"].firstMatch.label
        app.buttons["askCopy"].tap()
        XCTAssertTrue(app.buttons["openAI.claude"].waitForExistence(timeout: 5), "Open Claude shows after copying")
        XCTAssertEqual(app.descendants(matching: .any)["askQuestion"].firstMatch.label, copiedText, "the copied question stays on screen")
        shot("review-hub-home-copied")

        // Pull down: the status line's dot turns into the spinner ("Checking for new data…"); nothing appears under it.
        let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25))
        top.press(forDuration: 0.05, thenDragTo: top.withOffset(CGVector(dx: 0, dy: 260)), withVelocity: .fast, thenHoldForDuration: 0)
        let status = app.buttons["homeStatus"]
        XCTAssertTrue(status.waitForExistence(timeout: 2))
        XCTAssertTrue(status.label.contains("Checking for new data"), "the status line shows the check: \(status.label)")
        XCTAssertEqual(app.descendants(matching: .any)["askQuestion"].firstMatch.label, copiedText, "a refresh keeps the copied prompt")
        XCTAssertTrue(app.buttons["openAI.claude"].exists, "Open Claude stays until the person swipes")
        shot("review-hub-home-pull")

        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-hub-connections")
        app.buttons["Request"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Requested"].waitForExistence(timeout: 5))
        app.swipeUp()
        sleep(1)
        shot("review-hub-connections-data-in")
        app.swipeUp(); app.swipeUp()
        sleep(1)
        shot("review-hub-connections-data-out")
        app.terminate()
    }

    /// Services that need the person: Home's Connections button turns orange ("1 needs you"), and the rows say why.
    func testConnectionsHubNeedsYou() {
        let app = launch(["-connections", "-claudeSetUp", "-intervalsReconnect", "-finalSurgeSyncing", "-strava"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        sleep(2)
        shot("review-hub-home-needs-you")
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-hub-connections-states")
        app.terminate()
    }

    /// Polar connection screens (docs/integrations/plans/polar.md): Connections row with logo, connect sheet,
    /// both authorizations connected, partial state (Full history on, Live sync off), and reconnect state.
    func testPolarScreens() {
        var app = launch(["-connections", "-claudeSetUp", "-polar"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-connections-polar")
        app.buttons["connection.polar"].tap()
        XCTAssertTrue(app.buttons["polarConnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-polar-connect")
        app.terminate()

        app = launch(["-connections", "-claudeSetUp", "-polarConnected"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connection.polar"].waitForExistence(timeout: 10))
        app.buttons["connection.polar"].tap()
        XCTAssertTrue(app.buttons["polarDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-polar-connected")
        app.terminate()

        app = launch(["-connections", "-claudeSetUp", "-polarPartial"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connection.polar"].waitForExistence(timeout: 10))
        app.buttons["connection.polar"].tap()
        XCTAssertTrue(app.buttons["polarDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-polar-partial")
        app.terminate()

        app = launch(["-connections", "-claudeSetUp", "-polarReconnect"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connection.polar"].waitForExistence(timeout: 10))
        app.buttons["connection.polar"].tap()
        XCTAssertTrue(app.buttons["polarDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-polar-reconnect")
        app.terminate()
    }

    /// Concept2 Logbook connect sheet: not connected (setup) and connected states.
    func testConcept2Sheet() {
        var app = launch(["-connections", "-claudeSetUp", "-concept2"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.concept2"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["concept2Connect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-concept2-setup")
        app.buttons["concept2Connect"].tap()
        XCTAssertTrue(app.buttons["concept2Disconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-concept2-connected")
        app.terminate()
    }

    /// Lyfta connect sheet (not connected, then connected) opened from Connections.
    func testLyftaSheet() {
        var app = launch(["-connections", "-claudeSetUp", "-lyfta"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.lyfta"]
        if !row.exists { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        XCTAssertTrue(app.buttons["lyftaConnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-lyfta-setup")
        app.terminate()

        app = launch(["-connections", "-claudeSetUp", "-lyftaConnected"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let connectedRow = app.buttons["connection.lyfta"]
        XCTAssertTrue(connectedRow.waitForExistence(timeout: 5))
        connectedRow.tap()
        XCTAssertTrue(app.buttons["lyftaDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-lyfta-connected")
        app.terminate()
    }

    /// Withings connect sheet: not connected (setup) and connected states.
    func testWithingsSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-withings"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.withings"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["withingsConnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-withings-setup")
        app.buttons["withingsConnect"].tap()
        XCTAssertTrue(app.buttons["withingsDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-withings-connected")
        app.terminate()
    }

    /// Airthings connect sheet: not connected (setup) and connected states.
    func testAirthingsSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-airthings"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.airthings"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["airthingsConnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-airthings-setup")
        let id = app.textFields["airthingsClientId"]
        XCTAssertTrue(id.waitForExistence(timeout: 10))
        id.tap()
        id.typeText("ui-test-client-id")
        let secret = app.secureTextFields["airthingsClientSecret"]
        secret.tap()
        secret.typeText("ui-test-secret-0000")
        app.buttons["airthingsConnect"].tap()
        XCTAssertTrue(app.buttons["airthingsDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-airthings-connected")
        app.terminate()
    }

    /// Apple Watch screen (Connections, Data out): first visit with the one-time permission, then allowed with one workout waiting.
    func testWatchSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-watchOffered", "-watchNotAsked"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.apple_watch"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        // The permission button sits below the prompts; the list only builds what is on screen.
        for _ in 0..<4 where !app.buttons["watchAllow"].exists { app.swipeUp() }
        XCTAssertTrue(app.buttons["watchAllow"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-watch-setup")
        app.buttons["watchAllow"].tap()
        for _ in 0..<4 where !app.otherElements["watchStatus"].exists { app.swipeDown() }
        XCTAssertTrue(app.otherElements["watchStatus"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-watch-allowed")
        app.terminate()
        let waiting = launch(["-connections", "-claudeSetUp", "-watchOffered", "-watchAllowed", "-watchWaiting"])
        XCTAssertTrue(waiting.buttons["connectionsButton"].waitForExistence(timeout: 10))
        waiting.buttons["connectionsButton"].tap()
        XCTAssertTrue(waiting.buttons["connection.apple_watch"].waitForExistence(timeout: 10))
        waiting.buttons["connection.apple_watch"].tap()
        XCTAssertTrue(waiting.staticTexts["watchWaiting"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-watch-waiting")
        waiting.terminate()
    }

    /// Google Health connect sheet: not connected (setup) and connected states.
    func testGoogleHealthSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-googleHealth"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.google_health"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["googleHealthConnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-google-health-setup")
        app.buttons["googleHealthConnect"].tap()
        XCTAssertTrue(app.buttons["googleHealthDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-google-health-connected")
        app.terminate()
    }

    /// Wahoo connect sheet: not connected (setup) and connected states.
    func testWahooSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-wahoo"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.wahoo"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["wahooConnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-wahoo-setup")
        app.buttons["wahooConnect"].tap()
        XCTAssertTrue(app.buttons["wahooDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-wahoo-connected")
        app.terminate()
    }

    /// Suunto connect sheet: not connected (setup) and connected states.
    func testSuuntoSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-suunto"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.suunto"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["suuntoConnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-suunto-setup")
        app.buttons["suuntoConnect"].tap()
        XCTAssertTrue(app.buttons["suuntoDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-suunto-connected")
        app.terminate()
    }

    /// Garmin Connect export-ZIP sheet: setup and imported (connected) states.
    func testGarminSheet() {
        var app = launch(["-connections", "-claudeSetUp", "-garmin"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let setupRow = app.buttons["connection.garmin"]
        XCTAssertTrue(setupRow.waitForExistence(timeout: 10))
        setupRow.tap()
        XCTAssertTrue(app.buttons["garminImport"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-garmin-setup")
        app.terminate()

        app = launch(["-connections", "-claudeSetUp", "-garminConnected"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let connectedRow = app.buttons["connection.garmin"]
        XCTAssertTrue(connectedRow.waitForExistence(timeout: 10))
        connectedRow.tap()
        XCTAssertTrue(app.buttons["garminRemove"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-garmin-connected")
        app.terminate()
    }

    /// Intervals.icu sheet with Daily wellness switches (off by default).
    func testIntervalsWellnessSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-intervalsWellness"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.intervals"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.switches["intervalsWellnessRestingHr"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-intervals-wellness")
        app.terminate()
    }

    /// Export workouts and Add to Calendar: two rows on Connections, one screen each, behind `-exportOffered`.
    func testExportSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-exportOffered"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let export = app.descendants(matching: .any)["connection.export"].firstMatch
        for _ in 0..<6 where !(export.exists && export.isHittable) { app.swipeUp() }
        shot("review-hub-connections-tools")
        export.tap()
        XCTAssertTrue(app.buttons["exportShareButton"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-export-sheet")
        app.buttons["exportDone"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let calendar = app.descendants(matching: .any)["connection.calendar"].firstMatch
        XCTAssertTrue(calendar.waitForExistence(timeout: 5))
        calendar.tap()
        XCTAssertTrue(app.buttons["exportCalendarButton"].waitForExistence(timeout: 10))
        shot("review-calendar-sheet")
        app.terminate()
    }

    /// Xert push sheet: setup and connected states.
    func testXertSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-xert"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.xert"]
        if !row.exists { app.swipeUp() }
        if !row.exists { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["xertConnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-xert-setup")
        app.buttons["xertConnect"].tap()
        XCTAssertTrue(app.buttons["xertDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-xert-connected")
        app.terminate()
    }

    /// Ride with GPS push sheet: setup and connected states.
    func testRideWithGPSSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-rwgps"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.ride_with_gps"]
        if !row.exists { app.swipeUp() }
        if !row.exists { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["rwgpsConnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-rwgps-setup")
        app.buttons["rwgpsConnect"].tap()
        XCTAssertTrue(app.buttons["rwgpsDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-rwgps-connected")
        app.terminate()
    }

    /// Nolio push sheet: setup and connected states.
    func testNolioSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-nolio"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.nolio"]
        if !row.exists { app.swipeUp() }
        if !row.exists { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["nolioConnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-nolio-setup")
        app.buttons["nolioConnect"].tap()
        XCTAssertTrue(app.buttons["nolioDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-nolio-connected")
        app.terminate()
    }

    /// Train xHale push sheet: setup and connected states.
    func testTrainXhaleSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-xhale"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.train_xhale"]
        if !row.exists { app.swipeUp() }
        if !row.exists { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["xhaleConnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-xhale-setup")
        app.buttons["xhaleConnect"].tap()
        XCTAssertTrue(app.buttons["xhaleDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-xhale-connected")
        app.terminate()
    }

    /// Map My Tracks push sheet: setup and connected states.
    func testMapMyTracksSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-mmt"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.map_my_tracks"]
        if !row.exists { app.swipeUp() }
        if !row.exists { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["mmtConnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-mmt-setup")
        app.buttons["mmtConnect"].tap()
        XCTAssertTrue(app.buttons["mmtDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-mmt-connected")
        app.terminate()
    }

    /// MapMyFitness push sheet: setup and connected states.
    func testMapMyFitnessSheet() {
        let app = launch(["-connections", "-claudeSetUp", "-mmf"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.mapmyfitness"]
        if !row.exists { app.swipeUp() }
        if !row.exists { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["mmfConnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-mmf-setup")
        app.buttons["mmfConnect"].tap()
        XCTAssertTrue(app.buttons["mmfDisconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-mmf-connected")
        app.terminate()
    }

    /// MapMyFitness reconnect state & disconnect confirmation flow.
    func testMapMyFitnessReconnect() {
        let app = launch(["-connections", "-claudeSetUp", "-mmfReconnect"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.mapmyfitness"]
        if !row.exists { app.swipeUp() }
        if !row.exists { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["mmfReconnect"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["mmfDisconnect"].exists)
        app.buttons["mmfDisconnect"].tap()
        let confirm = app.buttons["Disconnect"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.tap()
        XCTAssertTrue(app.buttons["mmfConnect"].waitForExistence(timeout: 10))
        app.terminate()
    }

    /// Antigravity appears in Connections only when connected, with its disconnect sheet (unconnected accounts never see it).
    func testAntigravityConnected() {
        var app = launch(["-connections", "-antigravitySetUp"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.antigravity"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        sleep(1)
        shot("review-antigravity-connections")
        row.tap()
        XCTAssertTrue(app.buttons["disconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-antigravity-connected")
        app.terminate()

        app = launch(["-connections", "-claudeSetUp"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["connection.antigravity"].exists, "Antigravity stays hidden until connected")
        app.terminate()
    }

    /// Muse appears in Connections only when connected, with its disconnect sheet (unconnected accounts never see it).
    func testMuseConnected() {
        let app = launch(["-connections", "-museSetUp"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.muse"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["connection.perplexity"].exists, "Other connected-only assistants stay hidden until connected")
        sleep(1)
        shot("review-muse-connections")
        row.tap()
        XCTAssertTrue(app.buttons["disconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-muse-connected")
        app.terminate()
    }

    /// Perplexity appears in Connections only when connected, with its disconnect sheet (unconnected accounts never see it).
    func testPerplexityConnected() {
        let app = launch(["-connections", "-perplexitySetUp"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.perplexity"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["connection.muse"].exists, "Other connected-only assistants stay hidden until connected")
        sleep(1)
        shot("review-perplexity-connections")
        row.tap()
        XCTAssertTrue(app.buttons["disconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-perplexity-connected")
        app.terminate()
    }

    /// Grok appears in Connections only when connected, with its disconnect sheet (unconnected accounts never see it).
    func testGrokConnected() {
        let app = launch(["-connections", "-grokSetUp"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.grok"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["connection.muse"].exists, "Other connected-only assistants stay hidden until connected")
        sleep(1)
        shot("review-grok-connections")
        row.tap()
        XCTAssertTrue(app.buttons["disconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-grok-connected")
        app.terminate()
    }

    /// Manus appears in Connections only when connected, with its disconnect sheet (unconnected accounts never see it).
    func testManusConnected() {
        let app = launch(["-connections", "-manusSetUp"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.manus"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["connection.grok"].exists, "Other connected-only assistants stay hidden until connected")
        sleep(1)
        shot("review-manus-connections")
        row.tap()
        XCTAssertTrue(app.buttons["disconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-manus-connected")
        app.terminate()
    }

    /// Notion Custom Agents appears in Connections only when connected, with its disconnect sheet.
    func testNotionConnected() {
        let app = launch(["-connections", "-notionSetUp"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let row = app.buttons["connection.notion"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["connection.manus"].exists, "Other connected-only assistants stay hidden until connected")
        sleep(1)
        shot("review-notion-connections")
        row.tap()
        XCTAssertTrue(app.buttons["disconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-notion-connected")
        app.terminate()
    }

    /// Developer agents appear in Connections only when connected, keeping unconnected agents hidden and Home unchanged.
    func testDeveloperAgentsConnected() {
        let app = launch(["-connections", "-codexSetUp", "-cursorSetUp"])
        XCTAssertTrue(app.buttons["connectionsButton"].waitForExistence(timeout: 10))
        app.buttons["connectionsButton"].tap()
        XCTAssertTrue(app.buttons["connectionsDone"].waitForExistence(timeout: 10))
        let codexRow = app.buttons["connection.codex"]
        XCTAssertTrue(codexRow.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["connection.cursor"].exists)
        XCTAssertFalse(app.buttons["connection.hermes"].exists, "Unconnected developer agents stay hidden until connected")
        sleep(1)
        shot("review-devagents-connections")
        codexRow.tap()
        XCTAssertTrue(app.buttons["disconnect"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-devagents-connected")
        app.terminate()
    }
}
