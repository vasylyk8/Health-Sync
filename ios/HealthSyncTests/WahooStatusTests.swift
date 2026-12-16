import XCTest
@testable import HealthSync

final class WahooStatusTests: XCTestCase {
    func testDecodesServerStatusWithWahoo() throws {
        let json = """
        {
          "offered": true,
          "connected": true,
          "status": "ok",
          "errorCode": null,
          "lastSyncAt": 1765800000000,
          "workouts": 42,
          "days": 1
        }
        """.data(using: .utf8)!
        let decoded = try JSONDecoder().decode(WahooStatus.self, from: json)
        XCTAssertTrue(decoded.offered)
        XCTAssertTrue(decoded.connected)
        XCTAssertEqual(decoded.status, "ok")
        XCTAssertEqual(decoded.workouts, 42)
        XCTAssertEqual(decoded.days, 1)
        XCTAssertFalse(decoded.needsReconnect)
        XCTAssertNotNil(decoded.lastSyncDate)
    }

    func testNeedsReconnectOnlyWhenConnectedAndReconnect() {
        let r = WahooStatus(offered: true, connected: true, status: "reconnect", errorCode: "auth", lastSyncAt: nil, workouts: 0, days: 0)
        XCTAssertTrue(r.needsReconnect)
        XCTAssertFalse(WahooStatus.notConnected.needsReconnect)
    }

    func testSummaryFormatting() {
        XCTAssertEqual(Copy.Wahoo.summary(workouts: 1, days: 0), "1 workout")
        XCTAssertEqual(Copy.Wahoo.summary(workouts: 12, days: 1), "12 workouts, power zones")
        XCTAssertNil(Copy.Wahoo.connectMessage("ok"))
        XCTAssertNil(Copy.Wahoo.connectMessage("cancelled"))
        XCTAssertNotNil(Copy.Wahoo.connectMessage("denied"))
    }
}
