import Foundation
import HealthKit

/// Try asking: the questions Home suggests (shared/try-asking.json; docs/integrations/plans/connections-hub.md).
/// A question shows only when this person's own data and connections can answer it; "right now" questions come first.
/// Everything here runs on the phone: nothing about the person is sent anywhere to pick a question.
struct TryAskingLibrary: Decodable, Equatable {
    struct Question: Decodable, Equatable {
        let id: String
        let text: String
        var needs: [String]?
        var needsAny: [String]?
    }

    struct RecentWorkout: Decodable, Equatable {
        let id, run, ride, swim, other, today, yesterday: String
    }

    struct Moments: Decodable, Equatable {
        let recentWorkoutHours: Double
        let raceSoonDays: Int
        /// Calendar weekdays (1 = Sunday) on which the plan-vs-actual question comes first.
        let planWeekdays: [Int]
        let recentWorkout: RecentWorkout
    }

    let moments: Moments
    let questions: [Question]

    /// The library bundled with the app. If it is ever missing, one question everyone can ask.
    static let bundled: TryAskingLibrary = {
        if let url = Bundle.main.url(forResource: "try-asking", withExtension: "json"),
           let data = try? Data(contentsOf: url), let lib = try? JSONDecoder().decode(TryAskingLibrary.self, from: data) {
            return lib
        }
        return fallback
    }()

    static let fallback = TryAskingLibrary(
        moments: Moments(recentWorkoutHours: 24, raceSoonDays: 56, planWeekdays: [1, 2],
                         recentWorkout: RecentWorkout(id: "recent_workout", run: "How did {day} run compare with my usual runs?",
                                                      ride: "How did {day} ride compare with my usual rides?", swim: "How did {day} swim compare with my usual swims?",
                                                      other: "How hard was {day} workout compared with my usual?", today: "today’s", yesterday: "yesterday’s")),
        questions: [Question(id: "activity_month", text: "How active was I this month compared with last month?")])
}

/// What the phone knows about the person, as the library's "needs" words.
struct TryAskingSignals: Equatable {
    enum Kind: String, Equatable { case run, ride, swim, other }
    struct LastWorkout: Equatable { var kind: Kind; var end: Date }

    /// Needs met: workouts, runs, rides, swims, gps, sleep, hrv, plan, race.
    var has: Set<String> = []
    var lastWorkout: LastWorkout?
    var raceDay: Date?

    static func kind(_ type: HKWorkoutActivityType) -> Kind {
        switch type {
        case .running: return .run
        case .cycling, .handCycling: return .ride
        case .swimming: return .swim
        default: return .other
        }
    }

    /// From the sync totals, the workout types of the last 90 days, the connections and the race goal.
    static func make(stats s: SyncStatsSnapshot, recentKinds: Set<Kind>, lastWorkout: LastWorkout?, plan: Bool, raceDay: Date?) -> TryAskingSignals {
        var has = Set<String>()
        if s.workouts > 0 || !recentKinds.isEmpty { has.insert("workouts") }
        if recentKinds.contains(.run) { has.insert("runs") }
        if recentKinds.contains(.ride) || s.cyclingMeters > 0 { has.insert("rides") }
        if recentKinds.contains(.swim) || s.swimMeters > 0 { has.insert("swims") }
        if s.gpsPoints > 0 { has.insert("gps") }
        if s.sleepMinutes > 0 { has.insert("sleep") }
        if s.hrvDays > 0 { has.insert("hrv") }
        if plan { has.insert("plan") }
        if raceDay != nil { has.insert("race") }
        return TryAskingSignals(has: has, lastWorkout: lastWorkout, raceDay: raceDay)
    }
}

struct AskQuestion: Equatable, Identifiable {
    let id: String
    let text: String
}

enum TryAsking {
    static let limit = 6

    /// The questions for Home, best first: a workout in the last day, a race coming up, a plan week that just ended, then
    /// the rest rotated by day so Home doesn't repeat. A question already copied ("right now" ones too) moves to the back. Never empty.
    static func pick(_ lib: TryAskingLibrary, signals: TryAskingSignals, copied: Set<String>, now: Date, calendar: Calendar = .current, limit: Int = TryAsking.limit) -> [AskQuestion] {
        let eligible = lib.questions.filter { q in
            Set(q.needs ?? []).isSubset(of: signals.has) && (q.needsAny.map { !Set($0).isDisjoint(with: signals.has) } ?? true)
        }
        let byId = Dictionary(eligible.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var first: [AskQuestion] = []

        let m = lib.moments
        if let w = signals.lastWorkout, w.end <= now.addingTimeInterval(60), now.timeIntervalSince(w.end) <= m.recentWorkoutHours * 3600 {
            let day = calendar.isDate(w.end, inSameDayAs: now) ? m.recentWorkout.today : m.recentWorkout.yesterday
            let template: String
            switch w.kind {
            case .run: template = m.recentWorkout.run
            case .ride: template = m.recentWorkout.ride
            case .swim: template = m.recentWorkout.swim
            case .other: template = m.recentWorkout.other
            }
            first.append(AskQuestion(id: m.recentWorkout.id, text: template.replacingOccurrences(of: "{day}", with: day)))
        }
        if let race = signals.raceDay, let q = byId["race_track"],
           let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: race)).day,
           (0...m.raceSoonDays).contains(days) {
            first.append(AskQuestion(id: q.id, text: q.text))
        }
        if m.planWeekdays.contains(calendar.component(.weekday, from: now)), let q = byId["plan_week"] {
            first.append(AskQuestion(id: q.id, text: q.text))
        }

        let firstIds = Set(first.map(\.id))
        var rest = eligible.filter { !firstIds.contains($0.id) }.map { AskQuestion(id: $0.id, text: $0.text) }
        if !rest.isEmpty {
            let day = calendar.ordinality(of: .day, in: .era, for: now) ?? 0
            let shift = day % rest.count
            rest = Array(rest[shift...] + rest[..<shift])
        }
        let all = first + rest
        let out = Array((all.filter { !copied.contains($0.id) } + all.filter { copied.contains($0.id) }).prefix(limit))
        return out.isEmpty ? TryAskingLibrary.fallback.questions.map { AskQuestion(id: $0.id, text: $0.text) } : out
    }

    /// The workout types of the last 90 days and the newest workout, read from Apple Health on the phone.
    static func readWorkouts(store: HKHealthStore, now: Date = Date()) async -> (kinds: Set<TryAskingSignals.Kind>, last: TryAskingSignals.LastWorkout?) {
        guard HKHealthStore.isHealthDataAvailable() else { return ([], nil) }
        let predicate = HKQuery.predicateForSamples(withStart: now.addingTimeInterval(-90 * 86_400), end: now.addingTimeInterval(60), options: [])
        let sort = NSSortDescriptor(key: HKSampleSortIdentifierEndDate, ascending: false)
        return await withCheckedContinuation { continuation in
            let query = HKSampleQuery(sampleType: HKObjectType.workoutType(), predicate: predicate, limit: 500, sortDescriptors: [sort]) { _, samples, _ in
                let workouts = (samples ?? []).compactMap { $0 as? HKWorkout }
                let kinds = Set(workouts.map { TryAskingSignals.kind($0.workoutActivityType) })
                let last = workouts.first.map { TryAskingSignals.LastWorkout(kind: TryAskingSignals.kind($0.workoutActivityType), end: $0.endDate) }
                continuation.resume(returning: (kinds, last))
            }
            store.execute(query)
        }
    }
}
