import WorkoutKit
import XCTest
@testable import HealthSync

/// The server builds each Watch workout (firebase/functions/src/watch/map.ts); the phone only turns it into WorkoutKit
/// types. shared/watch-spec-fixtures.json is written and checked by the server tests, so both sides read the same shapes.
final class WatchScheduleTests: XCTestCase {
    private func fixtures() throws -> [WatchSpec] {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "watch-spec-fixtures", withExtension: "json"))
        return try JSONDecoder().decode([WatchSpec].self, from: Data(contentsOf: url))
    }

    func testBuildsEveryServerFixture() throws {
        let specs = try fixtures()
        XCTAssertEqual(specs.count, 4)
        for spec in specs {
            let workout = try WatchWorkoutBuilder.workout(spec)
            XCTAssertEqual(workout.displayName, spec.displayName)
            XCTAssertEqual(workout.blocks.count, spec.blocks.count)
            for (block, expected) in zip(workout.blocks, spec.blocks) {
                XCTAssertEqual(block.iterations, expected.iterations)
                XCTAssertEqual(block.steps.count, expected.steps.count)
            }
            XCTAssertEqual(workout.warmup != nil, spec.warmup != nil)
            XCTAssertEqual(workout.cooldown != nil, spec.cooldown != nil)
        }
    }

    func testIntervalsKeepPurposeGoalAndRange() throws {
        let track = try WatchWorkoutBuilder.workout(try fixtures()[0])
        XCTAssertEqual(track.activity, .running)
        XCTAssertEqual(track.location, .outdoor)
        let work = try XCTUnwrap(track.blocks.first?.steps.first)
        XCTAssertEqual(work.purpose, .work)
        XCTAssertTrue(work.step.alert is HeartRateRangeAlert)
        XCTAssertEqual(track.blocks.first?.steps.last?.purpose, .recovery)
        XCTAssertNil(track.blocks.first?.steps.last?.step.alert)

        let ride = try WatchWorkoutBuilder.workout(try fixtures()[1])
        XCTAssertEqual(ride.activity, .cycling)
        XCTAssertEqual(ride.location, .indoor)
        XCTAssertNotNil(ride.warmup?.alert as? PowerRangeAlert)
        let before = try XCTUnwrap(Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 16, hour: 12)))
        XCTAssertEqual(try WatchWorkoutBuilder.when(try fixtures()[1], now: before), DateComponents(year: 2026, month: 12, day: 17, hour: 7, minute: 30))
        // Sent at 09:00 on its own day for 07:30: scheduled a few minutes from now instead of in the past.
        let sameDay = try XCTUnwrap(Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 17, hour: 9)))
        XCTAssertEqual(try WatchWorkoutBuilder.when(try fixtures()[1], now: sameDay), DateComponents(year: 2026, month: 12, day: 17, hour: 9, minute: 5))
    }

    func testRefusesWhatTheWatchCannotHold() throws {
        var spec = try fixtures()[0]
        spec.activity = "swimming"
        XCTAssertThrowsError(try WatchWorkoutBuilder.workout(spec)) { XCTAssertEqual($0 as? WatchWorkoutError, .unsupportedSport) }
        spec = try fixtures()[0]
        spec.version = 2
        XCTAssertThrowsError(try WatchWorkoutBuilder.workout(spec)) { XCTAssertEqual($0 as? WatchWorkoutError, .invalid) }
        spec = try fixtures()[0]
        spec.blocks[0].steps[0].alert = WatchSpec.Alert(type: "heart_rate", low: 175, high: 165)
        XCTAssertThrowsError(try WatchWorkoutBuilder.workout(spec)) { XCTAssertEqual($0 as? WatchWorkoutError, .invalid) }
        spec = try fixtures()[0]
        spec.blocks[0].steps[0].goal = WatchSpec.Goal(type: "calories", seconds: nil, meters: nil)
        XCTAssertThrowsError(try WatchWorkoutBuilder.workout(spec)) { XCTAssertEqual($0 as? WatchWorkoutError, .invalid) }
    }

    func testDecodesStatusWithAndWithoutTheWatchQueue() throws {
        let old = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0}"#
        XCTAssertNil(try JSONDecoder().decode(ServerStatus.self, from: Data(old.utf8)).watch)
        let json = #"{"registered":true,"deleting":false,"setUp":{},"typesWithData":0,"watch":{"offered":true,"pending":2}}"#
        XCTAssertEqual(try JSONDecoder().decode(ServerStatus.self, from: Data(json.utf8)).watch, WatchQueueStatus(offered: true, pending: 2))
    }

    func testFakeBackendHasNothingQueued() async throws {
        let queue = try await FakeBackend().watchQueue(timeZone: "UTC")
        XCTAssertFalse(queue.offered)
        XCTAssertTrue(queue.items.isEmpty)
    }
}
