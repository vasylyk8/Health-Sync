import HealthKit
import XCTest
@testable import HealthSync

/// iOS 27 asks how much Apple Health history to share: "All Recorded Data" or "Past 30 Days". KROK remembers the answer,
/// tells the server in every batch (so it keeps older data and tells the AI it is not shared), shows it on Home, and reads
/// the history again when the person shares more.
final class HistoryAccessTests: XCTestCase {
    private var root: URL!
    private let limitDate = Date(timeIntervalSince1970: 1_780_000_000)
    private let workoutType = SyncType(id: HealthTypes.workoutId, kind: .workout, sampleType: nil)
    private var scope: SyncScope {
        var s = SyncScope(types: [workoutType], workoutQuantities: [], dailyMetrics: [DailyMetric(key: "rings", kind: .rings)])
        s.hourly = [HourlyMetric(name: "HeartRate", type: HKQuantityType(.heartRate), unit: HKUnit.count().unitDivided(by: .minute()), unitLabel: "count/min", cumulative: false, cols: ["avg", "min", "max"])]
        return s
    }

    override func setUp() {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    }

    private func workout(_ id: String) -> Record { ["k": "w", "id": .string(id), "s": 1, "e": 2, "act": 37, "actName": "Running"] }

    private func source(_ access: HistoryAccess) -> ScriptedSource {
        let s = ScriptedSource()
        s.access = access
        s.earliestDaily = Date(timeIntervalSinceNow: -3 * 86_400)
        s.recent = [workout("W1")]
        s.pages = [AnchoredPage(records: [workout("W1")], newAnchor: Data("A1".utf8), objectCount: 1)]
        s.hourly = SeriesRecords.hourlyChunks(name: "HeartRate", unit: "count/min", hours: [HourBucket(t: 3_600_000, v: 60, lo: 50, hi: 70)])
        return s
    }

    private func engine(_ source: ScriptedSource, _ up: RecordingUploader, _ box: Outbox) -> SyncEngine {
        SyncEngine(source: source, uploader: up, outbox: box, scope: scope)
    }

    private func sharedFrom(_ header: [String: Any]) -> Int64? { (header["sharedFrom"] as? NSNumber)?.int64Value }

    func testPastThirtyDaysIsSentInEveryBatchAndShownOnHome() async throws {
        let up = RecordingUploader()
        let box = Outbox(root: root)
        let e = engine(source(.limited(from: limitDate)), up, box)
        _ = try await e.run()
        XCTAssertFalse(up.uploaded.isEmpty)
        for u in up.uploaded { XCTAssertEqual(sharedFrom(u.header), limitDate.msValue, "batch \(u.type) carries the limit") }
        let p = await e.progress
        XCTAssertEqual(p.limitedFrom, limitDate)
        XCTAssertEqual(box.state.accessFrom, limitDate)
    }

    func testAllRecordedDataIsSentAsNullAndShowsNothing() async throws {
        let up = RecordingUploader()
        let e = engine(source(.full), up, Outbox(root: root))
        _ = try await e.run()
        for u in up.uploaded { XCTAssertTrue(u.header["sharedFrom"] is NSNull, "batch \(u.type) says all history is shared") }
        let p = await e.progress
        XCTAssertNil(p.limitedFrom)
    }

    func testAnUnknownAnswerSendsNothing() async throws {
        let up = RecordingUploader()
        _ = try await engine(source(.unknown), up, Outbox(root: root)).run()
        for u in up.uploaded { XCTAssertNil(u.header["sharedFrom"]) }
    }

    func testSharingMoreReadsTheHistoryAgainWithoutRestartingTheFirstSync() async throws {
        let src = source(.limited(from: limitDate))
        let up = RecordingUploader()
        let box = Outbox(root: root)
        let e = engine(src, up, box)
        _ = try await e.run()
        let hourlyReads = src.hourlyRanges.count
        // The person chose All Recorded Data in Settings; older workouts appear.
        src.access = .full
        src.earliestDaily = Date(timeIntervalSinceNow: -400 * 86_400)
        src.pages = [AnchoredPage(records: [workout("W0"), workout("W1")], newAnchor: Data("A2".utf8), objectCount: 2)]
        let seenBefore = src.anchorsSeen.count
        _ = try await e.run()
        XCTAssertNil(src.anchorsSeen[seenBefore], "the workout list is read from the beginning")
        XCTAssertEqual(box.state.anchors[HealthTypes.workoutId], Data("A2".utf8))
        let hourly = try XCTUnwrap(src.hourlyRanges.dropFirst(hourlyReads).first)
        XCTAssertLessThan(hourly.from.timeIntervalSinceNow, -399 * 86_400, "the hourly history is read from its new start")
        XCTAssertTrue(src.dailyRanges.contains { $0.from.timeIntervalSinceNow < -399 * 86_400 }, "the daily history is read from its new start")
        // Home does not turn back into a first sync.
        XCTAssertTrue(box.state.caughtUp.contains(HealthTypes.workoutId))
        XCTAssertNotNil(box.state.dailyFullAt)
        XCTAssertNotNil(box.state.hourlyAt)
        let p = await e.progress
        XCTAssertTrue(p.historyComplete)
        XCTAssertNil(p.limitedFrom)
        XCTAssertTrue(try XCTUnwrap(up.uploaded.last { $0.header["mode"] as? String == "anchored" }).header["sharedFrom"] is NSNull)
    }

    func testSharingLessReadsNothingAgain() async throws {
        let src = source(.full)
        let box = Outbox(root: root)
        let e = engine(src, RecordingUploader(), box)
        _ = try await e.run()
        src.access = .limited(from: limitDate)
        let seenBefore = src.anchorsSeen.count
        _ = try await e.run()
        XCTAssertEqual(src.anchorsSeen[seenBefore], Data("A1".utf8), "change capture continues where it was")
        XCTAssertEqual(box.state.accessFrom, limitDate)
    }

    func testAnInstallThatSyncedBeforeThisCheckReadsAgainOnceOnIOS27() async throws {
        let box = Outbox(root: root)
        // An older app synced (possibly while only 30 days were shared) and never asked.
        try box.update { s in
            s.anchors[HealthTypes.workoutId] = Data("OLD".utf8)
            s.caughtUp.insert(HealthTypes.workoutId)
            s.recentDone.insert(HealthTypes.workoutId)
            s.dailyFullAt = Date()
            s.hourlyThrough = Date()
            s.hourlyAt = Date()
            s.lastSyncAt = Date()
        }
        let src = source(.full)
        let e = engine(src, RecordingUploader(), box)
        _ = try await e.run()
        XCTAssertNil(src.anchorsSeen.first ?? nil, "read from the beginning once")
        let seenBefore = src.anchorsSeen.count
        _ = try await e.run()
        XCTAssertEqual(src.anchorsSeen[seenBefore], Data("A1".utf8), "and only once")
    }

    func testOlderIOSNeverReadsAgain() async throws {
        let box = Outbox(root: root)
        try box.update { s in
            s.anchors[HealthTypes.workoutId] = Data("OLD".utf8)
            s.caughtUp.insert(HealthTypes.workoutId)
            s.recentDone.insert(HealthTypes.workoutId)
            s.lastSyncAt = Date()
        }
        let src = source(.notOffered)
        let up = RecordingUploader()
        _ = try await engine(src, up, box).run()
        XCTAssertEqual(src.anchorsSeen.first, Data("OLD".utf8))
        for u in up.uploaded { XCTAssertTrue(u.header["sharedFrom"] is NSNull) }
    }

    func testWhenTheHistoryCountsAsWidened() {
        let d = limitDate
        XCTAssertFalse(SyncEngine.historyWidened(checked: true, before: d, now: .full, hasHistory: false), "nothing read yet: nothing to read again")
        XCTAssertTrue(SyncEngine.historyWidened(checked: true, before: d, now: .full, hasHistory: true))
        XCTAssertTrue(SyncEngine.historyWidened(checked: false, before: nil, now: .full, hasHistory: true), "first answer on iOS 27")
        XCTAssertFalse(SyncEngine.historyWidened(checked: true, before: nil, now: .full, hasHistory: true))
        XCTAssertTrue(SyncEngine.historyWidened(checked: true, before: d, now: .limited(from: d.addingTimeInterval(-10 * 86_400)), hasHistory: true))
        XCTAssertFalse(SyncEngine.historyWidened(checked: true, before: d, now: .limited(from: d.addingTimeInterval(-60)), hasHistory: true), "rounding is not wider")
        XCTAssertFalse(SyncEngine.historyWidened(checked: true, before: d, now: .limited(from: d.addingTimeInterval(86_400)), hasHistory: true))
        XCTAssertFalse(SyncEngine.historyWidened(checked: true, before: nil, now: .limited(from: d), hasHistory: true))
        XCTAssertFalse(SyncEngine.historyWidened(checked: false, before: nil, now: .limited(from: d), hasHistory: true))
        XCTAssertFalse(SyncEngine.historyWidened(checked: false, before: nil, now: .notOffered, hasHistory: true))
        XCTAssertFalse(SyncEngine.historyWidened(checked: true, before: d, now: .unknown, hasHistory: true))
    }

    func testTheAnswerSurvivesARestart() throws {
        let box = Outbox(root: root)
        try box.update { $0.accessChecked = true; $0.accessFrom = limitDate }
        let again = Outbox(root: root)
        XCTAssertTrue(again.state.accessChecked)
        XCTAssertEqual(again.state.accessFrom, limitDate)
    }

    func testTheHomeDateIsShort() {
        let now = Date(timeIntervalSince1970: 1_781_000_000) // June 2026
        XCTAssertFalse(Copy.History.date(Date(timeIntervalSince1970: 1_780_000_000), now: now).contains("2026"))
        XCTAssertTrue(Copy.History.date(Date(timeIntervalSince1970: 1_750_000_000), now: now).contains("2025"))
    }
}
