import XCTest
@testable import HealthSync

final class IntervalsWellnessTests: XCTestCase {
    func testDecodesIntervalsStatusWithWellnessFields() throws {
        let json = """
        {
          "offered": true,
          "connected": true,
          "status": "ok",
          "errorCode": null,
          "lastSyncAt": 1765800000000,
          "planned": 8,
          "canReadPlan": true,
          "canSend": true,
          "wellnessOffered": true,
          "canSendWellness": true,
          "wellness": { "restingHr": false, "hrv": true, "spo2": false },
          "lastWellnessSyncAt": 1765800000000
        }
        """.data(using: .utf8)!
        let decoded = try JSONDecoder().decode(IntervalsStatus.self, from: json)
        XCTAssertTrue(decoded.offersWellness)
        XCTAssertTrue(decoded.sendsWellness)
        XCTAssertEqual(decoded.wellness, IntervalsStatus.WellnessSettings(restingHr: false, hrv: true, spo2: false))
    }

    func testWellnessDefaultsAllOff() {
        let d = IntervalsStatus.WellnessSettings.defaults
        XCTAssertFalse(d.restingHr)
        XCTAssertFalse(d.hrv)
        XCTAssertFalse(d.spo2)
        XCTAssertFalse(IntervalsStatus.notConnected.offersWellness)
        XCTAssertFalse(IntervalsStatus.notConnected.sendsWellness)
    }
}
