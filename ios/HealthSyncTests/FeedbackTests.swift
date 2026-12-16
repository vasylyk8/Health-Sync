import HealthKit
import XCTest
@testable import HealthSync

@MainActor
final class FeedbackTests: XCTestCase {
    private func makeModel(_ backend: FakeBackend) -> AppModel {
        let defaults = UserDefaults(suiteName: "feedback-\(UUID().uuidString)")!
        defaults.set(true, forKey: AppModel.healthConnectedKey)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        return AppModel(backend: backend, source: FakeHealthSource(), outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
    }

    func testTopUserCardShowsOnlyWhenTheServerAsksAndNeverOverAnotherCard() async {
        let backend = FakeBackend()
        let model = makeModel(backend)
        model.phase = .home
        await model.answerNotifications(allow: false)
        await model.refreshStatus()
        model.considerPrompts()
        XCTAssertFalse(model.showTopUserAsk, "an older server (no topUserAsk field) never shows the card")

        backend.insights = InsightsStatus(on: false, offered: true, askAgain: true)
        backend.topUserAsk = true
        await model.refreshStatus()
        model.considerPrompts()
        XCTAssertTrue(model.showInsightsAsk)
        XCTAssertFalse(model.showTopUserAsk, "never two cards at once")
    }

    func testTopUserAnswerIsSentOnceAndClosesTheCard() async {
        let backend = FakeBackend()
        backend.topUserAsk = true
        let model = makeModel(backend)
        model.phase = .home
        await model.answerNotifications(allow: false)
        await model.refreshStatus()
        model.considerPrompts()
        XCTAssertTrue(model.showTopUserAsk)
        let id = await model.sendFeedback(kind: "top_user", text: "Compare weeks")
        XCTAssertNotNil(id)
        XCTAssertEqual(backend.feedback.map(\.kind), ["top_user"])
        XCTAssertNil(backend.feedback.first?.replyEmail, "the email is asked only after sending")
        XCTAssertEqual(model.status.topUserAsk, false)
        let added = await model.addFeedbackEmail(id: id!, email: "a@b.co")
        XCTAssertTrue(added)
        XCTAssertEqual(backend.feedback.first?.replyEmail, "a@b.co")
        let wrong = await model.addFeedbackEmail(id: "nope", email: "a@b.co")
        XCTAssertFalse(wrong)
    }

    func testNotNowIsRecordedAndTheCardIsShownOncePerLaunch() async {
        let backend = FakeBackend()
        backend.topUserAsk = true
        let model = makeModel(backend)
        model.phase = .home
        await model.answerNotifications(allow: false)
        await model.refreshStatus()
        model.considerPrompts()
        await model.snoozeTopUserAsk()
        XCTAssertFalse(model.showTopUserAsk)
        XCTAssertEqual(backend.topUserSnoozes, 1)
        backend.topUserAsk = true
        await model.refreshStatus()
        model.considerPrompts()
        XCTAssertFalse(model.showTopUserAsk)
    }

    func testMessageUsSendsTheEmailWithTheMessage() async {
        let backend = FakeBackend()
        let model = makeModel(backend)
        let id = await model.sendFeedback(kind: "message", text: "Hello", replyEmail: "a@b.co")
        XCTAssertNotNil(id)
        XCTAssertEqual(backend.feedback.first?.replyEmail, "a@b.co")
    }

    func testAFailedSendIsReported() async {
        let backend = FakeBackend()
        backend.feedbackFails = true
        let model = makeModel(backend)
        let id = await model.sendFeedback(kind: "message", text: "Hello")
        XCTAssertNil(id)
    }

    func testInputRules() {
        XCTAssertFalse(FeedbackInput.canSend(text: "   "))
        XCTAssertTrue(FeedbackInput.canSend(text: "Idea"))
        XCTAssertFalse(FeedbackInput.canSend(text: String(repeating: "x", count: 2001)))
        XCTAssertTrue(FeedbackInput.validEmail(" me@example.com "))
        XCTAssertFalse(FeedbackInput.validEmail("nope"))
        XCTAssertFalse(FeedbackInput.validEmail("@example.com"))
        XCTAssertFalse(FeedbackInput.validEmail("me@example."))
    }

    func testSyncErrorKinds() {
        let locked = NSError(domain: HKErrorDomain, code: HKError.Code.errorDatabaseInaccessible.rawValue)
        XCTAssertEqual(AppModel.syncErrorKind(locked, healthReadable: true), "health_locked")
        let denied = NSError(domain: HKErrorDomain, code: HKError.Code.errorAuthorizationDenied.rawValue)
        XCTAssertEqual(AppModel.syncErrorKind(denied, healthReadable: true), "health_denied")
        XCTAssertEqual(AppModel.syncErrorKind(NSError(domain: "x", code: 1), healthReadable: false), "health_locked")
        XCTAssertEqual(AppModel.syncErrorKind(BackendError.notSignedIn, healthReadable: true), "auth")
        XCTAssertEqual(AppModel.syncErrorKind(BackendError.badResponse, healthReadable: true), "server")
        XCTAssertEqual(AppModel.syncErrorKind(NSError(domain: "com.firebase.functions", code: 13), healthReadable: true), "server")
        XCTAssertEqual(AppModel.syncErrorKind(NSError(domain: "FIRStorageErrorDomain", code: 1), healthReadable: true), "upload")
        XCTAssertEqual(AppModel.syncErrorKind(NSError(domain: "Something", code: 1), healthReadable: true), "other")
    }
}
