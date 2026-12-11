import XCTest

/// Screenshots of new or changed screens for the owner to review before a TestFlight build, in light and dark.
/// They are exported with the other test attachments (ios-test-results artifact, names start with "review-").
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
    private func both(_ name: String, _ body: (XCUIApplication) -> Void) {
        for mode in ["light", "dark"] {
            let app = launch((name == "settings" ? ["-insightsOffered"] : ["-showCard", name]) + (mode == "dark" ? ["-dark"] : []))
            body(app)
            sleep(1) // let the sheet finish animating
            shot("review-\(name)-\(mode)")
            app.terminate()
        }
    }

    func testInsightsCard() {
        both("insights") { app in XCTAssertTrue(app.buttons["insightsYes"].waitForExistence(timeout: 10)) }
    }

    func testNotificationsCard() {
        both("notifications") { app in XCTAssertTrue(app.buttons["notificationsAllow"].waitForExistence(timeout: 10)) }
    }

    func testHomeMessageUsButton() {
        for mode in ["light", "dark"] {
            let app = launch(mode == "dark" ? ["-dark"] : [])
            XCTAssertTrue(app.buttons["messageUsButton"].waitForExistence(timeout: 10))
            sleep(1)
            shot("review-home-message-button-\(mode)")
            app.terminate()
        }
    }

    /// Each step of the two feedback cards: write → thank you + optional email → email saved.
    private func feedbackSteps(_ card: String, text: String) {
        for mode in ["light", "dark"] {
            let app = launch(["-showCard", card] + (mode == "dark" ? ["-dark"] : []))
            let field = app.textFields["feedbackText"]
            XCTAssertTrue(field.waitForExistence(timeout: 10))
            sleep(1)
            shot("review-\(card)-1-write-\(mode)")
            field.tap()
            field.typeText(text)
            sleep(1)
            shot("review-\(card)-2-typed-\(mode)")
            app.buttons["feedbackSend"].tap()
            let email = app.textFields["feedbackEmail"]
            XCTAssertTrue(email.waitForExistence(timeout: 10))
            sleep(1)
            shot("review-\(card)-3-thanks-ask-email-\(mode)")
            email.tap()
            email.typeText("me@example.com")
            app.buttons["feedbackSendEmail"].tap()
            XCTAssertTrue(app.staticTexts["feedbackEmailSaved"].waitForExistence(timeout: 10))
            sleep(1)
            shot("review-\(card)-4-email-saved-\(mode)")
            app.terminate()
        }
    }

    func testTopUserCardSteps() { feedbackSteps("topUser", text: "Garmin sync and a weekly summary") }

    func testMessageUsCardSteps() { feedbackSteps("messageUs", text: "How do I connect Claude?") }

    func testSettings() {
        both("settings") { app in
            XCTAssertTrue(app.buttons["moreMenu"].waitForExistence(timeout: 10))
            app.buttons["moreMenu"].tap()
            XCTAssertTrue(app.buttons["settingsMenu"].waitForExistence(timeout: 5))
            app.buttons["settingsMenu"].tap()
            XCTAssertTrue(app.switches["settingsNotifications"].waitForExistence(timeout: 10))
        }
    }
}
