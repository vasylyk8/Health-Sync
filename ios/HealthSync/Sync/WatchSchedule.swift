import Foundation
import HealthKit
import WorkoutKit

/// Planned workouts to the Apple Watch (docs/integrations/plans/apple-watch-workouts.md).
///
/// The assistant asks KROK's server to put a planned workout on the Watch; the server builds the workout (every decision
/// about what fits is made there, where it is tested) and queues it. This picks the queue up, schedules each workout with
/// WorkoutKit (it then appears in the Watch's Workout app) or takes it off again, and reports back with fixed codes only.

/// One structured workout as the server sends it (firebase/functions/src/watch/map.ts, version 1).
struct WatchSpec: Decodable, Equatable, Sendable {
    struct Goal: Decodable, Equatable, Sendable {
        var type: String
        var seconds: Double?
        var meters: Double?
    }
    struct Alert: Decodable, Equatable, Sendable {
        /// heart_rate (bpm), speed (m/s), power (W) or cadence (per minute).
        var type: String
        var low: Double
        var high: Double
    }
    struct Step: Decodable, Equatable, Sendable {
        var purpose: String
        var goal: Goal
        var alert: Alert?
    }
    struct Single: Decodable, Equatable, Sendable {
        var goal: Goal
        var alert: Alert?
    }
    struct Block: Decodable, Equatable, Sendable {
        var iterations: Int
        var steps: [Step]
    }
    var version: Int
    var displayName: String
    var activity: String
    var location: String
    var date: String
    var hour: Int
    var minute: Int
    var warmup: Single?
    var blocks: [Block]
    var cooldown: Single?
}

/// What the server asks the phone to do with one item.
struct WatchQueueItem: Decodable, Equatable, Sendable {
    var id: String
    var action: String
    var uuid: String
    var hash: String
    var spec: WatchSpec?
}

struct WatchQueue: Decodable, Equatable, Sendable {
    var offered: Bool
    var items: [WatchQueueItem]
}

/// The phone's answer for one item: outcome "scheduled", "removed" or "failed" with one of the server's fixed codes.
struct WatchQueueResult: Equatable, Sendable {
    var id: String
    var hash: String
    var outcome: String
    var code: String?
}

/// Whether the Watch tools are on for this account and whether anything is waiting for the phone (older servers: nil).
struct WatchQueueStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var pending: Int
}

enum WatchWorkoutError: Error, Equatable {
    case invalid
    case unsupportedSport
}

enum WatchWorkoutBuilder {
    static func activity(_ name: String) -> HKWorkoutActivityType? {
        switch name {
        case "running": return .running
        case "cycling": return .cycling
        case "walking": return .walking
        case "hiking": return .hiking
        default: return nil
        }
    }

    static func goal(_ g: WatchSpec.Goal) throws -> WorkoutGoal {
        switch g.type {
        case "time":
            guard let s = g.seconds, s > 0 else { throw WatchWorkoutError.invalid }
            return .time(s, .seconds)
        case "distance":
            guard let m = g.meters, m > 0 else { throw WatchWorkoutError.invalid }
            return .distance(m, .meters)
        case "open":
            return .open
        default:
            throw WatchWorkoutError.invalid
        }
    }

    static func alert(_ a: WatchSpec.Alert?) throws -> (any WorkoutAlert)? {
        guard let a else { return nil }
        guard a.low > 0, a.high >= a.low else { throw WatchWorkoutError.invalid }
        switch a.type {
        case "heart_rate": return HeartRateRangeAlert.heartRate(a.low...a.high)
        case "speed": return SpeedRangeAlert.speed(a.low...a.high, unit: .metersPerSecond, metric: .current)
        case "power": return PowerRangeAlert.power(a.low...a.high, unit: .watts, metric: .current)
        case "cadence": return CadenceRangeAlert.cadence(a.low...a.high)
        default: throw WatchWorkoutError.invalid
        }
    }

    static func workout(_ spec: WatchSpec) throws -> CustomWorkout {
        guard spec.version == 1 else { throw WatchWorkoutError.invalid }
        guard let activity = activity(spec.activity) else { throw WatchWorkoutError.unsupportedSport }
        let location: HKWorkoutSessionLocationType = spec.location == "indoor" ? .indoor : .outdoor
        guard CustomWorkout.supportsActivity(activity) else { throw WatchWorkoutError.unsupportedSport }
        let warmup = try spec.warmup.map { WorkoutStep(goal: try goal($0.goal), alert: try alert($0.alert)) }
        let cooldown = try spec.cooldown.map { WorkoutStep(goal: try goal($0.goal), alert: try alert($0.alert)) }
        let blocks = try spec.blocks.map { b -> IntervalBlock in
            guard b.iterations >= 1 else { throw WatchWorkoutError.invalid }
            let steps = try b.steps.map { s -> IntervalStep in
                IntervalStep(s.purpose == "recovery" ? .recovery : .work, goal: try goal(s.goal), alert: try alert(s.alert))
            }
            return IntervalBlock(steps: steps, iterations: b.iterations)
        }
        return CustomWorkout(activity: activity, location: location, displayName: spec.displayName, warmup: warmup, blocks: blocks, cooldown: cooldown)
    }

    /// The plan's local day and time on the phone's calendar.
    static func when(_ spec: WatchSpec) throws -> DateComponents {
        let parts = spec.date.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, (0..<24).contains(spec.hour), (0..<60).contains(spec.minute) else { throw WatchWorkoutError.invalid }
        return DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: spec.hour, minute: spec.minute)
    }
}

/// Runs the queue: schedules, replaces and removes KROK's workouts on the Watch. Only the workouts this app scheduled are
/// visible to it (WorkoutKit keeps each app's own), so clearing past ones never touches another app's.
@MainActor
final class WatchScheduling {
    private let backend: Backend
    private var running = false

    init(backend: Backend) { self.backend = backend }

    /// `interactive`: KROK is on screen, so iOS may show the one-time "Allow KROK to schedule workouts" prompt.
    func run(interactive: Bool) async {
        guard !running else { return }
        running = true
        defer { running = false }
        guard let queue = try? await backend.watchQueue(timeZone: TimeZone.current.identifier), queue.offered, !queue.items.isEmpty else { return }
        var results: [WatchQueueResult] = []
        let ready = await prepare(interactive: interactive)
        for item in queue.items {
            if let code = ready {
                results.append(WatchQueueResult(id: item.id, hash: item.hash, outcome: "failed", code: code))
                continue
            }
            results.append(await apply(item))
        }
        try? await backend.reportWatchQueue(results)
    }

    /// nil when the Watch can be scheduled now, otherwise the code to report for every item.
    private func prepare(interactive: Bool) async -> String? {
        guard WorkoutScheduler.isSupported else { return "not_supported" }
        let scheduler = WorkoutScheduler.shared
        switch await scheduler.authorizationState {
        case .authorized: break
        case .denied, .restricted: return "permission_denied"
        default:
            guard interactive else { return "needs_permission" }
            let state = await scheduler.requestAuthorization()
            if state != .authorized { return state == .notDetermined ? "needs_permission" : "permission_denied" }
        }
        await clearPast()
        return nil
    }

    private func clearPast() async {
        let scheduler = WorkoutScheduler.shared
        let today = Calendar.current.startOfDay(for: Date())
        for s in await scheduler.scheduledWorkouts {
            if let d = Calendar.current.date(from: s.date), d < today { await scheduler.remove(s.plan, at: s.date) }
        }
    }

    private func apply(_ item: WatchQueueItem) async -> WatchQueueResult {
        let fail = { (code: String) in WatchQueueResult(id: item.id, hash: item.hash, outcome: "failed", code: code) }
        guard let uuid = UUID(uuidString: item.uuid) else { return fail("invalid") }
        let scheduler = WorkoutScheduler.shared
        // Same plan, same id: an earlier version on the Watch is replaced (or removed), never doubled.
        for s in await scheduler.scheduledWorkouts where s.plan.id == uuid { await scheduler.remove(s.plan, at: s.date) }
        if item.action == "remove" { return WatchQueueResult(id: item.id, hash: item.hash, outcome: "removed", code: nil) }
        guard let spec = item.spec else { return fail("invalid") }
        do {
            let workout = try WatchWorkoutBuilder.workout(spec)
            let when = try WatchWorkoutBuilder.when(spec)
            if let day = Calendar.current.date(from: DateComponents(year: when.year, month: when.month, day: when.day)),
               day < Calendar.current.startOfDay(for: Date()) { return fail("past") }
            if await scheduler.scheduledWorkouts.count >= WorkoutScheduler.maxAllowedScheduledWorkoutCount { return fail("watch_full") }
            await scheduler.schedule(WorkoutPlan(.custom(workout), id: uuid), at: when)
            return WatchQueueResult(id: item.id, hash: item.hash, outcome: "scheduled", code: nil)
        } catch WatchWorkoutError.unsupportedSport {
            return fail("unsupported_sport")
        } catch {
            return fail("invalid")
        }
    }
}
