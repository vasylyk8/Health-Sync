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
