import XCTest
@testable import HealthSync

final class SuuntoStatusTests: XCTestCase {
    func testDecodesServerStatusWithSuunto() throws {
        let json = """
        {
          "offered": true,
          "connected": true,
          "status": "ok",
          "errorCode": null,
          "lastSyncAt": 1765800000000,
          "workouts": 19,
          "days": 30
        }
        """.data(using: .utf8)!
        let decoded = try JSONDecoder().decode(SuuntoStatus.self, from: json)
        XCTAssertTrue(decoded.offered)
        XCTAssertTrue(decoded.connected)
        XCTAssertEqual(decoded.status, "ok")
        XCTAssertEqual(decoded.workouts, 19)
        XCTAssertEqual(decoded.days, 30)
        XCTAssertFalse(decoded.needsReconnect)
        XCTAssertNotNil(decoded.lastSyncDate)
    }

    func testNeedsReconnectOnlyWhenConnectedAndReconnect() {
        let r = SuuntoStatus(offered: true, connected: true, status: "reconnect", errorCode: "auth", lastSyncAt: nil, workouts: 0, days: 0)
        XCTAssertTrue(r.needsReconnect)
        XCTAssertFalse(SuuntoStatus.notConnected.needsReconnect)
    }

    func testSummaryFormattingAndConnectMessages() {
        XCTAssertEqual(Copy.Suunto.summary(workouts: 1, days: 0), "1 workout")
        XCTAssertEqual(Copy.Suunto.summary(workouts: 12, days: 1), "12 workouts, 1 day")
        XCTAssertEqual(Copy.Suunto.summary(workouts: 12, days: 30), "12 workouts, 30 days")
        XCTAssertNil(Copy.Suunto.connectMessage("ok"))
        XCTAssertNil(Copy.Suunto.connectMessage("cancelled"))
        XCTAssertNotNil(Copy.Suunto.connectMessage("denied"))
        XCTAssertNotNil(Copy.Suunto.connectMessage("expired"))
    }
}
