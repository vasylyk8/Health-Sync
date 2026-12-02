import XCTest
@testable import HealthSync

final class ProductEventQueueTests: XCTestCase {
    private func event(_ name: String, at date: Date) -> ProductEventPayload {
        ProductEventPayload(id: UUID().uuidString.lowercased(), name: name, appVersion: "1.0", channel: "debug", createdAt: date)
    }

    func testKeepsEventsInOrderAndDropsRepeatedOpens() {
        let queue = ProductEventQueue(defaults: UserDefaults(suiteName: "peq-\(UUID().uuidString)")!)
        let now = Date()
        queue.append(event("app_opened", at: now))
        queue.append(event("app_opened", at: now))
        queue.append(event("sync_finished", at: now))
        XCTAssertEqual(queue.load().map(\.name), ["app_opened", "sync_finished"])
        queue.remove(id: queue.load()[0].id)
        XCTAssertEqual(queue.load().map(\.name), ["sync_finished"])
    }

    func testGivesUpOnOldOrRepeatedlyRefusedEventsAndReportsTheWait() {
        let defaults = UserDefaults(suiteName: "peq-\(UUID().uuidString)")!
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        var queue = ProductEventQueue(defaults: defaults)
        queue.now = { start }
        queue.append(event("health_connected", at: start))
        queue.append(event("sync_finished", at: start))
        queue.now = { start.addingTimeInterval(3_600) }
        XCTAssertEqual(queue.queuedMs(queue.load()[0]), 3_600_000)
        let first = queue.load()[0].id
        for _ in 0..<ProductEventQueue.maxAttempts { queue.noteFailedAttempt(id: first) }
        XCTAssertEqual(queue.load().map(\.name), ["sync_finished"])
        queue.now = { start.addingTimeInterval(ProductEventQueue.maxAge + 1) }
        XCTAssertTrue(queue.load().isEmpty)
    }
}
