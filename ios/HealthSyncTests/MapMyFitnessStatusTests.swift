import XCTest
@testable import HealthSync

final class MapMyFitnessStatusTests: XCTestCase {
    func testDecodesMapMyFitnessStatusAndReconnectState() throws {
        let json = """
        {
          "registered": true,
          "deleting": false,
          "setUp": {},
          "typesWithData": 0,
          "mmf": {
            "offered": true,
            "connected": true,
            "status": "reconnect",
            "errorCode": "forbidden",
            "connectedAt": 1765800000000,
            "connVersion": 2,
            "send": { "mode": "types", "types": ["Running", "Cycling"] },
            "recent": [
              { "workoutId": "W-1", "state": "processed", "reason": null, "updatedAt": 1765800050000 }
            ],
            "recentDays": 365,
            "recentMax": 200
          }
        }
        """
        let status = try JSONDecoder().decode(ServerStatus.self, from: Data(json.utf8))
        let mmf = try XCTUnwrap(status.mmf)
        XCTAssertTrue(mmf.offered)
        XCTAssertTrue(mmf.connected)
        XCTAssertTrue(mmf.needsReconnect)
        XCTAssertEqual(mmf.connVersion, 2)
        XCTAssertEqual(mmf.send, IntervalsStatus.SendSettings(mode: "types", types: ["Running", "Cycling"]))
        XCTAssertEqual(mmf.recent.count, 1)
        XCTAssertEqual(mmf.recent.first?.workoutId, "W-1")
        XCTAssertEqual(mmf.recent.first?.state, "processed")
    }

    func testDecodesNotConnectedMapMyFitnessStatus() throws {
        let json = """
        {
          "registered": true,
          "deleting": false,
          "setUp": {},
          "typesWithData": 0,
          "mmf": {
            "offered": true,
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
        }
        """
        let status = try JSONDecoder().decode(ServerStatus.self, from: Data(json.utf8))
        let mmf = try XCTUnwrap(status.mmf)
        XCTAssertTrue(mmf.offered)
        XCTAssertFalse(mmf.connected)
        XCTAssertFalse(mmf.needsReconnect)
        XCTAssertEqual(mmf.connVersion, 0)
        XCTAssertEqual(mmf.send, .defaults)
    }
}
