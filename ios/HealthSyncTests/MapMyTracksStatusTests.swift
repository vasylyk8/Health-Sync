import XCTest
@testable import HealthSync

final class MapMyTracksStatusTests: XCTestCase {
    func testDecodesConnectedAndRecent() throws {
        let json = """
        {
          "offered": true,
          "connected": true,
          "status": "ok",
          "errorCode": null,
          "connectedAt": 1734000000000,
          "connVersion": 2,
          "send": {"mode": "types", "types": ["Running", "Cycling"]},
          "recent": [{"workoutId": "W1", "state": "processed", "reason": null, "updatedAt": 1734000500000}],
          "recentDays": 365,
          "recentMax": 200
        }
        """
        let status = try JSONDecoder().decode(MapMyTracksStatus.self, from: Data(json.utf8))
        XCTAssertTrue(status.offered)
        XCTAssertTrue(status.connected)
        XCTAssertFalse(status.needsReconnect)
        XCTAssertEqual(status.connVersion, 2)
        XCTAssertEqual(status.send.mode, "types")
        XCTAssertEqual(status.send.types, ["Running", "Cycling"])
        XCTAssertEqual(status.recent.count, 1)
        XCTAssertEqual(status.recent.first?.workoutId, "W1")
        XCTAssertEqual(status.recent.first?.updatedAt, 1734000500000)
    }

    func testDecodesDisconnectedWithZeroConnVersion() throws {
        let json = """
        {
          "offered": true,
          "connected": false,
          "status": null,
          "errorCode": null,
          "connectedAt": null,
          "connVersion": 0,
          "send": {"mode": "all", "types": []},
          "recent": [],
          "recentDays": 365,
          "recentMax": 200
        }
        """
        let status = try JSONDecoder().decode(MapMyTracksStatus.self, from: Data(json.utf8))
        XCTAssertTrue(status.offered)
        XCTAssertFalse(status.connected)
        XCTAssertEqual(status.connVersion, 0)
        XCTAssertTrue(status.recent.isEmpty)
        XCTAssertFalse(status.needsReconnect)
    }

    func testDecodesNeedsReconnect() throws {
        let json = """
        {
          "offered": true,
          "connected": true,
          "status": "reconnect",
          "errorCode": "forbidden",
          "connectedAt": 1734000000000,
          "connVersion": 1,
          "send": {"mode": "all", "types": []},
          "recent": [],
          "recentDays": 365,
          "recentMax": 200
        }
        """
        let status = try JSONDecoder().decode(MapMyTracksStatus.self, from: Data(json.utf8))
        XCTAssertTrue(status.connected)
        XCTAssertTrue(status.needsReconnect)
        XCTAssertEqual(status.errorCode, "forbidden")
    }
}
