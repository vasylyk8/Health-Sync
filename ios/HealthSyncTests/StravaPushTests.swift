import XCTest
@testable import HealthSync

/// The automatic Strava push on the phone, with a fake Apple Health, a fake server and a settable clock.
final class StravaPushTests: XCTestCase {
    private final class Health: StravaHealth, @unchecked Sendable {
        let lock = NSLock()
        var list: [StravaWorkout] = []
        var routes: [String: Bool] = [:]
        var reads = 0
        func workouts(endedAfter: Date) async throws -> [StravaWorkout] {
            lock.withLock { list.filter { Double($0.endMs) / 1000 >= endedAfter.timeIntervalSince1970 } }
        }
        func hasRoute(_ id: String) async throws -> Bool? {
            lock.withLock { list.contains { $0.id == id } ? (routes[id] ?? true) : nil }
        }
        func fitInput(_ w: StravaWorkout, sport: (sport: Int, subSport: Int)) async throws -> FITInput? {
            lock.withLock { reads += 1 }
            return FITInput(sport: sport.sport, subSport: sport.subSport, startMs: w.startMs, endMs: w.endMs, tzOffsetS: 0, pauses: [], route: [],
                            hr: [], power: [], cadence: [], distance: [], totals: .init())
        }
    }

    private final class Clock: @unchecked Sendable {
        let lock = NSLock()
        var t = Date(timeIntervalSince1970: 1_780_000_000)
        func now() -> Date { lock.withLock { t } }
        func advance(_ s: TimeInterval) { lock.withLock { t = t.addingTimeInterval(s) } }
    }

    private final class Log: @unchecked Sendable {
        let lock = NSLock()
        var events: [(String, [String: String])] = []
        var asked: [String] = []
    }

    private var health: Health!
    private var backend: FakeBackend!
    private var clock: Clock!
    private var log: Log!
    private var store: MemoryStravaPushStore!
    private var push: StravaPush!

    override func setUp() {
        health = Health()
        backend = FakeBackend()
        clock = Clock()
        log = Log()
        store = MemoryStravaPushStore()
        let clock = self.clock!, log = self.log!
        push = StravaPush(health: health, backend: backend, store: store, rules: .bundled, now: { clock.now() },
                          report: { name, props in log.lock.withLock { log.events.append((name, props)) } },
                          ask: { type in log.lock.withLock { log.asked.append(type) } })
    }

    private var connectedAtMs: Int64 { Int64(clock.now().timeIntervalSince1970 * 1000) - 3_600_000 }

    private func config(mode: String = "all", types: [String] = [], gen: Int = 1, insights: Bool = false) -> StravaPushConfig {
        StravaPushConfig(connGen: gen, connectedAtMs: connectedAtMs, mode: mode, types: types, insightsOn: insights, needsReconnect: false)
    }

    /// A workout that ended `minutesAgo` minutes before the clock.
    private func workout(_ id: String, _ act: String = "Running", source: StravaSourceClass = .thirdParty, indoor: Bool = false, minutesAgo: Double = 5) -> StravaWorkout {
        let end = Int64((clock.now().timeIntervalSince1970 - minutesAgo * 60) * 1000)
        return StravaWorkout(id: id, startMs: end - 1_800_000, endMs: end, actName: act, source: source, indoor: indoor)
    }

    private func run() async { await push.run(deadline: clock.now().addingTimeInterval(60)) }
    private func item(_ id: String) async -> StravaPushItem? { await push.items().first { $0.id == id } }

    func testThirdPartyWorkoutIsSentOnceOnly() async {
        await push.update(config: config())
        health.list = [workout("A")]
        await run()
        await run()
        XCTAssertEqual(backend.stravaUploads, ["A"])
        let a = await item("A")
        XCTAssertEqual(a?.state, .sent)
        XCTAssertEqual(log.events.filter { $0.0 == "strava_push_decision" }.map { $0.1["decision"] }, ["queued"])
        XCTAssertNil(log.events.first?.1["category"], "no sport group without the insights opt-in")
    }

    func testCategoryOnlyWithInsightsOptIn() async {
        await push.update(config: config(insights: true))
        health.list = [workout("A", "Cycling")]
        await run()
        XCTAssertEqual(log.events.first { $0.0 == "strava_push_decision" }?.1["category"], "ride")
    }

    func testStravaAndManualWorkoutsAreNotSent() async {
        await push.update(config: config())
        health.list = [workout("S", source: .stravaOrigin), workout("M", source: .manualEntry)]
        await run()
        XCTAssertEqual(backend.stravaUploads, [])
        let s = await item("S"), m = await item("M")
        XCTAssertEqual(s?.reason, "strava_origin")
        XCTAssertEqual(m?.reason, "manual_entry")
    }

    func testAppleWorkoutsAreSentLikeAnyOther() async {
        await push.update(config: config())
        health.list = [workout("W", source: .appleNative)]
        await run()
        XCTAssertEqual(backend.stravaUploads, ["W"])
    }

    /// A workout from before connecting is never sent on its own, but the person can sync it from "Recent workouts".
    func testPastWorkoutsAreSentOnlyWhenPicked() async {
        await push.update(config: config(mode: "types", types: ["Cycling"]))
        let old = workout("P", minutesAgo: 3 * 24 * 60)
        let strava = workout("S", source: .stravaOrigin, minutesAgo: 2 * 24 * 60)
        let months = workout("M", minutesAgo: 200 * 24 * 60)
        let tooOld = workout("O", minutesAgo: 366 * 24 * 60)
        health.list = [old, strava, months, tooOld]
        await run()
        XCTAssertEqual(backend.stravaUploads, [], "before connecting: not sent automatically")
        let recent = await push.recentWorkouts()
        XCTAssertEqual(recent.map(\.id), ["S", "P", "M"], "every workout of the past year, newest first")
        XCTAssertEqual(recent.filter(\.canSync).map(\.id), ["P", "M"], "Strava's own copies can't be synced")
        XCTAssertEqual(StravaRowStatus.of(recent[0], delivery: nil, sending: false), .cantSync("strava_origin"))
        XCTAssertEqual(StravaRowStatus.of(recent[1], delivery: nil, sending: false), .sync)
        XCTAssertEqual(StravaRowStatus.of(recent[1], delivery: nil, sending: true), .syncing)

        await push.sendNow(old)
        XCTAssertEqual(backend.stravaUploads, ["P"], "sent although Running is not a chosen type")
        XCTAssertEqual(backend.stravaManualUploads, ["P"])
        let p = await item("P")
        XCTAssertEqual(p?.state, .sent)
        let after = await push.recentWorkouts()
        let row = after.first { $0.id == "P" }!
        XCTAssertFalse(row.canSync, "a synced workout has no Sync button")
        XCTAssertEqual(StravaRowStatus.of(row, delivery: nil, sending: false), .syncing, "handed over, Strava not done yet")
        XCTAssertEqual(StravaRowStatus.of(row, delivery: "processed", sending: false), .synced)
        XCTAssertEqual(StravaRowStatus.of(row, delivery: "failed", sending: false), .failed)
        XCTAssertEqual(StravaRowStatus.of(row, delivery: "delivery_unknown", sending: false), .check)
        await run()
        XCTAssertEqual(backend.stravaUploads, ["P"], "never sent twice")

        // "Sync again" (deleted on Strava?): offered on the synced row, sent once more and marked as such for the server.
        XCTAssertTrue(row.canSyncAgain)
        XCTAssertFalse(recent[0].canSyncAgain, "never for Strava's own copies")
        await push.sendNow(old, again: true)
        XCTAssertEqual(backend.stravaUploads, ["P", "P"])
        XCTAssertEqual(backend.stravaAgainUploads, ["P"])
        let again = await item("P")
        XCTAssertEqual(again?.state, .sent)
        XCTAssertEqual(again?.reason, "duplicate", "the fake Strava still had it")
        XCTAssertNil(again?.again, "cleared once the server answered")
        XCTAssertEqual(StravaRowStatus.of(row, delivery: "duplicate", sending: false, already: true), .already)
        XCTAssertEqual(StravaRowStatus.of(row, delivery: "duplicate", sending: false), .synced)
        await run()
        XCTAssertEqual(backend.stravaUploads, ["P", "P"], "nothing more afterwards")
    }

    /// The server sets how far back "Recent workouts" reaches and how many it lists; a year and 200 until it says.
    func testRecentReachComesFromTheServer() async {
        health.list = [workout("A", minutesAgo: 1 * 24 * 60), workout("B", minutesAgo: 5 * 24 * 60), workout("C", minutesAgo: 400 * 24 * 60)]
        await push.update(config: config())
        var ids = await push.recentWorkouts().map(\.id)
        XCTAssertEqual(ids, ["A", "B"], "default: the past year")
        var c = config()
        c.recentDays = 3
        await push.update(config: c)
        ids = await push.recentWorkouts().map(\.id)
        XCTAssertEqual(ids, ["A"], "the server's 3 days")
        c.recentDays = 730
        c.recentMax = 2
        await push.update(config: c)
        ids = await push.recentWorkouts().map(\.id)
        XCTAssertEqual(ids, ["A", "B"], "at most the server's 2")
        XCTAssertEqual(Copy.Strava.recentFooter(days: 365, max: 200), "The past year, up to 200 workouts.")
        XCTAssertEqual(Copy.Strava.recentFooter(days: 730, max: 300), "The past 2 years, up to 300 workouts.")
        XCTAssertEqual(Copy.Strava.recentEmpty(days: 90), "No workouts in the last 90 days.")
        XCTAssertEqual(Copy.Strava.recentFooter(days: 90, max: 50), "The last 90 days, up to 50 workouts.")
        XCTAssertEqual(StravaPush.recentDays(nil), 365)
        XCTAssertEqual(StravaPush.recentDays(0), 1, "never nothing")
    }

    func testRecentRowDetailLine() {
        func w(dist: Double?, secs: Double?, app: String?) -> StravaWorkout {
            StravaWorkout(id: "X", startMs: 0, endMs: 3_900_000, actName: "Running", source: .thirdParty, indoor: false,
                          durationS: secs, distanceM: dist, appName: app)
        }
        XCTAssertEqual(StravaRecentLine.detail(w(dist: 18_031, secs: 6_162, app: nil), metric: true), "18.0 km")
        XCTAssertEqual(StravaRecentLine.detail(w(dist: 50, secs: 2_900, app: nil), metric: true), "50 m")
        XCTAssertEqual(StravaRecentLine.detail(w(dist: nil, secs: 3_870, app: "Hevy"), metric: true), "1 h 5 min · Hevy")
        XCTAssertEqual(StravaRecentLine.detail(w(dist: nil, secs: 2_700, app: nil), metric: true), "45 min")
        XCTAssertEqual(StravaRecentLine.detail(w(dist: nil, secs: nil, app: nil), metric: true), "1 h 5 min", "falls back to start and end")
        XCTAssertEqual(StravaRecentLine.detail(w(dist: nil, secs: 7_200, app: nil), metric: true), "2 h")
        XCTAssertEqual(StravaRecentLine.detail(w(dist: 16_093.44, secs: nil, app: "Runna"), metric: false), "10.0 mi · Runna")
        XCTAssertEqual(StravaRecentLine.detail(w(dist: 45.72, secs: nil, app: nil), metric: false), "50 yd")
    }

    func testPastWorkoutRetriesUntilTheServerHasIt() async {
        await push.update(config: config())
        let old = workout("P", minutesAgo: 5 * 24 * 60)
        health.list = [old]
        backend.stravaAnswer = .retry("not_synced_yet", afterMs: 60_000)
        await push.sendNow(old)
        let waiting = await item("P")
        XCTAssertEqual(waiting?.state, .waiting)
        backend.stravaAnswer = .sent("processed")
        clock.advance(120)
        await run()
        let sent = await item("P")
        XCTAssertEqual(sent?.state, .sent, "the retry finds the old workout although it is past the normal look-back")
        XCTAssertEqual(backend.stravaManualUploads, ["P", "P"])
    }

    func testUnknownSourceAndUnsupportedTypeAreHeld() async {
        await push.update(config: config())
        health.list = [workout("U", source: .unknown), workout("T", "Swim Bike Run")]
        await run()
        XCTAssertEqual(backend.stravaUploads, [])
        let u = await item("U"), t = await item("T")
        XCTAssertEqual(u?.state, .held)
        XCTAssertEqual(u?.reason, "unknown_source")
        XCTAssertEqual(t?.reason, "unsupported_type")
    }

    func testWorkoutsFromBeforeTheConnectionAreNeverSent() async {
        await push.update(config: config())
        health.list = [workout("OLD", minutesAgo: 120)]
        await run()
        XCTAssertEqual(backend.stravaUploads, [])
        let old = await item("OLD")
        XCTAssertNil(old)
    }

    func testNewTypeIsHeldAskedOnceThenSentOnYes() async {
        await push.update(config: config(mode: "types", types: ["Running"]))
        health.list = [workout("R"), workout("K1", "Downhill Skiing"), workout("K2", "Downhill Skiing", minutesAgo: 3)]
        await run()
        await run()
        XCTAssertEqual(backend.stravaUploads, ["R"])
        XCTAssertEqual(log.asked, ["Downhill Skiing"])
        let pending = await push.pendingTypes()
        XCTAssertEqual(pending, ["Downhill Skiing"])
        await push.answer(type: "Downhill Skiing", send: true)
        await run()
        XCTAssertEqual(Set(backend.stravaUploads), ["R", "K1", "K2"])
        XCTAssertTrue(log.events.contains { $0.0 == "strava_new_type_prompt" && $0.1["answer"] == "yes" })
    }

    func testNewTypeAnsweredNoIsSkippedAndNotAskedAgain() async {
        await push.update(config: config(mode: "types", types: ["Running"]))
        health.list = [workout("K1", "Yoga")]
        await run()
        await push.answer(type: "Yoga", send: false)
        health.list.append(workout("K2", "Yoga", minutesAgo: 1))
        await run()
        XCTAssertEqual(backend.stravaUploads, [])
        XCTAssertEqual(log.asked, ["Yoga"])
        let k2 = await item("K2")
        XCTAssertEqual(k2?.reason, "type_not_selected")
    }

    func testNoAnswerWithinSevenDaysSkips() async {
        await push.update(config: config(mode: "types", types: []))
        health.list = [workout("K", "Rowing")]
        await run()
        clock.advance(7 * 86_400 + 60)
        await run()
        let k = await item("K")
        XCTAssertEqual(k?.state, .skipped)
        XCTAssertEqual(k?.reason, "no_answer")
        XCTAssertTrue(log.events.contains { $0.0 == "strava_new_type_prompt" && $0.1["answer"] == "timeout" })
    }

    func testWaitsForTheRouteThenSendsAsSoonAsItArrives() async {
        await push.update(config: config())
        health.list = [workout("R", minutesAgo: 1)]
        health.routes["R"] = false
        await run()
        XCTAssertEqual(backend.stravaUploads, [])
        let r = await item("R")
        XCTAssertEqual(r?.reason, "waiting_route")
        clock.advance(60)
        health.routes["R"] = true
        await run()
        XCTAssertEqual(backend.stravaUploads, ["R"])
    }

    func testSendsWithoutRouteAfterFifteenMinutes() async {
        await push.update(config: config())
        health.list = [workout("R", minutesAgo: 1)]
        health.routes["R"] = false
        await run()
        clock.advance(16 * 60)
        await run()
        XCTAssertEqual(backend.stravaUploads, ["R"])
    }

    func testIndoorWorkoutDoesNotWaitForARoute() async {
        await push.update(config: config())
        health.list = [workout("I", indoor: true, minutesAgo: 1)]
        health.routes["I"] = false
        await run()
        XCTAssertEqual(backend.stravaUploads, ["I"])
    }

    func testServerNotReadyRetriesLaterNotSooner() async {
        await push.update(config: config())
        backend.stravaAnswer = .retry("not_synced_yet", afterMs: 120_000)
        health.list = [workout("A")]
        await run()
        await run()
        XCTAssertEqual(backend.stravaUploads, ["A"])
        backend.stravaAnswer = .sent("posted")
        clock.advance(121)
        await run()
        XCTAssertEqual(backend.stravaUploads, ["A", "A"])
        let a = await item("A")
        XCTAssertEqual(a?.state, .sent)
    }

    func testReconnectStopsSending() async {
        await push.update(config: config())
        backend.stravaAnswer = .reconnect
        health.list = [workout("A"), workout("B", minutesAgo: 2)]
        await run()
        XCTAssertEqual(backend.stravaUploads.count, 1)
        await run()
        XCTAssertEqual(backend.stravaUploads.count, 1, "nothing more until the person connects again")
    }

    func testANewConnectionStartsOver() async {
        await push.update(config: config(gen: 1))
        health.list = [workout("A")]
        await run()
        await push.update(config: config(gen: 2))
        let items = await push.items()
        XCTAssertTrue(items.isEmpty)
        await push.update(config: nil)
        await run()
        XCTAssertEqual(backend.stravaUploads, ["A"], "nothing is sent while disconnected")
    }

    func testDeletedWorkoutIsDropped() async {
        await push.update(config: config(mode: "types", types: []))
        health.list = [workout("A", "Rowing")]
        await run()
        health.list = []
        await push.answer(type: "Rowing", send: true)
        await run()
        XCTAssertEqual(backend.stravaUploads, [])
        let a = await item("A")
        XCTAssertEqual(a?.reason, "not_found")
    }

    func testCategories() {
        XCTAssertEqual(StravaPush.category("Running"), "run")
        XCTAssertEqual(StravaPush.category("Cycling"), "ride")
        XCTAssertEqual(StravaPush.category("Hiking"), "walk_hike")
        XCTAssertEqual(StravaPush.category("Swimming"), "swim")
        XCTAssertEqual(StravaPush.category("Traditional Strength Training"), "strength")
        XCTAssertEqual(StravaPush.category("Yoga"), "other")
    }

    func testFileStoreRoundTrip() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let file = FileStravaPushStore(directory: dir)
        var s = StravaPushState()
        s.knownTypes = ["Running"]
        file.save(s)
        XCTAssertEqual(FileStravaPushStore(directory: dir).load(), s)
        let excluded = try dir.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
        XCTAssertEqual(excluded, true)
    }

    // MARK: Intervals.icu (the same queue, a second destination)

    private func intervalsPush() -> StravaPush {
        let clock = self.clock!
        return StravaPush(health: health, backend: backend, store: MemoryStravaPushStore(), destination: .intervals(backend), rules: .bundled, now: { clock.now() })
    }

    func testIntervalsQueueSendsToIntervalsOnlyAndKeepsItsOwnRecord() async {
        let icu = intervalsPush()
        await push.update(config: config())
        await icu.update(config: config())
        health.list = [workout("A")]
        await icu.run(deadline: clock.now().addingTimeInterval(60))
        XCTAssertEqual(backend.intervalsUploads, ["A"])
        XCTAssertEqual(backend.stravaUploads, [], "each destination sends only through its own queue")
        await run()
        XCTAssertEqual(backend.stravaUploads, ["A"])
        let sent = await icu.items().first
        XCTAssertEqual(sent?.state, .sent)
        XCTAssertEqual(sent?.reason, "processed")
    }

    func testIntervalsSkipsAnUntickedTypeWithoutAsking() async {
        let icu = intervalsPush()
        await icu.update(config: config(mode: "types", types: ["Cycling"]))
        health.list = [workout("A")]
        await icu.run(deadline: clock.now().addingTimeInterval(60))
        XCTAssertEqual(backend.intervalsUploads, [])
        let a = await icu.items().first
        XCTAssertEqual(a?.state, .skipped)
        XCTAssertEqual(a?.reason, "type_not_selected")
        XCTAssertEqual(log.asked, [], "only Strava asks about new types")
    }

    func testIntervalsAlreadyThereRowReadsSkipped() {
        let w = workout("A")
        let item = StravaPushItem(id: "A", startMs: w.startMs, endMs: w.endMs, actName: w.actName, firstSeen: clock.now(), state: .sent, reason: "already_there")
        let row = StravaRecentRow(workout: w, item: item, canSync: false)
        XCTAssertEqual(StravaRowStatus.of(row, delivery: "already_there", sending: false), .alreadyThere)
        XCTAssertEqual(Copy.Strava.status(.alreadyThere), "Skipped")
    }

    func testIntervalsOffersSyncAgainWhenDeliveryWasUncertainOrRefused() {
        XCTAssertTrue(StravaRowStatus.check.intervalsOffersAgain, "a send that may not have arrived can be retried")
        XCTAssertTrue(StravaRowStatus.failed.intervalsOffersAgain)
        XCTAssertTrue(StravaRowStatus.synced.intervalsOffersAgain)
        XCTAssertFalse(StravaRowStatus.syncing.intervalsOffersAgain)
        XCTAssertFalse(StravaRowStatus.alreadyThere.intervalsOffersAgain)
        XCTAssertEqual(Copy.Intervals.againMessage(.check), Copy.Intervals.checkAgainMessage)
        XCTAssertEqual(Copy.Intervals.againMessage(.synced), Copy.Intervals.syncAgainMessage)
    }

    func testIntervalsFooterSaysOnlyWhatWasAllowed() {
        XCTAssertEqual(Copy.Intervals.connectedFooter(readsPlan: true, sends: true), Copy.Intervals.official)
        XCTAssertFalse(Copy.Intervals.connectedFooter(readsPlan: true, sends: false).contains("adds your workouts"))
        XCTAssertFalse(Copy.Intervals.connectedFooter(readsPlan: false, sends: true).contains("reads your calendar"))
    }

    func testNotAllowedAnswerMeansConnectAgain() throws {
        XCTAssertEqual(try StravaUploadAnswer.parse(["result": "not_allowed"]), .reconnect)
    }

}
