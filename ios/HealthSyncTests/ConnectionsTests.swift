import HealthKit
import UIKit
import XCTest
@testable import HealthSync

/// The Connections screen and new home (docs/integrations/connections-hub.md): row states, the Home summary, the catalog,
/// Try asking and the sync badge.
final class ConnectionsTests: XCTestCase {
    private let strava = ServiceCatalog.service("strava")!
    private let intervals = ServiceCatalog.service("intervals")!
    private let garmin = ServiceCatalog.service("garmin")!

    private func snap(offered: Bool = true, connected: Bool = false, status: String? = nil, waiting: Bool = false) -> ServiceSnapshot {
        ServiceSnapshot(offered: offered, connected: connected, status: status, needsReconnect: connected && status == "reconnect", waiting: waiting)
    }

    func testRowStates() {
        XCTAssertEqual(ServiceCatalog.state(of: intervals, snapshot: snap(), requested: false), .notConnected)
        XCTAssertEqual(ServiceCatalog.state(of: intervals, snapshot: snap(connected: true, status: "ok"), requested: false), .connected)
        XCTAssertEqual(ServiceCatalog.state(of: intervals, snapshot: snap(connected: true, status: "syncing"), requested: false), .syncing)
        XCTAssertEqual(ServiceCatalog.state(of: intervals, snapshot: snap(connected: true, status: "reconnect"), requested: false),
                       .needsYou(Copy.Connections.signInAgain))
        XCTAssertEqual(ServiceCatalog.state(of: strava, snapshot: snap(connected: true, status: "ok", waiting: true), requested: false),
                       .needsYou(Copy.Connections.questionWaiting))
        // Strava with workouts on their way: busy, not just "On".
        var sending = snap(connected: true, status: "ok"); sending.sending = true
        XCTAssertEqual(ServiceCatalog.state(of: strava, snapshot: sending, requested: false), .syncing)
        // An error that isn't "sign in again" still reads as on; the service's own sheet says what's wrong.
        XCTAssertEqual(ServiceCatalog.state(of: intervals, snapshot: snap(connected: true, status: "error"), requested: false), .connected)
    }

    func testSwitchedOffServiceIsNeverConnectable() {
        // Flag off for this account and not connected: shown as not yet, never "Connect".
        XCTAssertEqual(ServiceCatalog.state(of: intervals, snapshot: snap(offered: false), requested: false), .notYet)
        XCTAssertEqual(ServiceCatalog.state(of: intervals, snapshot: nil, requested: true), .requested)
        // Flag off but already connected: still shown as connected (connections keep working).
        XCTAssertEqual(ServiceCatalog.state(of: intervals, snapshot: snap(offered: false, connected: true, status: "ok"), requested: false), .connected)
        // Not built: always not yet, whatever the server says.
        let unbuilt = ServiceCatalog.service("oura")!
        XCTAssertEqual(ServiceCatalog.state(of: unbuilt, snapshot: snap(connected: true), requested: false), .notYet)
        XCTAssertEqual(ServiceCatalog.state(of: unbuilt, snapshot: nil, requested: true), .requested)
    }

    func testSummaryCountsAppleHealthAndPutsProblemsFirst() {
        XCTAssertEqual(ServiceCatalog.summary([.notYet, .notConnected]), "1 on")
        XCTAssertEqual(ServiceCatalog.summary([.connected, .syncing, .notYet]), "3 on")
        XCTAssertEqual(ServiceCatalog.summary([.connected, .needsYou("x")]), "1 needs you")
        // The AIs set up count too (Apple Health + Claude + one service).
        XCTAssertEqual(ServiceCatalog.summary([.connected, .notYet], assistants: 1), "3 on")
    }

    /// Every AI and every built service has its logo in the app; services not built yet keep the letter.
    /// Built services that keep the letter until their brand's logo rules are checked (docs/integrations/LAUNCH_CHECKLIST.md).
    private let logoAwaitingBrandCheck: Set<String> = ["garmin", "suunto", "google_health", "airthings"]

    func testLogos() {
        XCTAssertFalse(AIProvider.all.map(\.id).contains("antigravity"))
        XCTAssertTrue(AIProvider.known.map(\.id).contains("antigravity"))
        XCTAssertFalse(AIProvider.all.map(\.id).contains("muse"))
        XCTAssertTrue(AIProvider.known.map(\.id).contains("muse"))
        XCTAssertFalse(AIProvider.all.map(\.id).contains("perplexity"))
        XCTAssertTrue(AIProvider.known.map(\.id).contains("perplexity"))
        XCTAssertFalse(AIProvider.all.map(\.id).contains("grok"))
        XCTAssertTrue(AIProvider.known.map(\.id).contains("grok"))
        XCTAssertFalse(AIProvider.all.map(\.id).contains("manus"))
        XCTAssertTrue(AIProvider.known.map(\.id).contains("manus"))
        XCTAssertFalse(AIProvider.all.map(\.id).contains("notion"))
        XCTAssertTrue(AIProvider.known.map(\.id).contains("notion"))
        for id in ["codex", "claudecode", "cursor", "geminicli", "openclaw", "hermes", "devagent"] {
            XCTAssertFalse(AIProvider.all.map(\.id).contains(id), "\(id) stays off Home")
            XCTAssertTrue(AIProvider.known.map(\.id).contains(id), "\(id) is known in Connections")
        }
        for p in AIProvider.all {
            guard case .logo(let asset) = p.tile else { return XCTFail("\(p.id) has no logo tile") }
            XCTAssertNotNil(UIImage(named: asset), asset)
        }
        for p in AIProvider.connectedOnly {
            switch p.tile {
            case .letter: break
            case .logo(let asset): XCTAssertNotNil(UIImage(named: asset), asset)
            case .health, .symbol: XCTFail("\(p.id)")
            }
        }
        for s in ServiceCatalog.all {
            switch s.tile {
            case .logo(let asset):
                XCTAssertNotNil(s.sheet, "\(s.id): only built services show a logo")
                XCTAssertNotNil(UIImage(named: asset), asset)
            case .letter:
                if logoAwaitingBrandCheck.contains(s.id) {
                    XCTAssertNotNil(s.sheet, "\(s.id): only built services wait for a logo")
                } else {
                    XCTAssertNil(s.sheet, "\(s.id) is built and needs a logo")
                }
            case .symbol:
                XCTAssertEqual(s.id, "apple_watch", "\(s.id): only the Apple Watch uses a symbol tile")
            case .health:
                XCTFail("\(s.id)")
            }
        }
    }

    /// Each Connections group: on first, then connectable now, then not in KROK yet; catalog order within each.
    func testGroupOrder() {
        let finalSurge = ServiceCatalog.service("final_surge")!, oura = ServiceCatalog.service("oura")!, whoop = ServiceCatalog.service("whoop")!
        let states: [String: ConnectionState] = ["intervals": .connected, "final_surge": .notConnected, "whoop": .requested]
        let ordered = ServiceCatalog.ordered([whoop, oura, finalSurge, intervals], state: { states[$0.id] ?? .notYet })
        XCTAssertEqual(ordered.map(\.id), ["intervals", "final_surge", "whoop", "oura"])
        let needs = ServiceCatalog.ordered([oura, intervals], state: { $0.id == "intervals" ? .needsYou("x") : .notYet })
        XCTAssertEqual(needs.first?.id, "intervals", "something that needs the person is on, so it leads")
    }

    /// An app that goes both ways is one row (owner, 19 Dec 2026): the "_out" entry stays in the catalog for the server's counts.
    func testTwoWayAppsAreOneRow() {
        let folded = ServiceCatalog.all.filter(ServiceCatalog.isFolded).map(\.id)
        XCTAssertEqual(Set(folded), ["final_surge_out", "trainingpeaks_out", "intervals_out", "suunto_out", "runalyze_out"])
        XCTAssertEqual(ServiceCatalog.twin(of: ServiceCatalog.service("intervals")!)?.id, "intervals_out")
        XCTAssertNil(ServiceCatalog.twin(of: ServiceCatalog.service("strava")!), "Strava only goes one way")
        XCTAssertFalse(ServiceCatalog.isFolded(ServiceCatalog.service("coros")!), "an out-only app keeps its own row")
        XCTAssertEqual(ServiceCatalog.all.first?.id, "apple_watch")
    }

    func testCatalog() {
        let ids = ServiceCatalog.all.map(\.id)
        XCTAssertEqual(Set(ids).count, ids.count, "ids are unique")
        XCTAssertTrue(ids.allSatisfy { $0.range(of: "^[a-z0-9_]+$", options: .regularExpression) != nil })
        XCTAssertEqual(Set(ServiceCatalog.all.filter { $0.sheet != nil }.map(\.id)), ["apple_watch", "strava", "garmin", "final_surge", "intervals", "intervals_out", "polar", "suunto", "concept2", "lyfta", "withings", "google_health", "airthings", "wahoo", "xert", "ride_with_gps", "nolio", "train_xhale", "map_my_tracks", "mapmyfitness"])
        // Only built services carry a line under their name (it must be true for KROK).
        XCTAssertTrue(ServiceCatalog.all.filter { $0.sheet == nil }.allSatisfy { $0.role == nil && $0.limitation == nil })
        XCTAssertEqual(ServiceCatalog.service("oura")!.requestAction, "request_oura")
        XCTAssertEqual(strava.openAction, "connection_strava")
    }

    // MARK: Try asking (shared/try-asking.json)

    private let lib = TryAskingLibrary.bundled
    private var cal: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "Europe/Berlin")!; return c }
    /// A Wednesday at noon (no plan-week moment).
    private var wednesday: Date { cal.date(from: DateComponents(year: 2026, month: 12, day: 16, hour: 12))! }

    private func ids(_ has: Set<String>, last: TryAskingSignals.LastWorkout? = nil, race: Date? = nil, copied: Set<String> = [], now: Date? = nil,
                     limit: Int = TryAsking.limit) -> [String] {
        TryAsking.pick(lib, signals: TryAskingSignals(has: has, lastWorkout: last, raceDay: race), copied: copied, now: now ?? wednesday, calendar: cal, limit: limit).map(\.id)
    }

    func testLibraryIsBundled() {
        XCTAssertNotEqual(lib, TryAskingLibrary.fallback, "shared/try-asking.json is in the app")
        XCTAssertGreaterThanOrEqual(lib.questions.count, 15)
    }

    func testOnlyQuestionsTheDataCanAnswer() {
        // Nothing known yet: only the question everyone can ask.
        XCTAssertEqual(ids([]), ["activity_month"])
        // A cyclist with sleep data never sees running, HRV, plan or race questions.
        // (All the questions it qualifies for; Home shows six a day.)
        let cyclist = ids(["workouts", "rides", "sleep"], limit: 100)
        XCTAssertTrue(cyclist.contains("ride_trend"))
        for q in ["last_run", "best_efforts", "easy_hr", "run_volume", "hrv_trend", "plan_week", "plan_next", "race_track", "swim_trend"] {
            XCTAssertFalse(cyclist.contains(q), q)
        }
        // Run breakdowns need GPS as well as runs.
        XCTAssertFalse(ids(["workouts", "runs"]).contains("last_run"))
        // needsAny: the plan look-ahead needs a plan and sleep or HRV.
        XCTAssertFalse(Set(TryAsking.pick(lib, signals: TryAskingSignals(has: ["plan"]), copied: [], now: wednesday, calendar: cal).map(\.id)).contains("plan_next"))
        XCTAssertTrue(lib.questions.contains { $0.id == "plan_next" })
        XCTAssertLessThanOrEqual(ids(["workouts", "runs", "gps", "sleep", "hrv", "plan", "race"]).count, TryAsking.limit)
    }

    func testRightNowQuestionsComeFirst() {
        let runner: Set<String> = ["workouts", "runs", "gps", "sleep", "hrv", "plan", "race"]
        let run = TryAskingSignals.LastWorkout(kind: .run, end: wednesday.addingTimeInterval(-2 * 3600))
        let race = cal.date(byAdding: .day, value: 30, to: wednesday)!
        let picked = TryAsking.pick(lib, signals: TryAskingSignals(has: runner, lastWorkout: run, raceDay: race), copied: [], now: wednesday, calendar: cal)
        XCTAssertEqual(picked.prefix(2).map(\.id), ["recent_workout", "race_track"])
        XCTAssertEqual(picked[0].text, "How did today’s run compare with my usual runs?")
        // Yesterday evening's ride; a workout older than a day is not "right now"; a race months away isn't either.
        let ride = TryAskingSignals.LastWorkout(kind: .ride, end: wednesday.addingTimeInterval(-16 * 3600))
        XCTAssertEqual(TryAsking.pick(lib, signals: TryAskingSignals(has: ["workouts", "rides"], lastWorkout: ride), copied: [], now: wednesday, calendar: cal)[0].text,
                       "How did yesterday’s ride compare with my usual rides?")
        let old = TryAskingSignals.LastWorkout(kind: .run, end: wednesday.addingTimeInterval(-30 * 3600))
        XCTAssertFalse(ids(runner, last: old).contains("recent_workout"))
        XCTAssertNotEqual(ids(runner, race: cal.date(byAdding: .day, value: 120, to: wednesday)!).first, "race_track")
        // Plan week: first on Sunday and Monday only.
        let monday = cal.date(byAdding: .day, value: -2, to: wednesday)!
        XCTAssertEqual(ids(["plan", "workouts"], now: monday).first, "plan_week")
        XCTAssertNotEqual(ids(["plan", "workouts"]).first, "plan_week")
    }

    func testCopiedQuestionsMoveBackAndDaysRotate() {
        let has: Set<String> = ["workouts", "runs", "gps", "sleep", "hrv"]
        let today = ids(has)
        XCTAssertNotEqual(ids(has, copied: [today[0]]).first, today[0])
        // A copied "right now" question moves back too.
        let run = TryAskingSignals.LastWorkout(kind: .run, end: wednesday.addingTimeInterval(-3600))
        XCTAssertEqual(ids(has, last: run).first, "recent_workout")
        XCTAssertNotEqual(ids(has, last: run, copied: ["recent_workout"]).first, "recent_workout")
        let tomorrow = ids(has, now: cal.date(byAdding: .day, value: 1, to: wednesday)!)
        XCTAssertNotEqual(today.first, tomorrow.first, "Home doesn't open on the same question every day")
    }

    func testSignalsFromWhatThePhoneKnows() {
        var stats = SyncStatsSnapshot()
        stats.workouts = 3; stats.gpsPoints = 100; stats.sleepMinutes = 400
        let s = TryAskingSignals.make(stats: stats, recentKinds: [.run], lastWorkout: nil, plan: true, raceDay: nil)
        XCTAssertEqual(s.has, ["workouts", "runs", "gps", "sleep", "plan"])
        XCTAssertEqual(TryAskingSignals.kind(.cycling), .ride)
        XCTAssertEqual(TryAskingSignals.kind(.traditionalStrengthTraining), .other)
    }

    // MARK: Status line

    private func status(_ change: (inout HomeStatus.Inputs) -> Void = { _ in }) -> HomeStatus {
        let now = Date()
        var i = HomeStatus.Inputs(lines: SyncStatus.lines(lastChecked: now.addingTimeInterval(-120), checking: false, failed: false, now: now),
                                  facts: ["2,839 days of history", "412 workouts"])
        change(&i)
        return HomeStatus.make(i)
    }

    func testStatusLineRotatesOnlyWhenNothingNeedsThePerson() {
        let ok = status()
        XCTAssertEqual(ok.tone, .ok)
        XCTAssertEqual(ok.texts, ["Up to date · checked 2 min ago", "2,839 days of history", "412 workouts"])
        // Each problem stops the rotation, in orange, with something to tap. None is ever shown as up to date.
        let issue = status { $0.syncIssue = "Uploads paused" }
        XCTAssertEqual(issue.tone, .problem); XCTAssertEqual(issue.texts.count, 1)
        XCTAssertEqual(issue.tap, .detail(title: Copy.Home.waitingToSync, text: "Uploads paused"))
        XCTAssertEqual(status { $0.limitedFrom = "Nov 11" }.tap, .history)
        XCTAssertEqual(status { $0.needsYou = "Intervals.icu" }.texts, ["Intervals.icu needs you · tap to fix"])
        XCTAssertEqual(status { $0.needsYou = "Intervals.icu" }.tap, .connections)
        XCTAssertEqual(status { $0.noData = true }.tone, .problem)
        let now = Date()
        let failed = status { $0.lines = SyncStatus.lines(lastChecked: now.addingTimeInterval(-600), checking: false, failed: true, now: now) }
        XCTAssertEqual(failed.tone, .problem)
        let checking = status { $0.lines = SyncStatus.lines(lastChecked: now.addingTimeInterval(-3600), checking: true, failed: false, now: now) }
        XCTAssertEqual(checking.tone, .neutral)
        // A sync that stopped during the first sync, or limited history, shows instead of the progress.
        XCTAssertEqual(status { $0.firstSync = .init(headline: "Reading", estimate: "4 min"); $0.syncIssue = "Offline" }.tone, .problem)
        XCTAssertEqual(status { $0.firstSync = .init(headline: "Reading", estimate: "4 min"); $0.limitedFrom = "Nov 11" }.tap, .history)
        // First sync: what is being read, the time left with "keep the app open", and recent workouts when ready.
        let first = status { $0.firstSync = .init(headline: "Reading every day since 2019", estimate: "About 4 min left"); $0.recentReady = true }
        XCTAssertEqual(first.texts, ["Reading every day since 2019", "About 4 min left · Keep the app open.", Copy.StatusLine.recentReady])
        XCTAssertNil(first.tap)
    }

    func testDecodesConnectionsSwitch() throws {
        let old = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0}"#
        XCTAssertNil(try JSONDecoder().decode(ServerStatus.self, from: Data(old.utf8)).connections)
        let json = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0,"connections":{"offered":true}}"#
        XCTAssertEqual(try JSONDecoder().decode(ServerStatus.self, from: Data(json.utf8)).connections?.offered, true)
    }
}
