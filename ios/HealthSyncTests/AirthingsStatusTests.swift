import XCTest
@testable import HealthSync

final class AirthingsStatusTests: XCTestCase {
    func testDecodesServerStatusWithAndWithoutAirthings() throws {
        let old = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0}"#
        XCTAssertNil(try JSONDecoder().decode(ServerStatus.self, from: Data(old.utf8)).airthings)

        let json = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0,"airthings":{"offered":true,"connected":true,"status":"reconnect","errorCode":"auth","lastSyncAt":1765000000000,"rooms":2,"days":120}}"#
        let at = try XCTUnwrap(try JSONDecoder().decode(ServerStatus.self, from: Data(json.utf8)).airthings)
        XCTAssertTrue(at.needsReconnect)
        XCTAssertEqual(at.rooms, 2)
        XCTAssertNotNil(at.lastSyncDate)
        XCTAssertFalse(FakeBackend.airthingsConnected.needsReconnect)
    }

    func testSummaryWords() {
        XCTAssertEqual(Copy.Airthings.summary(rooms: 1, days: 1), "1 room, 1 day")
        XCTAssertEqual(Copy.Airthings.summary(rooms: 3, days: 365), "3 rooms, 365 days")
    }

    func testFakeConnectsWithTheTestSecretOnlyAndDisconnects() async throws {
        let fake = FakeBackend()
        fake.airthings = .notConnected
        do {
            _ = try await fake.connectAirthings(clientId: "id-00000000", clientSecret: "wrong")
            XCTFail("a wrong secret must be refused")
        } catch {}
        let ok = try await fake.connectAirthings(clientId: "id-00000000", clientSecret: FakeBackend.airthingsTestSecret)
        XCTAssertTrue(ok.connected)
        try await fake.disconnectAirthings()
        let after = try await fake.status()
        XCTAssertEqual(after.airthings, .notConnected)
    }
}
