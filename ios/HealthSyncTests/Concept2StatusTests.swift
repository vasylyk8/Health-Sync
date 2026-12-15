import XCTest
@testable import HealthSync

final class Concept2StatusTests: XCTestCase {
    func testDecodesStatusWithAndWithoutConcept2() throws {
        let old = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0}"#
        XCTAssertNil(try JSONDecoder().decode(ServerStatus.self, from: Data(old.utf8)).concept2)

        let json = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0,"concept2":{"offered":true,"connected":true,"status":"reconnect","errorCode":"unauthorized","lastSyncAt":1765000000000,"workouts":42}}"#
        let c2 = try XCTUnwrap(try JSONDecoder().decode(ServerStatus.self, from: Data(json.utf8)).concept2)
        XCTAssertTrue(c2.needsReconnect)
        XCTAssertEqual(c2.workouts, 42)
        XCTAssertNotNil(c2.lastSyncDate)

        let notConnected = #"{"offered":true,"connected":false,"status":null,"errorCode":null,"lastSyncAt":null,"workouts":0}"#
        let nc = try JSONDecoder().decode(Concept2Status.self, from: Data(notConnected.utf8))
        XCTAssertEqual(nc, .notConnected)
        XCTAssertFalse(nc.needsReconnect)
    }

    func testConnectMessages() {
        XCTAssertNil(Copy.Concept2.connectMessage("ok"))
        XCTAssertNil(Copy.Concept2.connectMessage("cancelled"))
        XCTAssertNotNil(Copy.Concept2.connectMessage("denied"))
        XCTAssertNotNil(Copy.Concept2.connectMessage("expired"))
        XCTAssertNotNil(Copy.Concept2.connectMessage("something new"))
    }

    @MainActor
    func testFakeConnectThenDisconnect() async throws {
        let fake = FakeBackend()
        fake.concept2 = .notConnected
        let start = try await fake.startConcept2Connect()
        XCTAssertEqual(start.url.scheme, AppModel.intervalsScheme)
        let result = try await fake.concept2ConnectResult(attempt: start.attempt)
        XCTAssertEqual(result.status, "ok")
        XCTAssertEqual(result.concept2?.connected, true)
        XCTAssertEqual(result.concept2?.workouts, 42)
        try await fake.disconnectConcept2()
        let after = try await fake.status()
        XCTAssertEqual(after.concept2, .notConnected)
    }
}
