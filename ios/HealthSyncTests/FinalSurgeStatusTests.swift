import XCTest
@testable import HealthSync

final class FinalSurgeStatusTests: XCTestCase {
    func testDecodesStatusWithAndWithoutFinalSurge() throws {
        let old = #"{"registered":true,"deleting":false,"setUp":{},"lastVisibleAt":null,"historySyncedBackTo":null,"typesWithData":0}"#
        XCTAssertNil(try JSONDecoder().decode(ServerStatus.self, from: Data(old.utf8)).finalSurge)

        let json = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0,"finalSurge":{"offered":true,"connected":true,"status":"reconnect","errorCode":"bad_login","lastSyncAt":1765000000000,"planned":14,"shareWithAI":false}}"#
        let fs = try XCTUnwrap(try JSONDecoder().decode(ServerStatus.self, from: Data(json.utf8)).finalSurge)
        XCTAssertTrue(fs.needsReconnect)
        XCTAssertEqual(fs.planned, 14)
        XCTAssertNotNil(fs.lastSyncDate)

        let notConnected = #"{"offered":true,"connected":false,"status":null,"errorCode":null,"lastSyncAt":null,"planned":0,"shareWithAI":false}"#
        let nc = try JSONDecoder().decode(FinalSurgeStatus.self, from: Data(notConnected.utf8))
        XCTAssertEqual(nc, .notConnected)
        XCTAssertFalse(nc.needsReconnect)
    }
}
