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
        XCTAssertEqual(ServiceCatalog.state(of: garmin, snapshot: snap(connected: true), requested: false), .notYet)
        XCTAssertEqual(ServiceCatalog.state(of: garmin, snapshot: nil, requested: true), .requested)
    }

    func testSummaryCountsAppleHealthAndPutsProblemsFirst() {
        XCTAssertEqual(ServiceCatalog.summary([.notYet, .notConnected]), "1 on")
        XCTAssertEqual(ServiceCatalog.summary([.connected, .syncing, .notYet]), "3 on")
        XCTAssertEqual(ServiceCatalog.summary([.connected, .needsYou("x")]), "1 needs you")
    }

    func testCatalog() {
        let ids = ServiceCatalog.all.map(\.id)
        XCTAssertEqual(Set(ids).count, ids.count, "ids are unique")
        XCTAssertTrue(ids.allSatisfy { $0.range(of: "^[a-z0-9_]+$", options: .regularExpression) != nil })
        XCTAssertEqual(Set(ServiceCatalog.all.filter { $0.sheet != nil }.map(\.id)), ["strava", "final_surge", "intervals"])
        // Only built services carry a line under their name (it must be true for KROK).
        XCTAssertTrue(ServiceCatalog.all.filter { $0.sheet == nil }.allSatisfy { $0.role == nil && $0.limitation == nil })
        XCTAssertEqual(garmin.requestAction, "request_garmin")
        XCTAssertEqual(strava.openAction, "connection_strava")
    }

    func testTryAskingOnlyOffersAnswerableQuestions() {
        let base = Copy.TryAsking.groups(hasPlan: false, hasRaceGoal: false).map(\.title)
        XCTAssertFalse(base.contains(Copy.TryAsking.plan.title))
        XCTAssertFalse(base.contains(Copy.TryAsking.race.title))
        let all = Copy.TryAsking.groups(hasPlan: true, hasRaceGoal: true).map(\.title)
        XCTAssertEqual(all.prefix(2), [Copy.TryAsking.plan.title, Copy.TryAsking.race.title])
        XCTAssertFalse(Copy.TryAsking.groups(hasPlan: true, hasRaceGoal: true).flatMap(\.questions).contains { $0.contains("Apple Watch") })
    }

    func testSyncBadgeFollowsStatusLines() {
        let now = Date()
        let fresh = SyncStatus.lines(lastChecked: now.addingTimeInterval(-60), checking: false, failed: false, now: now)
        XCTAssertEqual(SyncStateBadge.badge(fresh, issue: false).tone, .ok)
        XCTAssertEqual(SyncStateBadge.badge(fresh, issue: true).tone, .problem, "a sync issue is never shown as up to date")
        let failed = SyncStatus.lines(lastChecked: now.addingTimeInterval(-600), checking: false, failed: true, now: now)
        XCTAssertEqual(SyncStateBadge.badge(failed, issue: false).tone, .problem)
        let checking = SyncStatus.lines(lastChecked: now.addingTimeInterval(-3600), checking: true, failed: false, now: now)
        XCTAssertEqual(SyncStateBadge.badge(checking, issue: false).tone, .checking)
        let never = SyncStatus.lines(lastChecked: nil, checking: false, failed: false, now: now)
        XCTAssertEqual(SyncStateBadge.badge(never, issue: false).tone, .checking)
    }

    func testDecodesConnectionsSwitch() throws {
        let old = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0}"#
        XCTAssertNil(try JSONDecoder().decode(ServerStatus.self, from: Data(old.utf8)).connections)
        let json = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0,"connections":{"offered":true}}"#
        XCTAssertEqual(try JSONDecoder().decode(ServerStatus.self, from: Data(json.utf8)).connections?.offered, true)
    }
}
