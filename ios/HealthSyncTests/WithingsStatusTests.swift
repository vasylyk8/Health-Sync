import XCTest
@testable import HealthSync

final class WithingsStatusTests: XCTestCase {
    func testDecodesServerStatusWithAndWithoutWithings() throws {
        let old = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0}"#
        XCTAssertNil(try JSONDecoder().decode(ServerStatus.self, from: Data(old.utf8)).withings)

        let json = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0,"withings":{"offered":true,"connected":true,"status":"reconnect","errorCode":"unauthorized","lastSyncAt":1765000000000,"workouts":14,"days":90}}"#
        let wt = try XCTUnwrap(try JSONDecoder().decode(ServerStatus.self, from: Data(json.utf8)).withings)
        XCTAssertTrue(wt.offered)
        XCTAssertTrue(wt.connected)
        XCTAssertTrue(wt.needsReconnect)
        XCTAssertEqual(wt.workouts, 14)
        XCTAssertEqual(wt.days, 90)
        XCTAssertNotNil(wt.lastSyncDate)
    }

    func testCopySummaryFormatting() {
        XCTAssertEqual(Copy.Withings.summary(days: 1, workouts: 0), "1 day")
        XCTAssertEqual(Copy.Withings.summary(days: 90, workouts: 0), "90 days")
        XCTAssertEqual(Copy.Withings.summary(days: 90, workouts: 1), "90 days, 1 workout")
        XCTAssertEqual(Copy.Withings.summary(days: 90, workouts: 14), "90 days, 14 workouts")
    }

    func testFakeBackendConnectAndDisconnect() async throws {
        let fake = FakeBackend()
        fake.withings = .notConnected
        let start = try await fake.startWithingsConnect()
        XCTAssertEqual(start.url.scheme, "krok-connect")
        let result = try await fake.withingsConnectResult(attempt: start.attempt)
        XCTAssertEqual(result.status, "ok")
        XCTAssertEqual(result.withings?.connected, true)
        XCTAssertEqual(result.withings?.days, 90)
        XCTAssertEqual(result.withings?.workouts, 14)
        try await fake.disconnectWithings()
        let after = try await fake.status()
        XCTAssertEqual(after.withings, .notConnected)
    }
}
