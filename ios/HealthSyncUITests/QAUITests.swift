import UIKit
import XCTest

/// QA pass (2026-09-29): accessibility audit, largest Dynamic Type, dark mode, launch time and
/// flow edge cases, against the in-memory fakes (-uiTesting). Audit issues and small preview
/// screenshots are printed to the log with a "QA-" prefix so they can be read from CI output.
final class QAUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = true
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTesting"] + extra
        app.launch()
        return app
    }

    private static let xxxl = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]

    /// Full-size screenshot as a test attachment, plus a small JPEG preview in the log.
    private func shot(_ name: String) {
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        let image = screenshot.image
        let scale: CGFloat = 300 / max(image.size.width, 1)
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        if let jpeg = small.jpegData(compressionQuality: 0.55) {
            print("QA-SHOT \(name) \(jpeg.base64EncodedString())")
        }
    }

    private func audit(_ app: XCUIApplication, _ screen: String) {
        do {
            try app.performAccessibilityAudit { issue in
                let label = issue.element.map { "\($0.elementType.rawValue):\($0.label)" } ?? "-"
                print("QA-A11Y [\(screen)] \(issue.auditType.rawValue) | \(issue.compactDescription) | \(label)")
                return true // record, don't fail: findings go to the report
            }
        } catch {
            print("QA-A11Y [\(screen)] audit error: \(error)")
        }
    }

    /// The -uiTesting build still uses the real Keychain, so a link created by an earlier test
    /// survives relaunch and the sheet would skip consent. "Delete All My Data" clears it.
    private func launchFresh(_ extra: [String] = []) -> XCUIApplication {
        let app = launch(extra + ["-onboarded"])
        XCTAssertTrue(app.buttons["moreMenu"].waitForExistence(timeout: 5))
        app.buttons["moreMenu"].tap()
        let delete = app.buttons["Delete All My Data"].firstMatch
        // At the largest text sizes the menu is taller than the screen: scroll it. On a busy CI Mac the menu can also
        // take more than 3 s to open, and one early swipe then left the button off screen (12 Dec 2026): keep waiting
        // and scrolling, a few times, until it can be tapped.
        for _ in 0..<4 where !(delete.waitForExistence(timeout: 4) && delete.isHittable) {
            app.swipeUp()
        }
        delete.tap()
        // The menu action and confirmation share a label. Wait for the dialog before
        // finding its button, or a cold simulator can tap the disappearing menu twice.
        guard app.staticTexts["Delete all your data from KROK?"].waitForExistence(timeout: 10) else {
            XCTFail("delete confirmation did not appear")
            return app
        }
        let confirm = app.sheets.buttons["Delete All My Data"].exists ? app.sheets.buttons["Delete All My Data"] : app.buttons["Delete All My Data"].firstMatch
        confirm.tap()
        XCTAssertTrue(app.buttons["connectHealth"].waitForExistence(timeout: 5))
        return app
    }

    private func openClaudeSteps(_ app: XCUIApplication) {
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 5))
        app.buttons["provider.claude"].tap()
        XCTAssertTrue(app.buttons["consentContinue"].waitForExistence(timeout: 5))
    }

    /// Consent may sit below the fold at large text sizes: scroll to it if needed.
    private func tapContinue(_ app: XCUIApplication) {
        let cont = app.buttons["consentContinue"]
        if !cont.isHittable {
            print("QA-FLOW consentContinue not hittable without scrolling")
            app.swipeUp()
        }
        cont.tap()
    }

    // MARK: Accessibility

    func testAccessibilityAuditAllScreens() {
        let app = launchFresh()
        audit(app, "welcome")
        app.buttons["connectHealth"].tap()
        app.signInThroughAccountPage()
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 5))
        audit(app, "home")
        openClaudeSteps(app)
        audit(app, "consent")
        tapContinue(app)
        XCTAssertTrue(app.buttons["openPlugin"].waitForExistence(timeout: 5))
        audit(app, "steps")
    }

    func testLargestDynamicTypeLayouts() {
        let app = launchFresh(Self.xxxl)
        let connect = app.buttons["connectHealth"]
        XCTAssertTrue(connect.waitForExistence(timeout: 5))
        shot("qa-xxxl-01-welcome")
        XCTAssertTrue(connect.isHittable, "Connect button reachable at the largest text size")
        audit(app, "welcome-xxxl")
        connect.tap()
        app.signInThroughAccountPage()
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 5))
        shot("qa-xxxl-02-home")
        audit(app, "home-xxxl")
        openClaudeSteps(app)
        shot("qa-xxxl-03-consent")
        print("QA-FLOW xxxl consentContinue hittable without scrolling: \(app.buttons["consentContinue"].isHittable)")
        tapContinue(app)
        XCTAssertTrue(app.buttons["openPlugin"].waitForExistence(timeout: 5))
        shot("qa-xxxl-04-steps")
        audit(app, "steps-xxxl")
    }

    /// Runs in the second pass of qa-ios.yml, after `simctl ui appearance dark`.
    func testDarkModeScreens() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["QA_APPEARANCE"] == "dark", "dark pass only")
        let app = launchFresh()
        shot("qa-dark-01-welcome")
        audit(app, "welcome-dark")
        app.buttons["connectHealth"].tap()
        app.signInThroughAccountPage()
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 5))
        shot("qa-dark-02-home")
        openClaudeSteps(app)
        shot("qa-dark-03-consent")
        tapContinue(app)
        XCTAssertTrue(app.buttons["openPlugin"].waitForExistence(timeout: 5))
        shot("qa-dark-04-steps")
        audit(app, "steps-dark")
    }

    func testLightModeReferenceScreens() {
        let app = launch()
        XCTAssertTrue(app.buttons["connectHealth"].waitForExistence(timeout: 5))
        shot("qa-light-01-welcome")
        app.buttons["connectHealth"].tap()
        app.signInThroughAccountPage()
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 5))
        shot("qa-light-02-home")
        app.buttons["moreMenu"].tap()
        shot("qa-light-03-menu")
        XCTAssertTrue(app.buttons["Help & Support"].exists || app.links["Help & Support"].exists)
        XCTAssertTrue(app.buttons["Privacy Policy"].exists || app.links["Privacy Policy"].exists)
    }

    // MARK: Performance

    func testLaunchTime() {
        let options = XCTMeasureOptions()
        options.iterationCount = 5
        measure(metrics: [XCTApplicationLaunchMetric()], options: options) {
            let app = XCUIApplication()
            app.launchArguments = ["-uiTesting", "-onboarded"]
            app.launch()
        }
    }

    // MARK: Flows

    /// Closing the sheet before the assistant connects, then reopening, resumes at the setup steps
    /// instead of asking for consent again.
    func testReopeningSetupResumesAtSteps() {
        let app = launchFresh()
        app.buttons["connectHealth"].tap()
        app.signInThroughAccountPage()
        openClaudeSteps(app)
        tapContinue(app)
        XCTAssertTrue(app.buttons["openPlugin"].waitForExistence(timeout: 5))
        app.buttons["Close"].tap()
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 5))
        app.buttons["provider.claude"].tap()
        // Either still waiting (listing step) or already set up (the fake backend connects about 6 s after the sheet waits).
        let resumed = app.buttons["openPlugin"].waitForExistence(timeout: 5) || app.buttons["disconnect"].exists
        XCTAssertTrue(resumed)
        XCTAssertFalse(app.buttons["consentContinue"].exists, "consent should not be asked twice")
    }

    func testDisconnectReturnsRowToNotSetUp() {
        // Connecting needs a linked Apple Account. Its state loads a moment after launch: reopen until the listing step shows.
        let app = launch(["-onboarded", "-appleLinked"])
        let row = app.buttons["provider.claude"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        var listing = false
        for _ in 0..<10 where !listing {
            row.tap()
            if app.buttons["consentContinue"].waitForExistence(timeout: 3) { tapContinue(app) }
            listing = app.buttons["openPlugin"].waitForExistence(timeout: 3)
            if !listing {
                if app.buttons["Close"].waitForExistence(timeout: 2) { app.buttons["Close"].tap() }
                _ = row.waitForExistence(timeout: 2)
            }
        }
        XCTAssertTrue(listing, "a linked account reaches the Claude directory step")
        expectation(for: NSPredicate(format: "value == 'Set up'"), evaluatedWith: row)
        waitForExpectations(timeout: 60)
        // The setup sheet closes itself 1.5 s after the check mark: tap the row once Home is in front again.
        expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: row)
        waitForExpectations(timeout: 10)
        row.tap()
        XCTAssertTrue(app.buttons["disconnect"].waitForExistence(timeout: 5))
        app.buttons["disconnect"].tap()
        let confirm = app.sheets.buttons["Disconnect"].exists ? app.sheets.buttons["Disconnect"] : app.buttons["Disconnect"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 3))
        confirm.tap()
        expectation(for: NSPredicate(format: "value == 'Not set up'"), evaluatedWith: row)
        waitForExpectations(timeout: 10)
        shot("qa-flow-disconnected")
    }

    func testCancellingDeleteKeepsHome() {
        let app = launch(["-onboarded"])
        XCTAssertTrue(app.buttons["moreMenu"].waitForExistence(timeout: 5))
        app.buttons["moreMenu"].tap()
        app.buttons["Delete All My Data"].firstMatch.tap()
        shot("qa-flow-delete-confirm")
        let cancel = app.buttons["Cancel"]
        if cancel.waitForExistence(timeout: 3) { cancel.tap() } else { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap() }
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["connectHealth"].exists)
    }

    /// Rapid double tap on Continue must still land on the next setup step.
    func testDoubleTapContinue() {
        let app = launchFresh()
        app.buttons["connectHealth"].tap()
        app.signInThroughAccountPage()
        openClaudeSteps(app)
        let cont = app.buttons["consentContinue"]
        cont.tap()
        if cont.exists && cont.isHittable {
            cont.tap()
            print("QA-FLOW consentContinue still tappable after first tap (no busy/disabled state)")
        }
        XCTAssertTrue(app.buttons["openPlugin"].waitForExistence(timeout: 5))
    }

    /// After "Delete All My Data" the user must be able to connect again without restarting.
    func testReonboardAfterDelete() {
        let app = launchFresh()
        let connect = app.buttons["connectHealth"]
        let enabled = NSPredicate(format: "isEnabled == true")
        let result = XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: enabled, object: connect)], timeout: 20)
        print("QA-FLOW after delete: connectHealth enabled within 20 s = \(result == .completed)")
        shot("qa-flow-after-delete-20s")
        connect.tap()
        app.signInThroughAccountPage()
        let home = app.buttons["provider.claude"].waitForExistence(timeout: 10)
        print("QA-FLOW after delete: reached home without relaunch = \(home)")
        if !home {
            app.terminate()
            let again = launch()
            XCTAssertTrue(again.buttons["connectHealth"].waitForExistence(timeout: 5))
            again.buttons["connectHealth"].tap()
            again.signInThroughAccountPage()
            print("QA-FLOW after delete: reached home after relaunch = \(again.buttons["provider.claude"].waitForExistence(timeout: 10))")
        }
        XCTAssertTrue(home, "user can reconnect after deleting data, without restarting the app")
    }

    func testHomeSyncStatusText() {
        let app = launch(["-onboarded"])
        XCTAssertTrue(app.buttons["provider.claude"].waitForExistence(timeout: 5))
        let texts = app.staticTexts.allElementsBoundByIndex.map(\.label)
        print("QA-TEXT home: \(texts)")
        shot("qa-home-status")
    }
}

extension QAUITests {
    func testDiagnosticSuiteControlsAndSharingScreen() {
        let app = launch(["-onboarded"])
        XCTAssertTrue(app.buttons["moreMenu"].waitForExistence(timeout: 10)); app.buttons["moreMenu"].tap()
        let entry = app.buttons["Sync diagnostics"].firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 5)); entry.tap()
        XCTAssertTrue(app.buttons["diagnostics.start"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["diagnostics.record"].exists)
        shot("diagnostics-controls"); audit(app, "diagnostics-controls")
    }
}

extension QAUITests {
    private func openDiagnostics(_ extra: [String] = []) -> XCUIApplication {
        let app = launch(["-onboarded", "-seedDiagnosticReports"] + extra)
        XCTAssertTrue(app.buttons["moreMenu"].waitForExistence(timeout: 10)); app.buttons["moreMenu"].tap()
        let entry = app.buttons["Sync diagnostics"].firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 5)); entry.tap()
        // At the largest text sizes the start button is below the fold of a lazy list, so identify the screen by its title.
        XCTAssertTrue(app.navigationBars["Sync diagnostics"].waitForExistence(timeout: 5))
        return app
    }
    private func savedReport(_ app: XCUIApplication, _ title: String) -> XCUIElement {
        let match = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        if !match.waitForExistence(timeout: 3) { app.swipeUp() }
        return match
    }
    func testDiagnosticSavedCompleteAndPausedReportScreens() {
        let app = openDiagnostics()
        let complete = savedReport(app, "Full initial-sync diagnosis")
        XCTAssertTrue(complete.waitForExistence(timeout: 5), "saved complete report is listed")
        complete.tap()
        XCTAssertTrue(app.staticTexts["diagnostics.accuracy"].waitForExistence(timeout: 5), "accuracy summary is shown")
        shot("diagnostics-saved-complete"); audit(app, "diagnostics-saved-complete")
        app.buttons["Done"].firstMatch.tap()
        let paused = savedReport(app, "Deep investigation")
        XCTAssertTrue(paused.waitForExistence(timeout: 5), "saved paused report is listed")
        paused.tap()
        let resume = app.buttons["Resume remaining cases"]
        if !resume.waitForExistence(timeout: 3) { app.swipeUp() }
        XCTAssertTrue(resume.waitForExistence(timeout: 5), "a paused report can be resumed")
        shot("diagnostics-saved-paused"); audit(app, "diagnostics-saved-paused")
    }
    func testDiagnosticScreensAtLargestTextSize() {
        let app = openDiagnostics(Self.xxxl)
        shot("diagnostics-controls-xxxl"); audit(app, "diagnostics-controls-xxxl")
        let complete = savedReport(app, "Full initial-sync diagnosis")
        if complete.waitForExistence(timeout: 5) { complete.tap(); shot("diagnostics-saved-xxxl"); audit(app, "diagnostics-saved-xxxl") }
    }
}
