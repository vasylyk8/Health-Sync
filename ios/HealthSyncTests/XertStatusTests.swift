import XCTest
@testable import HealthSync

final class XertStatusTests: XCTestCase {
    func testDecodesConnectedXertStatus() throws {
        let json = """
        {
          "offered": true,
          "connected": true,
          "status": "ok",
          "errorCode": null,
          "connectedAt": 1765800000000,
          "connVersion": 2,
          "send": { "mode": "types", "types": ["Cycling"] },
          "recent": [{ "workoutId": "W1", "state": "processed", "reason": null, "updatedAt": 1765800500000 }],
          "recentDays": 365,
          "recentMax": 200
        }
        """
        let status = try JSONDecoder().decode(XertStatus.self, from: Data(json.utf8))
        XCTAssertTrue(status.offered)
        XCTAssertTrue(status.connected)
        XCTAssertFalse(status.needsReconnect)
        XCTAssertEqual(status.connVersion, 2)
        XCTAssertEqual(status.send.mode, "types")
        XCTAssertEqual(status.send.types, ["Cycling"])
        XCTAssertEqual(status.recent.first?.state, "processed")
    }

    func testNeedsReconnectWhenStatusIsReconnect() {
        let s = XertStatus(offered: true, connected: true, status: "reconnect", errorCode: "forbidden",
                           connectedAt: 1_765_800_000_000, connVersion: 1, send: .defaults, recent: [],
                           recentDays: 365, recentMax: 200)
        XCTAssertTrue(s.needsReconnect)
        XCTAssertFalse(XertStatus.notConnected.needsReconnect)
    }
}
