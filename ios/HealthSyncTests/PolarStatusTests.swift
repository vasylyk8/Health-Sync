import XCTest
@testable import HealthSync

final class PolarStatusTests: XCTestCase {
    func testDecodesStatusWithAndWithoutPolar() throws {
        let old = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0}"#
        XCTAssertNil(try JSONDecoder().decode(ServerStatus.self, from: Data(old.utf8)).polar)

        let partialJson = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0,"polar":{"offered":true,"connected":true,"status":"ok","errorCode":null,"lastSyncAt":1765000000000,"workouts":42,"history":{"connected":true,"status":"ok"},"live":{"connected":false,"status":null}}}"#
        let partial = try XCTUnwrap(try JSONDecoder().decode(ServerStatus.self, from: Data(partialJson.utf8)).polar)
        XCTAssertTrue(partial.connected)
        XCTAssertTrue(partial.isPartial)
        XCTAssertFalse(partial.needsReconnect)
        XCTAssertEqual(partial.workouts, 42)
        XCTAssertNotNil(partial.lastSyncDate)

        let reconnectJson = #"{"offered":true,"connected":true,"status":"ok","errorCode":null,"lastSyncAt":1765000000000,"workouts":12,"history":{"connected":true,"status":"reconnect"},"live":{"connected":true,"status":"ok"}}"#
        let rec = try JSONDecoder().decode(PolarStatus.self, from: Data(reconnectJson.utf8))
        XCTAssertTrue(rec.needsReconnect)
        XCTAssertFalse(rec.isPartial)
    }

    func testServiceCatalogStateForPolar() throws {
        let polar = try XCTUnwrap(ServiceCatalog.service("polar"))
        XCTAssertEqual(polar.sheet, .polar)
        // Flag off -> shown as notYet ("Request"), never connectable.
        XCTAssertEqual(ServiceCatalog.state(of: polar, snapshot: ServiceSnapshot(offered: false, connected: false, status: nil, needsReconnect: false), requested: false), .notYet)
        // Flag on, not connected -> Connect.
        XCTAssertEqual(ServiceCatalog.state(of: polar, snapshot: ServiceSnapshot(offered: true, connected: false, status: nil, needsReconnect: false), requested: false), .notConnected)
        // Connected -> On.
        XCTAssertEqual(ServiceCatalog.state(of: polar, snapshot: ServiceSnapshot(offered: true, connected: true, status: "ok", needsReconnect: false), requested: false), .connected)
        // Needs reconnect -> Needs you.
        XCTAssertEqual(ServiceCatalog.state(of: polar, snapshot: ServiceSnapshot(offered: true, connected: true, status: "reconnect", needsReconnect: true), requested: false), .needsYou(Copy.Connections.signInAgain))
    }

    @MainActor
    func testFakeTwoStepConnectAndDisconnect() async throws {
        let fake = FakeBackend()
        fake.polar = .notConnected
        let s4 = try await fake.startPolarConnect(api: .v4)
        XCTAssertEqual(s4.api, .v4)
        let r4 = try await fake.polarConnectResult(attempt: s4.attempt)
        XCTAssertEqual(r4.polar?.history.connected, true)
        XCTAssertEqual(r4.polar?.live.connected, false)
        XCTAssertEqual(r4.polar?.isPartial, true)

        let s3 = try await fake.startPolarConnect(api: .v3)
        XCTAssertEqual(s3.api, .v3)
        let r3 = try await fake.polarConnectResult(attempt: s3.attempt)
        XCTAssertEqual(r3.polar?.history.connected, true)
        XCTAssertEqual(r3.polar?.live.connected, true)
        XCTAssertEqual(r3.polar?.isPartial, false)

        try await fake.disconnectPolar()
        let after = try await fake.status().polar
        XCTAssertEqual(after, .notConnected)
    }
}
