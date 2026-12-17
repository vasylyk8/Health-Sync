import Foundation

/// The Strava connection as the phone last saw it (from the server status).
struct StravaPushConfig: Codable, Equatable, Sendable {
    var connGen: Int
    var connectedAtMs: Int64
    /// "all" or "types".
    var mode: String
    var types: [String]
    /// "Help us build a better KROK" is on: only then is the sport group added to the analytics event.
    var insightsOn: Bool
    var needsReconnect: Bool
    /// "Recent workouts" reach (days) and size, as the server says (nil: an older server, or state saved before 1.2.5).
    var recentDays: Int? = nil
    var recentMax: Int? = nil
}

/// One workout on its way to Strava. Holds no measurements: ids, the type name and times only.
struct StravaPushItem: Codable, Equatable, Sendable {
    enum State: String, Codable, Sendable {
        /// Waiting for its route, for the sync, or for a retry.
        case waiting
        /// Waiting for the person (a new workout type) or not sendable in the pilot (unknown source, unsupported type).
        case held
        /// Not sent, by the rules (and the reason says which).
        case skipped
        /// Handed to the server; `reason` holds the delivery state it reported.
        case sent
    }

    var id: String
    var startMs: Int64
    var endMs: Int64
    var actName: String
    var firstSeen: Date
    var state: State
    var reason: String?
    var nextTry: Date?
    var attempts = 0
    /// The analytics decision last reported for this workout (reported again only when it changes).
    var reported: String?
    /// The person sent it from "Past workouts" (nil on items saved by older versions).
    var manual: Bool?
    /// The person tapped "Sync again" (it may have been deleted on Strava); cleared once the server answered.
    var again: Bool?
}

/// One row of "Recent workouts": a workout from the past year (the server's recentDays) and the phone's record of it (nil: never queued).
struct StravaRecentRow: Equatable, Sendable, Identifiable {
    var workout: StravaWorkout
    var item: StravaPushItem?
    /// A Sync button is shown.
    var canSync: Bool
    /// Tapping a synced row offers "Sync again" (KROK sent it; a kind Strava takes).
    var canSyncAgain = false
    var id: String { workout.id }
}

/// The second line of a "Recent workouts" row after the date: the distance (or the time when there is none), then the
/// recording app when it is not Apple's, e.g. "18.0 km", "1 h 5 min · Hevy", "50 m".
enum StravaRecentLine {
    static func detail(_ w: StravaWorkout, metric: Bool) -> String {
        var parts: [String] = []
        if let d = w.distanceM, d > 0 {
            parts.append(distance(d, metric: metric))
        } else {
            let s = w.durationS ?? Double(w.endMs - w.startMs) / 1000
            if s >= 60 { parts.append(duration(s)) }
        }
        if let app = w.appName, !app.isEmpty { parts.append(app) }
        return parts.joined(separator: " · ")
    }

    static func distance(_ m: Double, metric: Bool) -> String {
        if metric {
            return m < 1_000 ? "\(Int(m.rounded())) m" : String(format: "%.1f km", m / 1_000)
        }
        let miles = m / 1_609.344
        return miles < 0.1 ? "\(Int((m / 0.9144).rounded())) yd" : String(format: "%.1f mi", miles)
    }

    static func duration(_ s: Double) -> String {
        let minutes = Int((s / 60).rounded())
        return minutes < 60 ? "\(minutes) min" : (minutes % 60 == 0 ? "\(minutes / 60) h" : "\(minutes / 60) h \(minutes % 60) min")
    }
}

/// What a row of "Recent workouts" shows on its right. Kept to a few: Sync (a button), Syncing…, Synced, Failed, Check Strava
/// (KROK isn't sure it arrived), or Can't sync with a short reason under the date.
enum StravaRowStatus: Equatable, Sendable {
    case sync
    case syncing
    case synced
    /// After "Sync again": Strava still had it, so nothing changed (shown for a few seconds, then Synced again).
    case already
    case failed
    case check
    case cantSync(String)
    /// Intervals.icu: not sent, because it already had the session (from the watch, Strava or another app).
    case alreadyThere

    /// `delivery` is the server's record for a sent workout (KROK's own, never Strava's data); `sending` is a Sync tap in flight.
    static func of(_ row: StravaRecentRow, delivery: String?, sending: Bool, already: Bool = false) -> StravaRowStatus {
        if sending { return .syncing }
        if already { return .already }
        if row.canSync { return .sync }
        switch row.workout.source {
        case .stravaOrigin: return .cantSync("strava_origin")
        case .manualEntry: return .cantSync("manual_entry")
        default: break
        }
        guard let item = row.item else {
            return .cantSync(row.workout.source == .unknown ? "unknown_source" : "unsupported_type")
        }
        switch item.state {
        case .waiting:
            return .syncing
        case .held:
            return .cantSync(item.reason ?? "unsupported_type")
        case .skipped:
            switch item.reason {
            case "overlaps_strava_copy": return .synced
            case "not_synced", "file_rejected": return .failed
            default: return .cantSync(item.reason ?? "")
            }
        case .sent:
            switch delivery ?? item.reason ?? "posted" {
            case "processed", "handed", "duplicate": return .synced
            case "already_there": return .alreadyThere
            case "failed": return .failed
            case "delivery_unknown": return .check
            default: return .syncing
            }
        }
    }
}

extension StravaRowStatus {
    /// Intervals.icu's "Sync again": a sent workout that synced, may not have arrived, or was refused. The server checks
    /// Intervals.icu first, so a workout that is already there is never added twice.
    var intervalsOffersAgain: Bool { self == .synced || self == .check || self == .failed }
}

/// What the phone does with a new workout, before asking the server (which applies the same rules to its own copy).
enum StravaLocalDecision: Equatable, Sendable {
    case send
    case skip(String)
    case hold(String)

    /// The analytics value (`strava_push_decision`).
    var analytics: String {
        switch self {
        case .send: return "queued"
        case .skip("strava_origin"): return "blocked_strava_origin"
        case .skip("manual_entry"): return "blocked_manual"
        case .skip: return "skipped_type"
        case .hold("new_type"): return "held_new_type"
        case .hold("unknown_source"): return "held_unknown_source"
        case .hold: return "held_unsupported"
        }
    }
}

/// Where a queue sends workouts: Strava, or Intervals.icu (docs/integrations/plans/intervals-icu.md). Each destination has its
/// own queue, store and settings; the rules for which workouts may go are the same (`StravaPush.decide`).
struct PushDestination: Sendable {
    /// "strava" or "intervals".
    var key: String
    /// "Send <type> workouts?" is asked for a new type in "Some workouts" (Strava). Without it a type not ticked is skipped.
    var asksNewTypes: Bool
    var upload: @Sendable (_ workoutId: String, _ connGen: Int, _ startHint: Int64, _ fitGzip: String, _ manual: Bool, _ again: Bool) async throws -> StravaUploadAnswer

    static func strava(_ backend: Backend) -> PushDestination {
        PushDestination(key: "strava", asksNewTypes: true) { try await backend.stravaUpload(workoutId: $0, connGen: $1, startHint: $2, fitGzip: $3, manual: $4, again: $5) }
    }
    static func intervals(_ backend: Backend) -> PushDestination {
        PushDestination(key: "intervals", asksNewTypes: false) { try await backend.intervalsUpload(workoutId: $0, connVersion: $1, startHint: $2, fitGzip: $3, manual: $4, again: $5) }
    }
    static func xert(_ backend: Backend) -> PushDestination {
        PushDestination(key: "xert", asksNewTypes: false) { try await backend.xertUpload(workoutId: $0, connVersion: $1, startHint: $2, fitGzip: $3, manual: $4, again: $5) }
    }
    static func rideWithGPS(_ backend: Backend) -> PushDestination {
        PushDestination(key: "ride_with_gps", asksNewTypes: false) { try await backend.rwgpsUpload(workoutId: $0, connVersion: $1, startHint: $2, fitGzip: $3, manual: $4, again: $5) }
    }

    static func nolio(_ backend: Backend) -> PushDestination {
        PushDestination(key: "nolio", asksNewTypes: false) { try await backend.nolioUpload(workoutId: $0, connVersion: $1, startHint: $2, fitGzip: $3, manual: $4, again: $5) }
    }

    static func xhale(_ backend: Backend) -> PushDestination {
        PushDestination(key: "xhale", asksNewTypes: false) { try await backend.xhaleUpload(workoutId: $0, connVersion: $1, startHint: $2, fitGzip: $3, manual: $4, again: $5) }
    }

    static func mmt(_ backend: Backend) -> PushDestination {
        PushDestination(key: "mmt", asksNewTypes: false) { try await backend.mmtUpload(workoutId: $0, connVersion: $1, startHint: $2, fitGzip: $3, manual: $4, again: $5) }
    }

    static func mmf(_ backend: Backend) -> PushDestination {
        PushDestination(key: "mmf", asksNewTypes: false) { try await backend.mmfUpload(workoutId: $0, connVersion: $1, startHint: $2, fitGzip: $3, manual: $4, again: $5) }
    }
}

/// Persisted state of the push. Kept on the phone only, excluded from backups.
struct StravaPushState: Codable, Equatable, Sendable {
    var config: StravaPushConfig?
    var items: [String: StravaPushItem] = [:]
    /// Workout types the person has seen in the type list or answered about: a later workout of one of them that is not
    /// selected is skipped without asking.
    var knownTypes: [String] = []
    /// When "Send <type> workouts to Strava?" was asked, per type.
    var promptedTypes: [String: Date] = [:]
}

protocol StravaPushStore: Sendable {
    func load() -> StravaPushState
    func save(_ state: StravaPushState)
}

/// A JSON file in Application Support, excluded from iCloud and iTunes backups.
final class FileStravaPushStore: StravaPushStore, @unchecked Sendable {
    private let url: URL
    private let lock = NSLock()

    /// `folder`: one per destination ("strava", "intervals").
    init(directory: URL? = nil, folder: String = "strava") {
        let base = directory ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent(folder, isDirectory: true)
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        var dir = base
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        url = base.appendingPathComponent("push.json")
    }

    func load() -> StravaPushState {
        lock.withLock {
            guard let data = try? Data(contentsOf: url), let s = try? JSONDecoder().decode(StravaPushState.self, from: data) else { return StravaPushState() }
            return s
        }
    }

    func save(_ state: StravaPushState) {
        lock.withLock {
            guard let data = try? JSONEncoder().encode(state) else { return }
            try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }
}

final class MemoryStravaPushStore: StravaPushStore, @unchecked Sendable {
    private let lock = NSLock()
    private var state = StravaPushState()
    func load() -> StravaPushState { lock.withLock { state } }
    func save(_ state: StravaPushState) { lock.withLock { self.state = state } }
}

/// Sends new Apple Health workouts to Strava (docs/STRAVA.md) or, as a second instance, to Intervals.icu automatically. Runs after each sync, when iOS wakes the app
/// for a new workout or route, and at launch; the server decides again from its own copy and never sends a file twice.
actor StravaPush {
    /// Outdoor workouts of these types usually have a GPS route, which Apple Health often saves a little after the workout.
    static let routeTypes: Set<String> = ["Running", "Cycling", "Walking", "Hiking", "Wheelchair Walk Pace", "Wheelchair Run Pace", "Hand Cycling",
                                          "Cross Country Skiing", "Downhill Skiing", "Snowboarding", "Paddle Sports", "Rowing", "Swimming",
                                          "Sailing", "Surfing Sports", "Skating Sports"]
    /// The longest a workout waits for its route before it is sent without one.
    static let routeWait: TimeInterval = 15 * 60
    /// How long "Send <type> workouts to Strava?" waits for an answer (then: no).
    static let promptWait: TimeInterval = 7 * 86_400
    /// Workouts are looked for this far back (the connection date is the hard limit).
    static let lookBack: TimeInterval = 8 * 86_400
    /// The server has not synced a workout for this long: give up on it.
    static let syncWait: TimeInterval = 3 * 86_400
    /// "Recent workouts": how far back the person may send a workout by hand, and at most how many are listed. The server
    /// sets both with its status (so they change without an app build); these are used until it says.
    static let defaultRecentDays = 365
    static let defaultRecentMax = 200
    static func recentDays(_ days: Int?) -> Int { min(max(days ?? defaultRecentDays, 1), 3650) }
    static func recentMax(_ count: Int?) -> Int { min(max(count ?? defaultRecentMax, 1), 1000) }
    static func pastWindow(_ c: StravaPushConfig?) -> TimeInterval { Double(recentDays(c?.recentDays)) * 86_400 }

    private let health: StravaHealth
    private let destination: PushDestination
    private let store: StravaPushStore
    private let rules: StravaRules
    private let now: @Sendable () -> Date
    /// Analytics (name, enum properties); never values.
    private let report: @Sendable (String, [String: String]) -> Void
    /// Asks "Send <type> workouts to Strava?" (a local notification).
    private let ask: @Sendable (String) async -> Void
    private var running = false

    /// `destination`: nil is Strava.
    init(health: StravaHealth, backend: Backend, store: StravaPushStore, destination: PushDestination? = nil, rules: StravaRules = .bundled, now: @escaping @Sendable () -> Date = { Date() },
         report: @escaping @Sendable (String, [String: String]) -> Void = { _, _ in }, ask: @escaping @Sendable (String) async -> Void = { _ in }) {
        self.health = health
        self.destination = destination ?? .strava(backend)
        self.store = store
        self.rules = rules
        self.now = now
        self.report = report
        self.ask = ask
    }

    /// The rules, in the server's order (firebase/functions/src/strava/upload.ts `decide`), for one workout.
    /// A workout the person picked by hand is sent whatever its type.
    static func decide(_ w: StravaWorkout, config: StravaPushConfig, knownTypes: [String], rules: StravaRules, manual: Bool = false, asksNewTypes: Bool = true) -> StravaLocalDecision {
        switch w.source {
        case .stravaOrigin: return .skip("strava_origin")
        case .manualEntry: return .skip("manual_entry")
        default: break
        }
        if !manual && config.mode == "types" && !config.types.contains(w.actName) {
            return knownTypes.contains(w.actName) || !asksNewTypes ? .skip("type_not_selected") : .hold("new_type")
        }
        if w.source == .unknown { return .hold("unknown_source") }
        if rules.fitSport(actName: w.actName, indoor: w.indoor) == nil { return .hold("unsupported_type") }
        return .send
    }

    /// Called with each server status. A new connection (or none) starts over: nothing from an earlier one is sent.
    func update(config: StravaPushConfig?) {
        var s = store.load()
        if config?.connGen != s.config?.connGen {
            s.items = [:]
            s.promptedTypes = [:]
        }
        s.config = config
        store.save(s)
    }

    /// The person saw the type list (Strava settings): those types no longer count as new.
    func noteKnownTypes(_ types: [String]) {
        var s = store.load()
        s.knownTypes = Array(Set(s.knownTypes).union(types)).sorted()
        store.save(s)
    }

    /// The answer to "Send <type> workouts to Strava?". The caller saves the new type list on the server when `send`.
    func answer(type: String, send: Bool) {
        var s = store.load()
        s.knownTypes = Array(Set(s.knownTypes).union([type])).sorted()
        s.promptedTypes[type] = nil
        if send, var config = s.config, !config.types.contains(type) {
            config.types = (config.types + [type]).sorted()
            s.config = config
        }
        for (id, item) in s.items where item.state == .held && item.reason == "new_type" && item.actName == type {
            var next = item
            next.state = send ? .waiting : .skipped
            next.reason = send ? nil : "type_not_selected"
            next.nextTry = nil
            s.items[id] = next
        }
        store.save(s)
        report("strava_new_type_prompt", ["answer": send ? "yes" : "no"])
    }

    /// For the Strava screen: the newest first.
    func items() -> [StravaPushItem] {
        store.load().items.values.sorted { $0.startMs > $1.startMs }
    }

    /// "Recent workouts": every workout within the server's reach (a year; newest first, at most 200), each with what the phone knows about
    /// it and whether the person can sync it by hand (not sent or queued yet, and a kind Strava can take).
    func recentWorkouts() async -> [StravaRecentRow] {
        guard let config = store.load().config else { return [] }
        let found = (try? await health.workouts(endedAfter: now().addingTimeInterval(-Self.pastWindow(config)))) ?? []
        let items = store.load().items
        return found.sorted { $0.startMs > $1.startMs }.prefix(Self.recentMax(config.recentMax)).map { w in
            let item = items[w.id]
            let sendable = (w.source == .thirdParty || w.source == .appleNative) && rules.fitSport(actName: w.actName, indoor: w.indoor) != nil
            let open = item.map { $0.state == .skipped && !Self.finalSkips.contains($0.reason ?? "") } ?? true
            return StravaRecentRow(workout: w, item: item, canSync: sendable && open, canSyncAgain: sendable && item?.state == .sent)
        }
    }

    /// Skips that a Sync tap cannot change: Strava already has it, or it is gone from Apple Health.
    private static let finalSkips: Set<String> = ["overlaps_strava_copy", "not_found", "strava_origin", "manual_entry"]

    /// The person tapped Sync in "Recent workouts": it goes now, without waiting for its route (it is old enough).
    /// `again`: "Sync again" on a workout KROK already sent (the person may have deleted it on Strava).
    func sendNow(_ w: StravaWorkout, again: Bool = false) async {
        guard store.load().config != nil else { return }
        var s = store.load()
        let item = StravaPushItem(id: w.id, startMs: w.startMs, endMs: w.endMs, actName: w.actName,
                                  firstSeen: now().addingTimeInterval(-Self.routeWait), state: .waiting, manual: true, again: again ? true : nil)
        s.items[w.id] = item
        store.save(s)
        _ = await step(item, w)
    }

    /// Types waiting for "Send <type> workouts to Strava?".
    func pendingTypes() -> [String] {
        Array(Set(store.load().items.values.filter { $0.state == .held && $0.reason == "new_type" }.map(\.actName))).sorted()
    }

    /// Looks for new workouts and moves each one forward. Returns quickly when another run is going on.
    func run(deadline: Date) async {
        guard !running else { return }
        running = true
        defer { running = false }
        guard let config = store.load().config, !config.needsReconnect else { return }
        let start = now()
        let connectedAt = Date(timeIntervalSince1970: Double(config.connectedAtMs) / 1000)
        var since = max(connectedAt, start.addingTimeInterval(-Self.lookBack))
        // A past workout the person sent that still waits for a retry is older: look back far enough for it.
        let manualIds = Set(store.load().items.values.filter { $0.manual == true && $0.state == .waiting }.map(\.id))
        if !manualIds.isEmpty { since = min(since, start.addingTimeInterval(-Self.pastWindow(config))) }
        let found: [StravaWorkout]
        do {
            found = try await health.workouts(endedAfter: since)
        } catch {
            return // Apple Health is locked or busy: the next wake-up tries again.
        }
        var byId: [String: StravaWorkout] = [:]
        for w in found where w.endMs > config.connectedAtMs || manualIds.contains(w.id) { byId[w.id] = w }

        var s = store.load()
        guard s.config?.connGen == config.connGen else { return }
        for w in byId.values where s.items[w.id] == nil {
            s.items[w.id] = StravaPushItem(id: w.id, startMs: w.startMs, endMs: w.endMs, actName: w.actName, firstSeen: start, state: .waiting)
        }
        // Finished items are kept as long as "Recent workouts" reaches back, so a row keeps showing Synced.
        s.items = s.items.filter { $0.value.state == .waiting || $0.value.state == .held || start.timeIntervalSince($0.value.firstSeen) < Self.pastWindow(config) }
        store.save(s)

        let order = s.items.values.filter { $0.state == .waiting || ($0.state == .held && $0.reason == "new_type") }.sorted { $0.startMs < $1.startMs }
        for item in order {
            guard now() < deadline else { break }
            // A workout waiting for its route is looked at on every run, so it goes as soon as the route is saved.
            if let next = item.nextTry, next > now(), item.reason != "waiting_route" { continue }
            guard let w = byId[item.id] else {
                // Deleted from Apple Health, or older than the look-back window: never sent.
                change(item.id) { $0.state = .skipped; $0.reason = "not_found" }
                continue
            }
            let carryOn = await step(item, w)
            if !carryOn { break }
        }
    }

    /// Moves one workout forward. Returns false when the whole run should stop (reconnect needed, disconnected).
    private func step(_ item: StravaPushItem, _ w: StravaWorkout) async -> Bool {
        let s = store.load()
        guard let config = s.config else { return false }
        let manual = item.manual == true
        let decision = Self.decide(w, config: config, knownTypes: s.knownTypes, rules: rules, manual: manual, asksNewTypes: destination.asksNewTypes)
        if item.reported != decision.analytics {
            var props = ["decision": decision.analytics]
            if config.insightsOn { props["category"] = Self.category(w.actName) }
            report("strava_push_decision", props)
            change(item.id) { $0.reported = decision.analytics }
        }
        switch decision {
        case .skip(let why):
            change(item.id) { $0.state = .skipped; $0.reason = why }
            return true
        case .hold("new_type"):
            if let asked = s.promptedTypes[w.actName] {
                if now().timeIntervalSince(asked) > Self.promptWait {
                    // No answer within 7 days: this type is not sent.
                    var next = store.load()
                    next.knownTypes = Array(Set(next.knownTypes).union([w.actName])).sorted()
                    next.promptedTypes[w.actName] = nil
                    store.save(next)
                    change(item.id) { $0.state = .skipped; $0.reason = "no_answer" }
                    report("strava_new_type_prompt", ["answer": "timeout"])
                } else {
                    change(item.id) { $0.state = .held; $0.reason = "new_type" }
                }
            } else {
                var next = store.load()
                next.promptedTypes[w.actName] = now()
                store.save(next)
                change(item.id) { $0.state = .held; $0.reason = "new_type" }
                await ask(w.actName)
            }
            return true
        case .hold(let why):
            change(item.id) { $0.state = .held; $0.reason = why }
            return true
        case .send:
            break
        }

        guard let sport = rules.fitSport(actName: w.actName, indoor: w.indoor) else { return true }
        // Outdoor GPS workouts: wait (up to 15 minutes from first seen) for Apple Health to save the route.
        if !w.indoor && Self.routeTypes.contains(w.actName) && now().timeIntervalSince(item.firstSeen) < Self.routeWait {
            // Apple Health could not answer: read the workout below anyway.
            var routeAnswer: Bool?? = .some(true)
            do { routeAnswer = .some(try await health.hasRoute(w.id)) } catch {}
            if let answer = routeAnswer {
                if answer == nil {
                    change(item.id) { $0.state = .skipped; $0.reason = "not_found" }
                    return true
                }
                if answer == false {
                    change(item.id) { $0.state = .waiting; $0.reason = "waiting_route"; $0.nextTry = item.firstSeen.addingTimeInterval(Self.routeWait) }
                    return true
                }
            }
        }

        let input: FITInput?
        do {
            input = try await health.fitInput(w, sport: sport)
        } catch {
            retryLater(item)
            return true
        }
        guard let input else {
            change(item.id) { $0.state = .skipped; $0.reason = "not_found" }
            return true
        }
        let gz = Gzip.compress(FITEncoder.encode(input)).base64EncodedString()
        do {
            let answer = try await destination.upload(w.id, config.connGen, w.startMs, gz, manual, item.again == true)
            switch answer {
            case .sent(let state), .already(let state):
                change(item.id) { $0.state = .sent; $0.reason = state; $0.nextTry = nil; $0.again = nil }
            case .skipped(let why):
                change(item.id) { $0.state = .skipped; $0.reason = why; $0.nextTry = nil; $0.again = nil }
            case .retry(let why, let afterMs):
                if why == "not_synced_yet" && now().timeIntervalSince(item.firstSeen) > Self.syncWait {
                    change(item.id) { $0.state = .skipped; $0.reason = "not_synced" }
                } else {
                    change(item.id) { $0.state = .waiting; $0.reason = why; $0.attempts += 1; $0.nextTry = self.now().addingTimeInterval(Double(max(afterMs, 30_000)) / 1000) }
                }
            case .reconnect:
                var next = store.load()
                next.config?.needsReconnect = true
                store.save(next)
                return false
            case .disconnected:
                return false
            }
        } catch {
            retryLater(item)
        }
        return true
    }

    /// 1, 5, 15 minutes, then hourly.
    private func retryLater(_ item: StravaPushItem) {
        let waits: [TimeInterval] = [60, 300, 900, 3_600]
        change(item.id) { $0.state = .waiting; $0.reason = nil; $0.attempts += 1; $0.nextTry = self.now().addingTimeInterval(waits[min(item.attempts, waits.count - 1)]) }
    }

    private func change(_ id: String, _ edit: (inout StravaPushItem) -> Void) {
        var s = store.load()
        guard var item = s.items[id] else { return }
        edit(&item)
        s.items[id] = item
        store.save(s)
    }

    /// The coarse sport group sent with the analytics event (only for people who said yes to "Help us build a better KROK").
    static func category(_ actName: String) -> String {
        let a = actName.lowercased()
        if a.contains("run") { return "run" }
        if a.contains("cycl") || a.contains("bik") || a.contains("ride") { return "ride" }
        if a.contains("walk") || a.contains("hik") { return "walk_hike" }
        if a.contains("swim") { return "swim" }
        if ["strength", "functional", "core", "weight", "crosstraining", "cross training"].contains(where: { a.contains($0) }) { return "strength" }
        return "other"
    }
}
