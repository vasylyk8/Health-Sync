import XCTest
@testable import HealthSync

final class GoogleHealthStatusTests: XCTestCase {
    func testDecodesServerStatusWithAndWithoutGoogleHealth() throws {
        let old = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0}"#
        XCTAssertNil(try JSONDecoder().decode(ServerStatus.self, from: Data(old.utf8)).googleHealth)

        let json = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0,"googleHealth":{"offered":true,"connected":true,"status":"needs_reconnect","errorCode":"auth","lastSyncAt":1765000000000,"workouts":21,"days":120,"granted":["activity","sleep"]}}"#
        let gh = try XCTUnwrap(try JSONDecoder().decode(ServerStatus.self, from: Data(json.utf8)).googleHealth)
        XCTAssertTrue(gh.connected)
        XCTAssertTrue(gh.needsReconnect)
        XCTAssertTrue(gh.partial)
        XCTAssertEqual(gh.workouts, 21)
        XCTAssertEqual(gh.days, 120)
        XCTAssertNotNil(gh.lastSyncDate)
        XCTAssertFalse(FakeBackend.googleHealthConnected.partial)
    }

    func testConnectMessages() {
        XCTAssertNil(Copy.GoogleHealth.connectMessage("ok", reason: nil))
        XCTAssertNil(Copy.GoogleHealth.connectMessage("cancelled", reason: nil))
        XCTAssertTrue(Copy.GoogleHealth.connectMessage("error", reason: "not_linked")!.contains("Google Health or Fitbit app"))
        XCTAssertTrue(Copy.GoogleHealth.connectMessage("error", reason: "no_scope")!.contains("didn’t allow"))
        XCTAssertEqual(Copy.GoogleHealth.summary(days: 120, workouts: 1), "120 days, 1 workout")
    }

    func testFakeBackendConnectAndDisconnect() async throws {
        let fake = FakeBackend()
        fake.googleHealth = .notConnected
        let start = try await fake.startGoogleHealthConnect()
        XCTAssertEqual(start.url.scheme, "krok-connect")
        let result = try await fake.googleHealthConnectResult(attempt: start.attempt)
        XCTAssertEqual(result.status, "ok")
        XCTAssertEqual(result.googleHealth?.connected, true)
        try await fake.disconnectGoogleHealth()
        let after = try await fake.status()
        XCTAssertEqual(after.googleHealth, .notConnected)
    }
}
