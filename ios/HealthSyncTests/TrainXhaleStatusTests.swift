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

    func testDecodesDisconnectedAndConnectedWithRecentDeliveries() throws {
        let disconnectedJson = """
        {
          "offered": false,
          "connected": false,
          "status": null,
          "errorCode": null,
          "connectedAt": null,
          "connVersion": 0,
          "send": { "mode": "all", "types": [] },
          "recent": [],
          "recentDays": 365,
          "recentMax": 200
        }
        """
        let disconnected = try JSONDecoder().decode(TrainXhaleStatus.self, from: Data(disconnectedJson.utf8))
        XCTAssertFalse(disconnected.offered)
        XCTAssertFalse(disconnected.connected)
        XCTAssertEqual(disconnected.connVersion, 0)
        XCTAssertTrue(disconnected.recent.isEmpty)

        let recentJson = """
        {
          "offered": true,
          "connected": true,
          "status": "ok",
          "errorCode": null,
          "connectedAt": 1765000000000,
          "connVersion": 1,
          "send": { "mode": "all", "types": [] },
          "recent": [
            { "workoutId": "W-1", "state": "processed", "reason": null, "updatedAt": 1765000100000 }
          ],
          "recentDays": 365,
          "recentMax": 200
        }
        """
        let withRecent = try JSONDecoder().decode(TrainXhaleStatus.self, from: Data(recentJson.utf8))
        XCTAssertEqual(withRecent.recent.count, 1)
        XCTAssertEqual(withRecent.recent.first?.workoutId, "W-1")
        XCTAssertEqual(withRecent.recent.first?.state, "processed")
        XCTAssertEqual(withRecent.recent.first?.updatedAt, 1_765_000_100_000)
    }

    func testNeedsReconnectWhenServerMarksReconnect() {
        let s = TrainXhaleStatus(offered: true, connected: true, status: "reconnect", errorCode: "forbidden",
                                 connectedAt: 1_765_000_000_000, connVersion: 1, send: .defaults, recent: [],
                                 recentDays: 365, recentMax: 200)
        XCTAssertTrue(s.needsReconnect)
        XCTAssertFalse(TrainXhaleStatus.notConnected.needsReconnect)
    }
}
