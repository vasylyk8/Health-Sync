import XCTest
@testable import HealthSync

final class LyftaStatusTests: XCTestCase {
    func testDecodeStatusAndNeedsReconnect() throws {
        let json = """
        {"offered":true,"connected":true,"status":"needs_reconnect","errorCode":"auth","lastSyncAt":1755709500000,"workouts":14}
        """.data(using: .utf8)!
        let decoded = try JSONDecoder().decode(LyftaStatus.self, from: json)
        XCTAssertTrue(decoded.offered)
        XCTAssertTrue(decoded.connected)
        XCTAssertTrue(decoded.needsReconnect)
        XCTAssertEqual(decoded.workouts, 14)
        XCTAssertNotNil(decoded.lastSyncDate)
    }

    func testConnectionStateFromSnapshot() {
        let lyfta = ServiceCatalog.service("lyfta")!
        let off = ServiceSnapshot(offered: false, connected: false, status: nil, needsReconnect: false)
        XCTAssertEqual(ServiceCatalog.state(of: lyfta, snapshot: off, requested: false), .notYet)

        let ready = ServiceSnapshot(offered: true, connected: false, status: nil, needsReconnect: false)
        XCTAssertEqual(ServiceCatalog.state(of: lyfta, snapshot: ready, requested: false), .notConnected)

        let on = ServiceSnapshot(offered: true, connected: true, status: "ok", needsReconnect: false)
        XCTAssertEqual(ServiceCatalog.state(of: lyfta, snapshot: on, requested: false), .connected)

        let reconnect = ServiceSnapshot(offered: true, connected: true, status: "needs_reconnect", needsReconnect: true)
        XCTAssertEqual(ServiceCatalog.state(of: lyfta, snapshot: reconnect, requested: false), .needsYou(Copy.Connections.signInAgain))
    }

    func testConnectMessages() {
        XCTAssertNil(Copy.Lyfta.connectMessage("ok"))
        XCTAssertNil(Copy.Lyfta.connectMessage("cancelled"))
        XCTAssertNotNil(Copy.Lyfta.connectMessage("denied"))
        XCTAssertNotNil(Copy.Lyfta.connectMessage("expired"))
        XCTAssertNotNil(Copy.Lyfta.connectMessage("error"))
    }
}
