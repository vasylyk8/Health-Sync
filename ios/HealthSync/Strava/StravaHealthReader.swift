import CoreLocation
import Foundation
import HealthKit

/// One Apple Health workout as the Strava push sees it (no measurements).
struct StravaWorkout: Equatable, Sendable {
    /// HealthKit's UUID, upper case (as the server stores it).
    var id: String
    /// Unix milliseconds, rounded like the synced copy (`Date.msValue`).
    var startMs: Int64
    var endMs: Int64
    /// `WorkoutNames` name, e.g. "Running" (the server's actName).
    var actName: String
    var source: StravaSourceClass
    var indoor: Bool
    /// For the "Recent workouts" line only: Apple's duration (without pauses), total distance, and the recording app's
    /// name when it is not Apple's (e.g. "Hevy"). Never sent anywhere.
    var durationS: Double? = nil
    var distanceM: Double? = nil
    var appName: String? = nil
}

/// What the push reads from Apple Health. A protocol so the pipeline can be tested without HealthKit.
protocol StravaHealth: Sendable {
    /// Workouts that ended at or after `endedAfter`.
    func workouts(endedAfter: Date) async throws -> [StravaWorkout]
    /// Whether the workout has a GPS route yet; nil when the workout no longer exists.
    func hasRoute(_ workoutId: String) async throws -> Bool?
    /// Everything the FIT file needs; nil when the workout no longer exists.
    func fitInput(_ workout: StravaWorkout, sport: (sport: Int, subSport: Int)) async throws -> FITInput?
    /// Wakes the app when Apple Health saves a GPS route (often a little after the workout itself).
    func observeRoutes(onChange: @escaping @Sendable (@escaping @Sendable () -> Void) -> Void)
    /// The workout types this person has in Apple Health, most frequent first (the "Choose workout types" list).
    func workoutTypes() async throws -> [String]
}

extension StravaHealth {
    func observeRoutes(onChange: @escaping @Sendable (@escaping @Sendable () -> Void) -> Void) {}
    func workoutTypes() async throws -> [String] { [] }
}

enum StravaTypes {
    /// Most frequent first; ties alphabetical.
    static func rank(_ names: [String]) -> [String] {
        var counts: [String: Int] = [:]
        for n in names { counts[n, default: 0] += 1 }
        return counts.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }.map(\.key)
    }
}

/// No Apple Health (UI tests, previews, App Review mode): no workouts.
struct NoStravaHealth: StravaHealth {
    func workouts(endedAfter: Date) async throws -> [StravaWorkout] { [] }
    func hasRoute(_ workoutId: String) async throws -> Bool? { nil }
    func fitInput(_ workout: StravaWorkout, sport: (sport: Int, subSport: Int)) async throws -> FITInput? { nil }
}

/// Reads from HealthKit. Totals are derived exactly like the synced workout summary (`HealthKitSource.workout`), so the
/// server's check of the file against its own copy agrees.
final class HealthKitStravaHealth: StravaHealth, @unchecked Sendable {
    private let store: HKHealthStore
    private let rules: StravaRules

    init(store: HKHealthStore = HKHealthStore(), rules: StravaRules = .bundled) {
        self.store = store
        self.rules = rules
    }

    func observeRoutes(onChange: @escaping @Sendable (@escaping @Sendable () -> Void) -> Void) {
        let type = HKSeriesType.workoutRoute()
        let q = HKObserverQuery(sampleType: type, predicate: nil) { _, completion, error in
            if error != nil {
                completion()
                return
            }
            onChange { completion() }
        }
        store.execute(q)
        store.enableBackgroundDelivery(for: type, frequency: .immediate) { _, _ in }
    }

    /// The distance types in the order the synced summary picks its total from.
    static let distanceIds = ["DistanceWalkingRunning", "DistanceCycling", "DistanceSwimming", "DistanceWheelchair", "DistanceDownhillSnowSports",
                              "DistanceCrossCountrySkiing", "DistancePaddleSports", "DistanceRowing", "DistanceSkatingSports"]

    private static func quantityType(_ name: String) -> HKQuantityType? {
        HKObjectType.quantityType(forIdentifier: HKQuantityTypeIdentifier(rawValue: "HKQuantityTypeIdentifier" + name))
    }

    private func samples(_ type: HKSampleType, _ predicate: NSPredicate?, limit: Int = HKObjectQueryNoLimit) async throws -> [HKSample] {
        try await withCheckedThrowingContinuation { cont in
            let sort = NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: true)
            store.execute(HKSampleQuery(sampleType: type, predicate: predicate, limit: limit, sortDescriptors: [sort]) { _, found, error in
                if let error { cont.resume(throwing: error) } else { cont.resume(returning: found ?? []) }
            })
        }
    }

    private func workout(_ id: String) async throws -> HKWorkout? {
        guard let uuid = UUID(uuidString: id) else { return nil }
        return try await samples(HKObjectType.workoutType(), HKQuery.predicateForObject(with: uuid), limit: 1).first as? HKWorkout
    }

    func workouts(endedAfter: Date) async throws -> [StravaWorkout] {
        let predicate = HKQuery.predicateForSamples(withStart: endedAfter.addingTimeInterval(-2 * 86_400), end: nil, options: [])
        return try await samples(HKObjectType.workoutType(), predicate).compactMap { $0 as? HKWorkout }.filter { $0.endDate >= endedAfter }.map { w in
            StravaWorkout(id: w.uuid.uuidString.uppercased(), startMs: w.startDate.msValue, endMs: w.endDate.msValue,
                          actName: WorkoutNames.name(w.workoutActivityType),
                          source: rules.classify(bundleId: w.sourceRevision.source.bundleIdentifier, metadata: w.metadata),
                          indoor: StravaRules.truthy(w.metadata?[HKMetadataKeyIndoorWorkout]),
                          durationS: w.duration > 0 ? w.duration : nil, distanceM: Self.totalDistance(w),
                          appName: Self.appName(w.sourceRevision.source))
        }
    }

    /// Apple's total distance in metres (the same statistic the synced copy uses), nil when the workout has none.
    private static func totalDistance(_ w: HKWorkout) -> Double? {
        for name in distanceIds {
            if let type = quantityType(name), let sum = w.allStatistics[type]?.sumQuantity() { return sum.doubleValue(for: .meter()) }
        }
        let d = w.totalDistance?.doubleValue(for: .meter())
        return (d ?? 0) > 0 ? d : nil
    }

    /// The recording app's name, only when it is not Apple's own (Workout app, Fitness, Health).
    private static func appName(_ source: HKSource) -> String? {
        if source.bundleIdentifier.hasPrefix("com.apple.") { return nil }
        let name = source.name.trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty ? nil : name
    }

    func workoutTypes() async throws -> [String] {
        let all = try await samples(HKObjectType.workoutType(), nil).compactMap { $0 as? HKWorkout }
        return StravaTypes.rank(all.map { WorkoutNames.name($0.workoutActivityType) })
    }

    func hasRoute(_ workoutId: String) async throws -> Bool? {
        guard let w = try await workout(workoutId) else { return nil }
        let routes = try await samples(HKSeriesType.workoutRoute(), HKQuery.predicateForObjects(from: w), limit: 1)
        return !routes.isEmpty
    }

    func fitInput(_ info: StravaWorkout, sport: (sport: Int, subSport: Int)) async throws -> FITInput? {
        guard let w = try await workout(info.id) else { return nil }
        let own = HKQuery.predicateForObjects(from: w)
        let window = HKQuery.predicateForSamples(withStart: w.startDate, end: w.endDate, options: [])
        let bpm = HKUnit.count().unitDivided(by: .minute())

        // Heart rate: the workout's own readings; workouts saved by other apps often have none attached, so then any
        // reading during the workout (as the sync does).
        var hr: [FITInput.Reading] = []
        if let type = Self.quantityType("HeartRate") {
            hr = try await readings(type, own, unit: bpm)
            if hr.isEmpty { hr = try await readings(type, window, unit: bpm) }
        }
        var power: [FITInput.Reading] = []
        for name in ["RunningPower", "CyclingPower"] where power.isEmpty {
            if let type = Self.quantityType(name) { power = try await readings(type, own, unit: .watt()) }
        }
        var cadence: [FITInput.Reading] = []
        if let type = Self.quantityType("CyclingCadence") { cadence = try await readings(type, own, unit: bpm) }

        // Distance: the same type the synced total comes from, as intervals.
        let stats = w.allStatistics
        var distanceTotal: Double?
        var distance: [FITInput.Distance] = []
        for name in Self.distanceIds {
            guard let type = Self.quantityType(name), let sum = stats[type]?.sumQuantity() else { continue }
            distanceTotal = sum.doubleValue(for: .meter())
            distance = try await intervals(type, own, unit: .meter())
            break
        }
        if distanceTotal == nil, let d = w.totalDistance { distanceTotal = d.doubleValue(for: .meter()) }

        var kcal: Double?
        if let type = Self.quantityType("ActiveEnergyBurned"), let sum = stats[type]?.sumQuantity() { kcal = sum.doubleValue(for: .kilocalorie()) }
        if kcal == nil, let e = w.totalEnergyBurned { kcal = e.doubleValue(for: .kilocalorie()) }
        var avgHr: Double?, maxHr: Double?
        if let type = Self.quantityType("HeartRate"), let s = stats[type] {
            avgHr = s.averageQuantity()?.doubleValue(for: bpm)
            maxHr = s.maximumQuantity()?.doubleValue(for: bpm)
        }
        let ascent = (w.metadata?[HKMetadataKeyElevationAscended] as? HKQuantity).map { $0.doubleValue(for: .meter()) }

        var route: [FITInput.Point] = []
        for case let r as HKWorkoutRoute in try await samples(HKSeriesType.workoutRoute(), own) {
            for loc in try await locations(r) {
                route.append(FITInput.Point(t: loc.timestamp.msValue, lat: loc.coordinate.latitude, lon: loc.coordinate.longitude,
                                            alt: loc.verticalAccuracy >= 0 ? loc.altitude : nil))
            }
        }

        let zone = (w.metadata?[HKMetadataKeyTimeZone] as? String).flatMap(TimeZone.init(identifier:)) ?? .current
        return FITInput(sport: sport.sport, subSport: sport.subSport, startMs: w.startDate.msValue, endMs: w.endDate.msValue,
                        tzOffsetS: Int64(zone.secondsFromGMT(for: w.endDate)), pauses: Self.pauses(w), route: route, hr: hr, power: power,
                        cadence: cadence, distance: distance,
                        totals: FITInput.Totals(distanceM: distanceTotal, kcal: kcal, ascentM: ascent, avgHr: avgHr, maxHr: maxHr))
    }

    /// Paused intervals from Apple's pause/resume events (manual and automatic); a pause still open at the end lasts to the end.
    static func pauses(_ w: HKWorkout) -> [FITInput.Pause] {
        var out: [FITInput.Pause] = []
        var pausedAt: Date?
        for e in (w.workoutEvents ?? []).sorted(by: { $0.dateInterval.start < $1.dateInterval.start }) {
            switch e.type {
            case .pause, .motionPaused:
                if pausedAt == nil { pausedAt = e.dateInterval.start }
            case .resume, .motionResumed:
                if let p = pausedAt { out.append(FITInput.Pause(startMs: p.msValue, endMs: e.dateInterval.start.msValue)); pausedAt = nil }
            default:
                break
            }
        }
        if let p = pausedAt { out.append(FITInput.Pause(startMs: p.msValue, endMs: w.endDate.msValue)) }
        return out
    }

    /// Instant readings (series samples expanded to each reading).
    private func readings(_ type: HKQuantityType, _ predicate: NSPredicate, unit: HKUnit) async throws -> [FITInput.Reading] {
        var out: [FITInput.Reading] = []
        for case let s as HKQuantitySample in try await samples(type, predicate) {
            if s.count > 1 {
                for (q, interval) in try await series(s) { out.append(FITInput.Reading(t: interval.start.msValue, v: q.doubleValue(for: unit))) }
            } else {
                out.append(FITInput.Reading(t: s.startDate.msValue, v: s.quantity.doubleValue(for: unit)))
            }
        }
        return out
    }

    /// Amounts over intervals (distance), series samples expanded.
    private func intervals(_ type: HKQuantityType, _ predicate: NSPredicate, unit: HKUnit) async throws -> [FITInput.Distance] {
        var out: [FITInput.Distance] = []
        for case let s as HKQuantitySample in try await samples(type, predicate) {
            if s.count > 1 {
                for (q, interval) in try await series(s) {
                    out.append(FITInput.Distance(s: interval.start.msValue, e: interval.end.msValue, m: q.doubleValue(for: unit)))
                }
            } else {
                out.append(FITInput.Distance(s: s.startDate.msValue, e: s.endDate.msValue, m: s.quantity.doubleValue(for: unit)))
            }
        }
        return out
    }

    private func series(_ sample: HKQuantitySample) async throws -> [(HKQuantity, DateInterval)] {
        try await withCheckedThrowingContinuation { cont in
            var acc: [(HKQuantity, DateInterval)] = []
            let query = HKQuantitySeriesSampleQuery(quantityType: sample.quantityType, predicate: HKQuery.predicateForObject(with: sample.uuid)) { _, quantity, interval, _, done, error in
                if let error { cont.resume(throwing: error); return }
                if let quantity, let interval { acc.append((quantity, interval)) }
                if done { cont.resume(returning: acc) }
            }
            store.execute(query)
        }
    }

    private func locations(_ route: HKWorkoutRoute) async throws -> [CLLocation] {
        try await withCheckedThrowingContinuation { cont in
            var acc: [CLLocation] = []
            store.execute(HKWorkoutRouteQuery(route: route) { _, batch, done, error in
                if let error { cont.resume(throwing: error); return }
                acc.append(contentsOf: batch ?? [])
                if done { cont.resume(returning: acc) }
            })
        }
    }
}
