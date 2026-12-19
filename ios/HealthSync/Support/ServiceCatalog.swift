import Foundation

/// Every service on the Connections screen (docs/integrations/connections-hub.md). A later integration changes its entry's
/// `sheet` from nil to its own sheet and adds that sheet; nothing else. The ids must match the server's SERVICES list
/// (firebase/functions/src/analytics/contract.ts), which a server test checks.
struct Service: Identifiable, Equatable, Sendable {
    enum Section: Equatable, Sendable { case dataIn, dataOut }
    /// The sheet a built service opens. nil: not in KROK yet (the row offers "Request").
    enum Sheet: Equatable, Sendable { case appleWatch, strava, garmin, finalSurge, intervals, polar, suunto, concept2, lyfta, withings, googleHealth, airthings, wahoo, xert, rideWithGPS, nolio, trainXhale, mapMyTracks, mapMyFitness }

    let id: String
    let name: String
    let section: Section
    var sheet: Sheet? = nil
    /// What it does for the person, under its name once connected. Only built services have one.
    var role: String? = nil
    /// A one-line limitation under its name before connecting, true for KROK. Written when the service is built, never before.
    var limitation: String? = nil

    /// Analytics: tapping a built service's row, or "Request" on one that isn't in KROK yet (names on the server's list).
    var openAction: String { "connection_\(id)" }
    var requestAction: String { "request_\(id)" }
}

/// What one service's row shows, worked out from what the server last said about it.
enum ConnectionState: Equatable, Sendable {
    case connected
    /// Connected and busy: importing a plan (Final Surge, Intervals.icu), importing workouts (Concept2) or sending workouts (Strava).
    case syncing
    /// Connected but the person has to do something: sign in again, or answer Strava's question.
    case needsYou(String)
    case notConnected
    /// Not in KROK yet (or switched off for this account): "Request".
    case notYet
    /// "Request" was tapped on this phone.
    case requested
    /// Reserved for a service KROK has decided not to offer; the reason goes under its name. No service uses it today.
    case notAvailable(String)

    var isOn: Bool {
        switch self {
        case .connected, .syncing, .needsYou: return true
        default: return false
        }
    }

    var needsYou: Bool { if case .needsYou = self { return true } else { return false } }
}

/// The server's view of one built service, in the shape every service shares.
struct ServiceSnapshot: Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var needsReconnect: Bool
    /// Strava only: a "Send <type> workouts to Strava?" question is waiting.
    var waiting = false
    /// Strava only: workouts on their way (waiting for a route, a retry or Strava's processing, or a Sync tap in flight).
    var sending = false
}

enum ServiceCatalog {
    static let all: [Service] = [
        // Data in
        Service(id: "apple_watch", name: "Apple Watch", section: .dataOut, sheet: .appleWatch, role: Copy.Connections.watchRole, limitation: Copy.Connections.watchRole),
        Service(id: "garmin", name: "Garmin Connect", section: .dataIn, sheet: .garmin, role: Copy.Connections.bringsGarmin, limitation: Copy.Connections.garminLimitation),
        Service(id: "oura", name: "Oura", section: .dataIn),
        Service(id: "whoop", name: "WHOOP", section: .dataIn),
        Service(id: "polar", name: "Polar", section: .dataIn, sheet: .polar, role: Copy.Connections.bringsPolar, limitation: Copy.Connections.polarLimitation),
        Service(id: "suunto", name: "Suunto", section: .dataIn, sheet: .suunto, role: Copy.Connections.bringsSuunto, limitation: Copy.Connections.suuntoLimit),
        Service(id: "hevy", name: "Hevy", section: .dataIn),
        Service(id: "ultrahuman", name: "Ultrahuman", section: .dataIn),
        Service(id: "concept2", name: "Concept2", section: .dataIn, sheet: .concept2, role: Copy.Connections.bringsErgs, limitation: Copy.Connections.concept2Limit),
        Service(id: "final_surge", name: "Final Surge", section: .dataIn, sheet: .finalSurge, role: Copy.Connections.bringsPlan, limitation: Copy.Connections.bringsPlan),
        Service(id: "intervals", name: "Intervals.icu", section: .dataIn, sheet: .intervals, role: Copy.Connections.bothWays, limitation: Copy.Connections.bothWays),
        Service(id: "trainingpeaks", name: "TrainingPeaks", section: .dataIn),
        Service(id: "wahoo", name: "Wahoo", section: .dataIn, sheet: .wahoo, role: Copy.Connections.bringsWahoo, limitation: Copy.Connections.wahooLimit),
        Service(id: "amazfit", name: "Amazfit", section: .dataIn),
        Service(id: "runalyze", name: "Runalyze", section: .dataIn),
        Service(id: "rouvy", name: "ROUVY", section: .dataIn),
        Service(id: "lyfta", name: "Lyfta", section: .dataIn, sheet: .lyfta, role: Copy.Connections.bringsStrengthSets, limitation: Copy.Connections.lyftaLimit),
        Service(id: "withings", name: "Withings", section: .dataIn, sheet: .withings, role: Copy.Connections.bringsWithings, limitation: Copy.Connections.withingsLimit),
        Service(id: "google_health", name: "Google Health", section: .dataIn, sheet: .googleHealth, role: Copy.Connections.bringsGoogleHealth, limitation: Copy.Connections.googleHealthLimit),
        Service(id: "airthings", name: "Airthings", section: .dataIn, sheet: .airthings, role: Copy.Connections.bringsAirthings, limitation: Copy.Connections.airthingsLimit),
        // Data out
        Service(id: "strava", name: "Strava", section: .dataOut, sheet: .strava, role: Copy.Connections.sendsWorkouts, limitation: Copy.Connections.sendsWorkouts),
        Service(id: "final_surge_out", name: "Final Surge", section: .dataOut),
        Service(id: "trainingpeaks_out", name: "TrainingPeaks", section: .dataOut),
        Service(id: "intervals_out", name: "Intervals.icu", section: .dataOut, sheet: .intervals, role: Copy.Connections.sendsWorkouts, limitation: Copy.Connections.noStrengthSets),
        Service(id: "suunto_out", name: "Suunto", section: .dataOut),
        Service(id: "coros", name: "COROS", section: .dataOut),
        Service(id: "runalyze_out", name: "Runalyze", section: .dataOut),
        Service(id: "smashrun", name: "Smashrun", section: .dataOut),
        Service(id: "trainasone", name: "TrainAsONE", section: .dataOut),
        Service(id: "ai_endurance", name: "AI Endurance", section: .dataOut),
        Service(id: "xert", name: "Xert", section: .dataOut, sheet: .xert, role: Copy.Connections.sendsWorkouts, limitation: Copy.Connections.sendsWorkouts),
        Service(id: "ride_with_gps", name: "Ride with GPS", section: .dataOut, sheet: .rideWithGPS, role: Copy.Connections.sendsWorkouts, limitation: Copy.Connections.sendsWorkouts),
        Service(id: "cycling_analytics", name: "Cycling Analytics", section: .dataOut),
        Service(id: "selfloops", name: "Selfloops", section: .dataOut),
        Service(id: "two_peak", name: "2PEAK", section: .dataOut),
        Service(id: "nolio", name: "Nolio", section: .dataOut, sheet: .nolio, role: Copy.Connections.sendsWorkouts, limitation: Copy.Connections.sendsWorkouts),
        Service(id: "tredict", name: "Tredict", section: .dataOut),
        Service(id: "map_my_tracks", name: "Map My Tracks", section: .dataOut, sheet: .mapMyTracks, role: Copy.Connections.sendsWorkouts, limitation: Copy.Connections.sendsWorkouts),
        Service(id: "mapmyfitness", name: "MapMyFitness", section: .dataOut, sheet: .mapMyFitness, role: Copy.Connections.sendsWorkouts, limitation: Copy.Connections.sendsWorkouts),
        Service(id: "sporttracks", name: "SportTracks", section: .dataOut),
        Service(id: "dcr_analyzer", name: "DC Rainmaker Analyzer", section: .dataOut),
        Service(id: "train_xhale", name: "Train xHale", section: .dataOut, sheet: .trainXhale, role: Copy.Connections.sendsWorkouts, limitation: Copy.Connections.sendsWorkouts),
    ]

    static func service(_ id: String) -> Service? { all.first { $0.id == id } }

    /// An app that goes both ways has two catalog entries (the server counts each way); the screen shows one row.
    /// The "_out" entry is that app's other way.
    static func twin(of service: Service) -> Service? {
        service.id.hasSuffix("_out") ? self.service(String(service.id.dropLast(4))) : self.service("\(service.id)_out")
    }

    /// The "_out" half of a two-way app: not a row of its own.
    static func isFolded(_ service: Service) -> Bool { service.id.hasSuffix("_out") && twin(of: service) != nil }

    /// A Connections group's order (owner, 14 Dec 2026): on first (green dot), then connectable now, then not in KROK yet;
    /// catalog order within each.
    static func ordered(_ services: [Service], state: (Service) -> ConnectionState) -> [Service] {
        func rank(_ s: ConnectionState) -> Int {
            if s.isOn { return 0 }
            if s == .notConnected { return 1 }
            return 2
        }
        return services.enumerated().sorted { a, b in
            let ra = rank(state(a.element)), rb = rank(state(b.element))
            return ra != rb ? ra < rb : a.offset < b.offset
        }.map(\.element)
    }

    /// One row's state. A built service the server doesn't offer to this account (its switch is off) and hasn't connected
    /// shows as not yet, never as connectable (scope: "a service with a feature flag off isn't shown as connectable").
    static func state(of service: Service, snapshot: ServiceSnapshot?, requested: Bool) -> ConnectionState {
        guard service.sheet != nil, let s = snapshot, s.offered || s.connected else { return requested ? .requested : .notYet }
        guard s.connected else { return .notConnected }
        if s.needsReconnect { return .needsYou(Copy.Connections.signInAgain) }
        if s.waiting { return .needsYou(Copy.Connections.questionWaiting) }
        if s.status == "syncing" || s.sending { return .syncing }
        return .connected
    }

    /// The Connections button on Home: "1 needs you" when anything does, otherwise how many are on (Apple Health counts as one).
    /// Home's Connections button: "N on" counts Apple Health, the AIs set up and the services on; a problem comes first.
    static func summary(_ states: [ConnectionState], assistants: Int = 0) -> String {
        let needs = states.filter(\.needsYou).count
        if needs > 0 { return Copy.Connections.needYou(needs) }
        return Copy.Connections.onCount(1 + assistants + states.filter(\.isOn).count)
    }
}
