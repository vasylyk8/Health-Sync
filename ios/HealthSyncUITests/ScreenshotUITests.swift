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

    func testMessageUsCardSteps() { feedbackSteps("messageUs", text: "How do I connect Claude?") }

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

    /// Claude setup now goes through KROK's listing in Claude's directory, the same steps as ChatGPT.
    func testClaudeSetupSteps() {
        // Signed in with Apple: the listing step. The account state loads a moment after launch, so reopen if the first
        // try lands on "Sign in with Apple first".
        let app = launch(["-appleLinked", "-noAutoSetUp"])
        let row = app.buttons["provider.claude"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        var listing = false
        for _ in 0..<10 where !listing {
            row.tap()
            if app.buttons["consentContinue"].waitForExistence(timeout: 3) {
                sleep(1)
                shot("review-claude-1-consent")
                app.buttons["consentContinue"].tap()
            }
            listing = app.buttons["openPlugin"].waitForExistence(timeout: 3)
            if !listing {
                if app.buttons["Close"].waitForExistence(timeout: 2) { app.buttons["Close"].tap() }
                _ = row.waitForExistence(timeout: 2)
            }
        }
        XCTAssertTrue(listing)
        sleep(1)
        shot("review-claude-2-directory")
        app.terminate()

        // Not yet signed in with Apple (accounts from before it was required): sign in first.
        let unlinked = launch(["-noAutoSetUp"])
        XCTAssertTrue(unlinked.buttons["provider.claude"].waitForExistence(timeout: 10))
        unlinked.buttons["provider.claude"].tap()
        if unlinked.buttons["consentContinue"].waitForExistence(timeout: 5) { unlinked.buttons["consentContinue"].tap() }
        XCTAssertTrue(unlinked.buttons["appleSignIn"].waitForExistence(timeout: 10))
        sleep(1)
        shot("review-claude-3-sign-in-first")
        unlinked.terminate()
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
}
