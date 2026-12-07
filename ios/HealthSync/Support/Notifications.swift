import Foundation
import HealthKit
import UserNotifications

/// The person's notification choices, kept on the phone and sent to the server (which needs them for sync alerts and news).
/// Feature news is off unless the person ticks it.
struct NotificationPrefs: Equatable {
    var asked = false
    var sync = true
    var workout = true
    var news = false

    static let key = "notificationPrefs.v1"

    static func load(_ defaults: UserDefaults) -> NotificationPrefs {
        guard let d = defaults.dictionary(forKey: key) else { return NotificationPrefs() }
        return NotificationPrefs(asked: d["asked"] as? Bool ?? false, sync: d["sync"] as? Bool ?? true,
                                 workout: d["workout"] as? Bool ?? true, news: d["news"] as? Bool ?? false)
    }

    func save(_ defaults: UserDefaults) {
        defaults.set(["asked": asked, "sync": sync, "workout": workout, "news": news], forKey: Self.key)
    }

    static func clear(_ defaults: UserDefaults) { defaults.removeObject(forKey: key) }
}

/// The post-workout nudge ("Ask ChatGPT about your workout"). A local notification: no workout details leave the phone
/// and none are shown on the lock screen. At most once a day, only for a workout of at least 10 minutes that ended in the
/// last 3 hours, only while an assistant is connected and the person kept workout reminders on.
enum WorkoutReminder {
    /// Which assistant to name ("ChatGPT", "Claude" or "your AI"); written by the app whenever it refreshes the server status.
    static let assistantKey = "workoutReminder.assistant"
    static let lastDayKey = "workoutReminder.lastDay"
    static let lastWorkoutKey = "workoutReminder.lastWorkout"
    static let minimumDuration: TimeInterval = 10 * 60
    static let maximumAge: TimeInterval = 3 * 3600

    struct Workout: Equatable { var id: String; var end: Date; var duration: TimeInterval }

    /// Whether `workout` deserves a reminder now (pure; unit-tested).
    static func shouldNotify(_ workout: Workout?, prefs: NotificationPrefs, assistant: String?, lastDay: String?, lastWorkout: String?, now: Date, calendar: Calendar = .current) -> Bool {
        guard let workout, prefs.workout, assistant != nil else { return false }
        guard workout.duration >= minimumDuration, now.timeIntervalSince(workout.end) <= maximumAge, workout.end <= now.addingTimeInterval(60) else { return false }
        guard workout.id != lastWorkout else { return false }
        return lastDay != dayKey(now, calendar: calendar)
    }

    static func dayKey(_ date: Date, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return "\(c.year ?? 0)-\(c.month ?? 0)-\(c.day ?? 0)"
    }

    static func title(assistant: String) -> String { "Ask \(assistant) about your workout" }
    static let body = "It's synced and ready. See how it compares with your usual."

    /// The newest workout that ended in the last 3 hours, read from Apple Health.
    static func latestWorkout(store: HKHealthStore, now: Date = Date()) async -> Workout? {
        guard HKHealthStore.isHealthDataAvailable() else { return nil }
        let predicate = HKQuery.predicateForSamples(withStart: now.addingTimeInterval(-maximumAge), end: now.addingTimeInterval(60), options: .strictEndDate)
        let sort = NSSortDescriptor(key: HKSampleSortIdentifierEndDate, ascending: false)
        return await withCheckedContinuation { continuation in
            let query = HKSampleQuery(sampleType: HKObjectType.workoutType(), predicate: predicate, limit: 1, sortDescriptors: [sort]) { _, samples, _ in
                guard let w = samples?.first as? HKWorkout else { continuation.resume(returning: nil); return }
                continuation.resume(returning: Workout(id: w.uuid.uuidString, end: w.endDate, duration: w.duration))
            }
            store.execute(query)
        }
    }

    /// Checks Apple Health and schedules the reminder if one is due. Safe to call from a background wake-up.
    static func check(store: HKHealthStore, defaults: UserDefaults, assistant: String?, now: Date = Date()) async {
        let prefs = NotificationPrefs.load(defaults)
        guard prefs.workout, assistant != nil else { return }
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }
        let workout = await latestWorkout(store: store, now: now)
        guard let workout, let assistant,
              shouldNotify(workout, prefs: prefs, assistant: assistant, lastDay: defaults.string(forKey: lastDayKey), lastWorkout: defaults.string(forKey: lastWorkoutKey), now: now) else { return }
        let content = UNMutableNotificationContent()
        content.title = title(assistant: assistant)
        content.body = body
        content.sound = .default
        content.userInfo = ["type": "workout"]
        let request = UNNotificationRequest(identifier: "workout-\(workout.id)", content: content, trigger: nil)
        do {
            try await UNUserNotificationCenter.current().add(request)
            defaults.set(dayKey(now), forKey: lastDayKey)
            defaults.set(workout.id, forKey: lastWorkoutKey)
        } catch {}
    }
}
