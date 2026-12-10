import Foundation

/// One product-analytics event: names, the app version, the build channel and counts only. Never Health values.
struct ProductEventPayload: Codable, Equatable, Sendable {
    var id: String
    var name: String
    var appVersion: String
    var channel: String
    var outcome: String?
    var durationMs: Int?
    var uploadedBatches: Int?
    var pendingBatches: Int?
    var createdAt: Date
    var attempts = 0
    /// The one enum property of screen_viewed, insights_answered, notifications_answered and notification_opened
    /// (for example ["screen": "home"]), or device_reported's region. Never Health data or free text.
    var extra: [String: String]? = nil
    /// device_reported only: the iOS major version.
    var osMajor: Int? = nil
    /// strava_settings_changed only: the "Skip Apple workouts" switch.
    var skipAppleNative: Bool? = nil
}

/// Which build this is: "debug" (Xcode), "testflight" (TestFlight and App Review, both have a sandbox receipt) or "appstore".
enum BuildChannel {
    static let current: String = {
        #if DEBUG
        return "debug"
        #else
        return Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt" ? "testflight" : "appstore"
        #endif
    }()
}

/// Product events wait here until the server has them, so an event from an offline sync, or from an app that is
/// closed right away, is still counted. Each has an id: the server records a resent event once.
struct ProductEventQueue {
    static let key = "productEventQueue.v1"
    static let maxEvents = 200
    /// The server refuses events older than 7 days; give up a little before.
    static let maxAge: TimeInterval = 6 * 86_400
    /// An event the server keeps refusing (for example while the account is being deleted) must not block the rest.
    static let maxAttempts = 20

    let defaults: UserDefaults
    var now: () -> Date = Date.init

    func load() -> [ProductEventPayload] {
        guard let data = defaults.data(forKey: Self.key), let events = try? JSONDecoder().decode([ProductEventPayload].self, from: data) else { return [] }
        let current = now()
        return events.filter { current.timeIntervalSince($0.createdAt) < Self.maxAge && $0.attempts < Self.maxAttempts }
    }

    private func save(_ events: [ProductEventPayload]) {
        if events.isEmpty { defaults.removeObject(forKey: Self.key); return }
        if let data = try? JSONEncoder().encode(events) { defaults.set(data, forKey: Self.key) }
    }

    func append(_ event: ProductEventPayload) {
        var events = load()
        // Opening the app again offline adds nothing: the server only keeps the first open.
        if event.name == "app_opened", events.contains(where: { $0.name == "app_opened" }) { return }
        events.append(event)
        if events.count > Self.maxEvents { events.removeFirst(events.count - Self.maxEvents) }
        save(events)
    }

    func remove(id: String) { save(load().filter { $0.id != id }) }

    func noteFailedAttempt(id: String) {
        save(load().map { var e = $0; if e.id == id { e.attempts += 1 }; return e })
    }

    /// Milliseconds the event has waited, as the server expects (relative, so the phone's clock setting does not matter).
    func queuedMs(_ event: ProductEventPayload) -> Int {
        max(0, min(Int(now().timeIntervalSince(event.createdAt) * 1_000), 7 * 86_400_000 - 60_000))
    }
}
