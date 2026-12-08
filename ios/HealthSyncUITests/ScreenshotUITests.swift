import XCTest

/// Screenshots of new or changed screens for the owner to review before a TestFlight build, in light and dark.
/// They are exported with the other test attachments (ios-test-results artifact, names start with "review-").
final class ScreenshotUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }
    override func tearDown() { XCUIDevice.shared.appearance = .light }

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
        for (mode, appearance) in [("light", XCUIDevice.Appearance.light), ("dark", .dark)] {
            XCUIDevice.shared.appearance = appearance
            let app = launch(name == "settings" ? ["-insightsOffered"] : ["-showCard", name])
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
