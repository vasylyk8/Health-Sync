import XCTest
@testable import HealthSync

@MainActor
final class InsightsNotificationsTests: XCTestCase {
    private func makeModel(_ backend: FakeBackend) -> (AppModel, UserDefaults) {
        let defaults = UserDefaults(suiteName: "insights-\(UUID().uuidString)")!
        defaults.set(true, forKey: AppModel.healthConnectedKey)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let model = AppModel(backend: backend, source: FakeHealthSource(), outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
        return (model, defaults)
    }

    func testInsightsScreenShowsOnlyWhenTheServerAsksAndRecordsYes() async {
        let backend = FakeBackend()
        let (model, _) = makeModel(backend)
        await model.answerNotifications(allow: false)
        await model.refreshStatus()
        model.considerPrompts()
        XCTAssertFalse(model.showInsightsAsk, "an older server (no insights field) never shows the screen")

        backend.insights = InsightsStatus(on: false, offered: true, askAgain: true)
        await model.refreshStatus()
        model.considerPrompts()
        XCTAssertTrue(model.showInsightsAsk)
        await model.answerInsights(yes: true)
        XCTAssertFalse(model.showInsightsAsk)
        XCTAssertEqual(backend.insightsAnswers, ["yes"])
        XCTAssertTrue(model.insightsOn)
    }

    func testInsightsScreenIsShownOncePerLaunch() async {
        let backend = FakeBackend()
        backend.insights = InsightsStatus(on: false, offered: true, askAgain: true)
        let (model, _) = makeModel(backend)
        await model.refreshStatus()
        model.considerPrompts()
        await model.answerInsights(yes: false)
        XCTAssertEqual(backend.insightsAnswers, ["not_now"])
        backend.insights = InsightsStatus(on: false, offered: true, askAgain: true)
        await model.refreshStatus()
        model.considerPrompts()
        XCTAssertFalse(model.showInsightsAsk)
    }

    func testComingBackToTheAppAsksWhenTheServerStartedOfferingIt() async {
        // The app was opened while the server did not offer the screen yet (the notifications card came instead).
        let backend = FakeBackend()
        let (model, _) = makeModel(backend)
        model.phase = .home
        await model.answerNotifications(allow: false)
        await model.refreshPrompts()
        XCTAssertFalse(model.showInsightsAsk)
        // The server switches it on; the person switches away and back without closing the app.
        backend.insights = InsightsStatus(on: false, offered: true, askAgain: true)
        await model.refreshPrompts()
        XCTAssertTrue(model.showInsightsAsk, "asked on return, not only after a fresh start")
    }

    func testOnboardingAsksForSharingThenNotificationsWithoutAnAssistant() async {
        let backend = FakeBackend()
        backend.insights = InsightsStatus(on: false, offered: true, askAgain: true)
        let (model, _) = makeModel(backend)
        model.phase = .home
        await model.refreshPrompts()
        XCTAssertTrue(model.showInsightsAsk, "first the sharing question")
        XCTAssertFalse(model.showNotificationsAsk, "never two cards at once")
        await model.answerInsights(yes: false)
        XCTAssertTrue(model.showNotificationsAsk, "then notifications, even before an assistant is connected")
    }

    func testSettingsSwitchTurnsInsightsOff() async {
        let backend = FakeBackend()
        backend.insights = InsightsStatus(on: true, offered: true, askAgain: false)
        let (model, _) = makeModel(backend)
        await model.refreshStatus()
        XCTAssertTrue(model.insightsOffered)
        await model.setInsights(on: false)
        XCTAssertEqual(backend.insightsAnswers, ["off"])
        XCTAssertFalse(model.insightsOn)
    }

    func testSkippingNotificationsRemembersTheAnswerAndTurnsEveryKindOff() async {
        let backend = FakeBackend()
        let (model, defaults) = makeModel(backend)
        model.phase = .home
        await model.answerNotifications(allow: false)
        XCTAssertTrue(model.notificationPrefs.asked)
        XCTAssertEqual(model.notificationPrefs, NotificationPrefs(asked: true, sync: false, workout: false, news: false))
        XCTAssertFalse(model.notificationsOn)
        XCTAssertEqual(NotificationPrefs.load(defaults), model.notificationPrefs)
        XCTAssertEqual(backend.pushSettings.count, 1)
        XCTAssertTrue(backend.pushSettings[0].clearToken)
        XCTAssertNil(backend.pushSettings[0].token)
    }

    func testTurningNotificationsOffInSettingsStopsEveryKind() async {
        let backend = FakeBackend()
        let (model, _) = makeModel(backend)
        model.phase = .home
        await model.setNotifications(on: false)
        XCTAssertEqual(model.notificationPrefs, NotificationPrefs(asked: true, sync: false, workout: false, news: false))
        XCTAssertEqual(backend.pushSettings.last?.news, false)
        XCTAssertEqual(backend.pushSettings.last?.sync, false)
    }

    func testNotificationDefaultsLeaveNewsOff() {
        let prefs = NotificationPrefs.load(UserDefaults(suiteName: "prefs-\(UUID().uuidString)")!)
        XCTAssertEqual(prefs, NotificationPrefs(asked: false, sync: true, workout: true, news: false))
    }

    func testCrashReportsSwitchIsRemembered() {
        let (model, defaults) = makeModel(FakeBackend())
        XCTAssertTrue(model.crashReportsOn)
        model.setCrashReports(on: false)
        XCTAssertTrue(defaults.bool(forKey: AppModel.crashReportsOffKey))
    }
}

final class WorkoutReminderTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private var prefs: NotificationPrefs { NotificationPrefs(asked: true, sync: true, workout: true, news: false) }
    private func workout(minutes: Double, endedAgo: TimeInterval, id: String = "w1") -> WorkoutReminder.Workout {
        WorkoutReminder.Workout(id: id, end: now.addingTimeInterval(-endedAgo), duration: minutes * 60)
    }

    func testRemindsForARecentWorkoutOfTenMinutesOrMore() {
        XCTAssertTrue(WorkoutReminder.shouldNotify(workout(minutes: 30, endedAgo: 600), prefs: prefs, assistant: "ChatGPT", lastDay: nil, lastWorkout: nil, now: now))
        XCTAssertFalse(WorkoutReminder.shouldNotify(workout(minutes: 9, endedAgo: 600), prefs: prefs, assistant: "ChatGPT", lastDay: nil, lastWorkout: nil, now: now))
        XCTAssertFalse(WorkoutReminder.shouldNotify(workout(minutes: 30, endedAgo: 4 * 3600), prefs: prefs, assistant: "ChatGPT", lastDay: nil, lastWorkout: nil, now: now))
    }

    func testAtMostOncePerDayAndNeverTwiceForOneWorkout() {
        let today = WorkoutReminder.dayKey(now)
        XCTAssertFalse(WorkoutReminder.shouldNotify(workout(minutes: 30, endedAgo: 600, id: "w2"), prefs: prefs, assistant: "Claude", lastDay: today, lastWorkout: "w1", now: now))
        XCTAssertFalse(WorkoutReminder.shouldNotify(workout(minutes: 30, endedAgo: 600, id: "w1"), prefs: prefs, assistant: "Claude", lastDay: "2000-1-1", lastWorkout: "w1", now: now))
    }

    func testNeedsAnAssistantAndTheSwitchOn() {
        XCTAssertFalse(WorkoutReminder.shouldNotify(workout(minutes: 30, endedAgo: 600), prefs: prefs, assistant: nil, lastDay: nil, lastWorkout: nil, now: now))
        var off = prefs
        off.workout = false
        XCTAssertFalse(WorkoutReminder.shouldNotify(workout(minutes: 30, endedAgo: 600), prefs: off, assistant: "Claude", lastDay: nil, lastWorkout: nil, now: now))
    }

    func testCopyNamesNoSportOrNumbers() {
        XCTAssertEqual(WorkoutReminder.title(assistant: "ChatGPT"), "Ask ChatGPT about your workout")
        XCTAssertFalse(WorkoutReminder.body.contains(where: \.isNumber))
    }
}
