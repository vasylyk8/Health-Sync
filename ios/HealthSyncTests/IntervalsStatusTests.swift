import XCTest
@testable import HealthSync

final class IntervalsStatusTests: XCTestCase {
    func testDecodesStatusWithAndWithoutIntervals() throws {
        let old = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0}"#
        XCTAssertNil(try JSONDecoder().decode(ServerStatus.self, from: Data(old.utf8)).intervals)

        // What getStatus sends (firebase/functions/src/intervals/connect.ts `intervalsStatus`).
        let json = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0,"intervals":{"offered":true,"connected":true,"status":"reconnect","errorCode":"unauthorized","lastSyncAt":1765000000000,"planned":8}}"#
        let icu = try XCTUnwrap(try JSONDecoder().decode(ServerStatus.self, from: Data(json.utf8)).intervals)
        XCTAssertTrue(icu.needsReconnect)
        XCTAssertEqual(icu.planned, 8)
        XCTAssertNotNil(icu.lastSyncDate)

        let notConnected = #"{"offered":true,"connected":false,"status":null,"errorCode":null,"lastSyncAt":null,"planned":0}"#
        let nc = try JSONDecoder().decode(IntervalsStatus.self, from: Data(notConnected.utf8))
        XCTAssertEqual(nc, .notConnected)
        XCTAssertFalse(nc.needsReconnect)
    }

    func testConnectMessages() {
        XCTAssertNil(Copy.Intervals.connectMessage("ok"))
        XCTAssertNil(Copy.Intervals.connectMessage("cancelled"))
        XCTAssertNotNil(Copy.Intervals.connectMessage("denied"))
        XCTAssertNotNil(Copy.Intervals.connectMessage("expired"))
        XCTAssertNotNil(Copy.Intervals.connectMessage("something new"))
    }

    @MainActor
    func testFakeConnectThenDisconnect() async throws {
        let fake = FakeBackend()
        fake.intervals = .notConnected
        let start = try await fake.startIntervalsConnect()
        XCTAssertEqual(start.url.scheme, AppModel.intervalsScheme)
        let result = try await fake.intervalsConnectResult(attempt: start.attempt)
        XCTAssertEqual(result.status, "ok")
        XCTAssertEqual(result.intervals?.connected, true)
        try await fake.disconnectIntervals()
        let after = try await fake.status()
        XCTAssertEqual(after.intervals, .notConnected)
    }
}
