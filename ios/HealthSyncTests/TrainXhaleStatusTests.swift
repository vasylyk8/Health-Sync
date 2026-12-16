import XCTest
@testable import HealthSync

final class TrainXhaleStatusTests: XCTestCase {
    func testDecodesConnectedTrainXhaleStatus() throws {
        let json = """
        {
          "offered": true,
          "connected": true,
          "status": "ok",
          "errorCode": null,
          "connectedAt": 1765000000000,
          "connVersion": 2,
          "send": { "mode": "types", "types": ["Running", "Cycling"] },
          "recent": [],
          "recentDays": 365,
          "recentMax": 200
        }
        """
        let status = try JSONDecoder().decode(TrainXhaleStatus.self, from: Data(json.utf8))
        XCTAssertTrue(status.offered)
        XCTAssertTrue(status.connected)
        XCTAssertFalse(status.needsReconnect)
        XCTAssertEqual(status.connVersion, 2)
        XCTAssertEqual(status.send.mode, "types")
        XCTAssertEqual(status.send.types, ["Running", "Cycling"])
    }

    func testNeedsReconnectWhenServerMarksReconnect() {
        let s = TrainXhaleStatus(offered: true, connected: true, status: "reconnect", errorCode: "forbidden",
                                 connectedAt: 1_765_000_000_000, connVersion: 1, send: .defaults, recent: [],
                                 recentDays: 365, recentMax: 200)
        XCTAssertTrue(s.needsReconnect)
        XCTAssertFalse(TrainXhaleStatus.notConnected.needsReconnect)
    }
}
