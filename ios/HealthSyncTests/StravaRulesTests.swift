import XCTest
@testable import HealthSync

/// The phone applies the same Strava rules as the server: the shared cases in shared/strava-sources.json, and the sport map.
final class StravaRulesTests: XCTestCase {
    private func sharedCases() throws -> [[String: Any]] {
        let url = try XCTUnwrap(Bundle(for: AppModel.self).url(forResource: "strava-sources", withExtension: "json"))
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        return try XCTUnwrap(root["cases"] as? [[String: Any]])
    }

    func testSharedSourceCases() throws {
        let rules = StravaRules.bundled
        let cases = try sharedCases()
        XCTAssertGreaterThan(cases.count, 5)
        for c in cases {
            let name = c["name"] as? String ?? "?"
            let bid = c["bid"] as? String
            let got = rules.classify(bundleId: bid, metadata: c["metadata"] as? [String: Any])
            XCTAssertEqual(got.rawValue, c["expect"] as? String, name)
        }
    }

    func testSportMap() {
        let rules = StravaRules.bundled
        XCTAssertEqual(rules.fitSport(actName: "Running", indoor: false)?.sport, 1)
        XCTAssertEqual(rules.fitSport(actName: "Running", indoor: true)?.subSport, 1)
        XCTAssertNil(rules.fitSport(actName: "Swim Bike Run", indoor: false))
        XCTAssertNil(rules.fitSport(actName: "Swimming", indoor: true))
        XCTAssertNotNil(rules.fitSport(actName: "Swimming", indoor: false))
        // A name the map does not list goes as a generic workout.
        XCTAssertEqual(rules.fitSport(actName: "Something New", indoor: false)?.sport, 0)
    }

    func testTruthyMatchesTheServer() {
        XCTAssertTrue(StravaRules.truthy(true))
        XCTAssertTrue(StravaRules.truthy(NSNumber(value: 1)))
        XCTAssertTrue(StravaRules.truthy("true"))
        XCTAssertFalse(StravaRules.truthy(false))
        XCTAssertFalse(StravaRules.truthy("yes"))
        XCTAssertFalse(StravaRules.truthy(nil))
    }

    func testTypeRankingMostFrequentFirst() {
        XCTAssertEqual(StravaTypes.rank(["Cycling", "Running", "Running", "Yoga", "Cycling", "Running"]), ["Running", "Cycling", "Yoga"])
        XCTAssertEqual(StravaTypes.rank(["B", "A"]), ["A", "B"])
    }

    func testConnectResultParsing() {
        XCTAssertEqual(AppModel.stravaConnectResult(URL(string: "krok-strava://done?status=ok")!), "ok")
        XCTAssertEqual(AppModel.stravaConnectResult(URL(string: "krok-strava://done?status=missing_write_scope")!), "missing_write_scope")
        XCTAssertEqual(AppModel.stravaConnectResult(URL(string: "krok-strava://done?status=weird")!), "error")
        XCTAssertEqual(AppModel.stravaConnectResult(URL(string: "krok-strava://done")!), "error")
    }

    func testTypesBucket() {
        XCTAssertEqual([0, 1, 2, 3, 4, 40].map(AppModel.stravaTypesBucket), ["0", "1", "2-3", "2-3", "4+", "4+"])
    }

    /// An unexpected Strava part in the status never stops the rest of the status from loading.
    func testStatusDecodingIsLenient() throws {
        let json = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":1,"strava":{"offered":"yes","connected":true,"recent":"x"}}"#
        let s = try JSONDecoder().decode(ServerStatus.self, from: Data(json.utf8))
        XCTAssertEqual(s.strava?.connected, true)
        XCTAssertEqual(s.strava?.offered, false)
        XCTAssertEqual(s.strava?.recent, [])
    }
}
