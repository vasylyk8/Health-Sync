import Foundation

/// Server-side status shown on the home screen. Everything comes from published (queryable)
/// state, so "synced" always means the AI can already see it.
struct ServerStatus: Decodable, Equatable, Sendable {
    var registered: Bool
    var deleting: Bool
    var setUp: [String: Bool]
    var lastVisibleAt: Double?
    var historySyncedBackTo: Double?
    var typesWithData: Int
    /// Data categories the server accepts (older servers do not report this).
    var categories: [String]? = nil
    /// "Help us build a better KROK" (older servers do not report this).
    var insights: InsightsStatus? = nil
    /// Final Surge training plan (older servers do not report this).
    var finalSurge: FinalSurgeStatus? = nil
    /// Strava push (older servers do not report this).
    var strava: StravaStatus? = nil
    /// Intervals.icu training plan (older servers do not report this).
    var intervals: IntervalsStatus? = nil
    /// Polar AccessLink workouts, sleep and recovery (older servers do not report this).
    var polar: PolarStatus? = nil
    /// Concept2 Logbook workouts (older servers do not report this).
    var concept2: Concept2Status? = nil
    /// Lyfta strength workouts and sets (older servers do not report this).
    var lyfta: LyftaStatus? = nil
    /// Withings body composition, sleep, activity and workouts (older servers do not report this).
    var withings: WithingsStatus? = nil
    /// Google Health (Fitbit, Pixel Watch) exercise, sleep and daily values (older servers do not report this).
    var googleHealth: GoogleHealthStatus? = nil
    /// Airthings indoor air readings (older servers do not report this).
    var airthings: AirthingsStatus? = nil
    var wahoo: WahooStatus? = nil
    var suunto: SuuntoStatus? = nil
    var garmin: GarminStatus? = nil
    var xert: XertStatus? = nil
    var rwgps: RideWithGPSStatus? = nil
    var nolio: NolioStatus? = nil
    var xhale: TrainXhaleStatus? = nil
    var mmt: MapMyTracksStatus? = nil
    var mmf: MapMyFitnessStatus? = nil
    /// Show the one-question card for top users (older servers do not report this).
    var topUserAsk: Bool? = nil
    /// The Connections screen and new home (older servers do not report this; then Home stays as before).
    var connections: ConnectionsStatus? = nil
    /// On-device workout file export and write-only iOS Calendar (older servers do not report this).
    var export: ExportStatus? = nil
    /// Planned workouts waiting to go on (or off) the Apple Watch (older servers do not report this).
    var watch: WatchQueueStatus? = nil

    static let empty = ServerStatus(registered: false, deleting: false, setUp: [:], lastVisibleAt: nil, historySyncedBackTo: nil, typesWithData: 0)

    var lastVisibleDate: Date? { lastVisibleAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var historyStart: Date? { historySyncedBackTo.map { Date(timeIntervalSince1970: $0 / 1000) } }
}

/// Whether the Connections screen and new home are switched on for this account (docs/integrations/connections-hub.md).
struct ConnectionsStatus: Decodable, Equatable, Sendable {
    var offered: Bool
}

/// Whether on-device workout export (FIT/GPX/CSV and write-only iOS Calendar) is switched on for this account.
struct ExportStatus: Decodable, Equatable, Sendable {
    var offered: Bool
}

/// Whether the insights screen is available (`offered`), already on, and whether the app should ask now.
struct InsightsStatus: Decodable, Equatable, Sendable {
    var on: Bool
    var offered: Bool
    var askAgain: Bool
}

/// The Final Surge connection as the server sees it. `status`: "syncing", "ok", "reconnect" or "error".
struct FinalSurgeStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var lastSyncAt: Double?
    var planned: Int
    var shareWithAI: Bool

    static let notConnected = FinalSurgeStatus(offered: true, connected: false, status: nil, errorCode: nil, lastSyncAt: nil, planned: 0, shareWithAI: false)
    var lastSyncDate: Date? { lastSyncAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var needsReconnect: Bool { connected && status == "reconnect" }
}

/// The Intervals.icu connection as the server sees it (docs/INTERVALS.md). `status`: "syncing", "ok", "reconnect" or "error".
struct IntervalsStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var lastSyncAt: Double?
    var planned: Int
    /// What the person allowed at sign-in (nil: an older server, which only read the plan).
    var canReadPlan: Bool? = nil
    var canSend: Bool? = nil
    var wellnessOffered: Bool? = nil
    var canSendWellness: Bool? = nil
    var wellness: WellnessSettings? = nil
    var lastWellnessSyncAt: Double? = nil
    var connectedAt: Double? = nil
    /// Sent with each workout, so one meant for an earlier connection is refused.
    var connVersion: Int? = nil
    /// Which new workouts are sent ("all" or "types"), as Strava's.
    var send: SendSettings? = nil
    /// KROK's own record of the latest workouts sent (state: claimed, processed, duplicate, already_there, failed, delivery_unknown).
    var recent: [StravaStatus.Delivery]? = nil
    var recentDays: Int? = nil
    var recentMax: Int? = nil

    struct SendSettings: Codable, Equatable, Sendable {
        var mode: String
        var types: [String]
        static let defaults = SendSettings(mode: "all", types: [])
    }

    struct WellnessSettings: Codable, Equatable, Sendable {
        var restingHr: Bool
        var hrv: Bool
        var spo2: Bool
        static let defaults = WellnessSettings(restingHr: false, hrv: false, spo2: false)
    }

    static let notConnected = IntervalsStatus(offered: true, connected: false, status: nil, errorCode: nil, lastSyncAt: nil, planned: 0)
    var lastSyncDate: Date? { lastSyncAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var needsReconnect: Bool { connected && status == "reconnect" }
    var readsPlan: Bool { canReadPlan ?? true }
    var sends: Bool { canSend ?? false }
    var offersWellness: Bool { wellnessOffered ?? false }
    var sendsWellness: Bool { canSendWellness ?? false }
}

/// What `startIntervalsConnect` answers: Intervals.icu's sign-in page and the id to ask about the result afterwards.
struct IntervalsConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
}

/// How a sign-in on Intervals.icu ended: `status` "ok", "denied", "error", "pending", "used" or "expired".
struct IntervalsConnectResult: Equatable, Sendable {
    var status: String
    var error: String?
    var intervals: IntervalsStatus?
}

/// Which of Polar's two OAuth connections is being started: `v4` (Full history) or `v3` (Live sync).
enum PolarAPI: String, Codable, Equatable, Sendable {
    case v4
    case v3
}

/// The Polar connection as the server sees it (docs/integrations/plans/polar.md).
struct PolarStatus: Decodable, Equatable, Sendable {
    struct Sub: Decodable, Equatable, Sendable {
        var connected: Bool
        var status: String?
        var needsReconnect: Bool { connected && status == "reconnect" }
    }
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var lastSyncAt: Double?
    var workouts: Int
    var history: Sub
    var live: Sub

    static let notConnected = PolarStatus(
        offered: true, connected: false, status: nil, errorCode: nil, lastSyncAt: nil, workouts: 0,
        history: Sub(connected: false, status: nil), live: Sub(connected: false, status: nil)
    )
    var lastSyncDate: Date? { lastSyncAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var needsReconnect: Bool { connected && (status == "reconnect" || history.needsReconnect || live.needsReconnect) }
    var isPartial: Bool { connected && (history.connected != live.connected) }
}

struct PolarConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
    var api: PolarAPI
}

struct PolarConnectResult: Equatable, Sendable {
    var status: String
    var error: String?
    var polar: PolarStatus?
}

/// The Concept2 Logbook connection as the server sees it (docs/integrations/plans/concept2.md). `status`: "syncing", "ok", "reconnect" or "error".
struct Concept2Status: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var lastSyncAt: Double?
    var workouts: Int

    static let notConnected = Concept2Status(offered: true, connected: false, status: nil, errorCode: nil, lastSyncAt: nil, workouts: 0)
    var lastSyncDate: Date? { lastSyncAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var needsReconnect: Bool { connected && status == "reconnect" }
}

/// What `startConcept2Connect` answers: Concept2's sign-in page and the id to ask about the result afterwards.
struct Concept2ConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
}

/// How a sign-in on Concept2 ended: `status` "ok", "denied", "error", "pending", "used" or "expired".
struct Concept2ConnectResult: Equatable, Sendable {
    var status: String
    var error: String?
    var concept2: Concept2Status?
}

/// The Lyfta connection as the server sees it (docs/integrations/plans/lyfta.md).
/// `status`: "syncing", "ok", "needs_reconnect" or "error".
struct LyftaStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var lastSyncAt: Double?
    var workouts: Int

    static let notConnected = LyftaStatus(offered: true, connected: false, status: nil, errorCode: nil, lastSyncAt: nil, workouts: 0)
    var lastSyncDate: Date? { lastSyncAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var needsReconnect: Bool { connected && (status == "needs_reconnect" || status == "reconnect") }
}

struct LyftaConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
}

struct LyftaConnectResult: Equatable, Sendable {
    var status: String
    var error: String?
    var lyfta: LyftaStatus?
}

/// The Withings connection as the server sees it (docs/integrations/plans/withings.md). `status`: "syncing", "ok", "reconnect" or "error".
struct WithingsStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var lastSyncAt: Double?
    var workouts: Int
    var days: Int

    static let notConnected = WithingsStatus(offered: true, connected: false, status: nil, errorCode: nil, lastSyncAt: nil, workouts: 0, days: 0)
    var lastSyncDate: Date? { lastSyncAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var needsReconnect: Bool { connected && status == "reconnect" }
}

/// What `startWithingsConnect` answers: Withings' sign-in page and the id to ask about the result afterwards.
struct WithingsConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
}

/// How a sign-in on Withings ended: `status` "ok", "denied", "error", "pending", "used" or "expired".
struct WithingsConnectResult: Equatable, Sendable {
    var status: String
    var error: String?
    var withings: WithingsStatus?
}

/// The Google Health connection as the server sees it (docs/integrations/plans/google-health.md).
/// `status`: "syncing", "ok", "needs_reconnect" or "error". `granted`: which kinds the user allowed (activity, metrics, sleep).
struct GoogleHealthStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var lastSyncAt: Double?
    var workouts: Int
    var days: Int
    var granted: [String]? = nil

    static let notConnected = GoogleHealthStatus(offered: true, connected: false, status: nil, errorCode: nil, lastSyncAt: nil, workouts: 0, days: 0)
    var lastSyncDate: Date? { lastSyncAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var needsReconnect: Bool { connected && (status == "needs_reconnect" || status == "reconnect") }
    /// The user unticked some of Google's data boxes, so only part of their data is read.
    var partial: Bool { connected && (granted?.count ?? 3) < 3 }
}

/// The Airthings connection as the server sees it (docs/integrations/plans/airthings.md).
/// `status`: "syncing", "ok", "reconnect" or "error". `rooms`: devices read; `days`: days of readings imported.
struct AirthingsStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var lastSyncAt: Double?
    var rooms: Int
    var days: Int

    static let notConnected = AirthingsStatus(offered: true, connected: false, status: nil, errorCode: nil, lastSyncAt: nil, rooms: 0, days: 0)
    var lastSyncDate: Date? { lastSyncAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var needsReconnect: Bool { connected && (status == "reconnect" || status == "needs_reconnect") }
}

/// What `startGoogleHealthConnect` answers: Google's consent page and the id to ask about the result afterwards.
struct GoogleHealthConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
}

/// How a sign-in at Google ended: `status` "ok", "denied", "error", "pending", "used" or "expired"; `error` e.g. "not_linked".
struct GoogleHealthConnectResult: Equatable, Sendable {
    var status: String
    var error: String?
    var googleHealth: GoogleHealthStatus?
}

/// The Wahoo connection as the server sees it (docs/integrations/plans/wahoo.md). `status`: "syncing", "ok", "reconnect" or "error".
struct WahooStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var lastSyncAt: Double?
    var workouts: Int
    var days: Int

    static let notConnected = WahooStatus(offered: true, connected: false, status: nil, errorCode: nil, lastSyncAt: nil, workouts: 0, days: 0)
    var lastSyncDate: Date? { lastSyncAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var needsReconnect: Bool { connected && status == "reconnect" }
}

/// What `startWahooConnect` answers: Wahoo's sign-in page and the id to ask about the result afterwards.
struct WahooConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
}

/// How a sign-in on Wahoo ended: `status` "ok", "denied", "error", "pending", "used" or "expired".
struct WahooConnectResult: Equatable, Sendable {
    var status: String
    var error: String?
    var wahoo: WahooStatus?
}

/// The Suunto Cloud connection as the server sees it (docs/integrations/plans/suunto.md).
struct SuuntoStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var lastSyncAt: Double?
    var workouts: Int
    var days: Int

    static let notConnected = SuuntoStatus(offered: true, connected: false, status: nil, errorCode: nil, lastSyncAt: nil, workouts: 0, days: 0)
    var lastSyncDate: Date? { lastSyncAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var needsReconnect: Bool { connected && status == "reconnect" }
}

/// What `startSuuntoConnect` answers: Suunto's sign-in page and the attempt id.
struct SuuntoConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
}

/// How a sign-in on Suunto ended.
struct SuuntoConnectResult: Equatable, Sendable {
    var status: String
    var error: String?
    var suunto: SuuntoStatus?
}

/// The Garmin Connect export-ZIP importer state as the server sees it (docs/integrations/plans/garmin-export-zip.md).
struct GarminStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var lastSyncAt: Double?
    var workouts: Int
    var days: Int
    var skippedFiles: Int

    static let notConnected = GarminStatus(offered: true, connected: false, status: nil, lastSyncAt: nil, workouts: 0, days: 0, skippedFiles: 0)
    var lastSyncDate: Date? { lastSyncAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var needsReconnect: Bool { false }
}

struct GarminImportStart: Equatable, Sendable {
    var connVersion: Int
}

struct GarminImportBatch: Encodable, Equatable, Sendable {
    var connVersion: Int
    var workouts: [GarminParsedWorkout]?
    var days: [GarminParsedDay]?
    var windowStart: Double?
    var windowEnd: Double?
}

/// The Xert push connection as the server sees it (docs/integrations/plans/xert.md).
struct XertStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var connectedAt: Double?
    var connVersion: Int
    var send: IntervalsStatus.SendSettings
    var recent: [StravaStatus.Delivery]
    var recentDays: Int?
    var recentMax: Int?

    static let notConnected = XertStatus(offered: true, connected: false, status: nil, errorCode: nil,
                                         connectedAt: nil, connVersion: 0, send: .defaults, recent: [],
                                         recentDays: 365, recentMax: 200)

    var needsReconnect: Bool { connected && status == "reconnect" }
}

struct XertConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
}

struct XertConnectResult: Equatable, Sendable {
    var outcome: String
}

/// The Ride with GPS push connection as the server sees it (docs/integrations/plans/ride-with-gps.md).
struct RideWithGPSStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var connectedAt: Double?
    var connVersion: Int
    var send: IntervalsStatus.SendSettings
    var recent: [StravaStatus.Delivery]
    var recentDays: Int?
    var recentMax: Int?

    static let notConnected = RideWithGPSStatus(offered: true, connected: false, status: nil, errorCode: nil,
                                                connectedAt: nil, connVersion: 0, send: .defaults, recent: [],
                                                recentDays: 365, recentMax: 200)

    var needsReconnect: Bool { connected && status == "reconnect" }
}

struct RideWithGPSConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
}

struct RideWithGPSConnectResult: Equatable, Sendable {
    var outcome: String
}

/// The Nolio push connection as the server sees it (docs/integrations/plans/nolio.md).
struct NolioStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var connectedAt: Double?
    var connVersion: Int
    var send: IntervalsStatus.SendSettings
    var recent: [StravaStatus.Delivery]
    var recentDays: Int?
    var recentMax: Int?

    static let notConnected = NolioStatus(offered: true, connected: false, status: nil, errorCode: nil,
                                          connectedAt: nil, connVersion: 0, send: .defaults, recent: [],
                                          recentDays: 365, recentMax: 200)

    var needsReconnect: Bool { connected && status == "reconnect" }
}

struct NolioConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
}

struct NolioConnectResult: Equatable, Sendable {
    var outcome: String
}

/// The Train xHale push connection as the server sees it (docs/integrations/plans/xhale.md).
struct TrainXhaleStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var connectedAt: Double?
    var connVersion: Int
    var send: IntervalsStatus.SendSettings
    var recent: [StravaStatus.Delivery]
    var recentDays: Int?
    var recentMax: Int?

    static let notConnected = TrainXhaleStatus(offered: true, connected: false, status: nil, errorCode: nil,
                                               connectedAt: nil, connVersion: 0, send: .defaults, recent: [],
                                               recentDays: 365, recentMax: 200)

    var needsReconnect: Bool { connected && status == "reconnect" }
}

struct TrainXhaleConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
}

struct TrainXhaleConnectResult: Equatable, Sendable {
    var outcome: String
}

/// The Map My Tracks push connection as the server sees it (docs/integrations/plans/map-my-tracks.md).
struct MapMyTracksStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var connectedAt: Double?
    var connVersion: Int
    var send: IntervalsStatus.SendSettings
    var recent: [StravaStatus.Delivery]
    var recentDays: Int?
    var recentMax: Int?

    static let notConnected = MapMyTracksStatus(offered: true, connected: false, status: nil, errorCode: nil,
                                                  connectedAt: nil, connVersion: 0, send: .defaults, recent: [],
                                                  recentDays: 365, recentMax: 200)

    var needsReconnect: Bool { connected && status == "reconnect" }
}

struct MapMyTracksConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
}

struct MapMyTracksConnectResult: Equatable, Sendable {
    var outcome: String
}

/// The MapMyFitness push connection as the server sees it (docs/integrations/plans/mapmyfitness.md).
struct MapMyFitnessStatus: Decodable, Equatable, Sendable {
    var offered: Bool
    var connected: Bool
    var status: String?
    var errorCode: String?
    var connectedAt: Double?
    var connVersion: Int
    var send: IntervalsStatus.SendSettings
    var recent: [StravaStatus.Delivery]
    var recentDays: Int?
    var recentMax: Int?

    static let notConnected = MapMyFitnessStatus(offered: true, connected: false, status: nil, errorCode: nil,
                                                   connectedAt: nil, connVersion: 0, send: .defaults, recent: [],
                                                   recentDays: 365, recentMax: 200)

    var needsReconnect: Bool { connected && status == "reconnect" }
}

struct MapMyFitnessConnectStart: Equatable, Sendable {
    var url: URL
    var attempt: String
}

struct MapMyFitnessConnectResult: Equatable, Sendable {
    var outcome: String
}

/// The Strava connection as the server sees it (docs/STRAVA.md). `status`: "ok" or "reconnect".
struct StravaStatus: Decodable, Equatable, Sendable {
    struct Settings: Codable, Equatable, Sendable {
        /// "all" or "types".
        var mode: String
        var types: [String]
        /// The "KROK: …" line in each description; nil (an older server) counts as on.
        var krokLine: Bool?
        static let defaults = Settings(mode: "all", types: [], krokLine: true)
        var addsKrokLine: Bool { krokLine ?? true }
    }
    /// KROK's own record of a workout handed to Strava. `state`: claimed, posted, processed, duplicate, failed, delivery_unknown.
    struct Delivery: Decodable, Equatable, Sendable {
        var workoutId: String
        var state: String
        var reason: String?
        var handedAt: Double?
        var updatedAt: Double
    }

    var offered: Bool
    var connected: Bool
    var status: String?
    var connectedAt: Double?
    var connGen: Int?
    var settings: Settings?
    var recent: [Delivery]
    /// "Recent workouts": how many days back and at most how many workouts (nil: an older server; the app's defaults apply).
    var recentDays: Int? = nil
    var recentMax: Int? = nil

    static let notConnected = StravaStatus(offered: true, connected: false, status: nil, connectedAt: nil, connGen: nil, settings: nil, recent: [])
    var needsReconnect: Bool { connected && status == "reconnect" }
}

extension StravaStatus {
    private enum Keys: String, CodingKey { case offered, connected, status, connectedAt, connGen, settings, recent }

    /// Lenient: an unexpected Strava part never stops the rest of the status from loading.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        self.init(offered: (try? c.decodeIfPresent(Bool.self, forKey: .offered)) ?? false,
                  connected: (try? c.decodeIfPresent(Bool.self, forKey: .connected)) ?? false,
                  status: try? c.decodeIfPresent(String.self, forKey: .status),
                  connectedAt: try? c.decodeIfPresent(Double.self, forKey: .connectedAt),
                  connGen: try? c.decodeIfPresent(Int.self, forKey: .connGen),
                  settings: try? c.decodeIfPresent(Settings.self, forKey: .settings),
                  recent: (try? c.decodeIfPresent([Delivery].self, forKey: .recent)) ?? [])
    }
}

/// What `stravaConnectStart` answers: Strava's authorize page, or that the pilot is full.
enum StravaConnectStart: Equatable, Sendable {
    case url(URL)
    case capacityFull
}

/// What the server did with a workout file (firebase/functions/src/strava/upload.ts `UploadAnswer`).
enum StravaUploadAnswer: Equatable, Sendable {
    case sent(String)
    case already(String)
    case skipped(String)
    case retry(String, afterMs: Int)
    case reconnect
    case disconnected

    static func parse(_ data: Any?) throws -> StravaUploadAnswer {
        guard let d = data as? [String: Any], let result = d["result"] as? String else { throw BackendError.badResponse }
        switch result {
        case "sent": return .sent(d["state"] as? String ?? "posted")
        case "already": return .already(d["state"] as? String ?? "posted")
        case "skipped": return .skipped(d["why"] as? String ?? "unknown")
        case "retry": return .retry(d["why"] as? String ?? "busy", afterMs: (d["afterMs"] as? NSNumber)?.intValue ?? 300_000)
        // Intervals.icu: the person didn't allow sending at sign-in; connecting again fixes it.
        case "reconnect", "not_allowed": return .reconnect
        case "disconnected": return .disconnected
        default: throw BackendError.badResponse
        }
    }
}

protocol Backend: Uploader {
    /// Signs in (anonymously) if needed and returns the user id.
    func signIn() async throws -> String
    func registerDevice(timeZone: String) async throws
    func createLink(provider: String) async throws -> String
    /// The setup sheet is waiting for an assistant to connect (a requirement, so the UI-test fake's version is called).
    func awaitingSetUp(provider: String) async
    func disconnect(provider: String) async throws
    func deleteAllData() async throws
    /// Tells the server which data categories are switched on; data of a category switched off is deleted there.
    func setCategories(_ ids: [String]) async throws
    func status() async throws -> ServerStatus
    /// Whether the server already has this upload batch (processed, or waiting to be processed).
    func batchExists(batchId: String) async throws -> Bool
    /// Stores (or, with nil, clears) the runner's expected finish time for a race; the AI assistants can read it.
    func setRaceGoal(raceId: String, raceName: String, raceDate: String, goalSeconds: Int?) async throws
    func signOut() async
    func hasAppleAccount() async -> Bool
    /// `replacingFreshAccount`: the uid of the anonymous account created during this onboarding. When the Apple
    /// Account already owns a KROK account, that fresh account (and what it uploaded) is deleted and the
    /// existing account is restored; any other anonymous account is never replaced.
    func linkAppleAccount(_ result: AppleSignInResult, allowExistingAccount: Bool, replacingFreshAccount freshUid: String?) async throws
    func revokeAppleAuthorization(_ authorizationCode: String) async throws
    /// App Review only: signs in with the dedicated reviewer account. Fails unless the server marks it as a reviewer account.
    func signInReviewer(email: String, password: String) async throws
    /// Product telemetry only. The server accepts a strict event/property allowlist and no Health values.
    func recordProductEvent(name: String, appVersion: String, outcome: String?, durationMs: Int?) async throws
    /// A queued event with its id (the server records a resent event once) and how long it waited on the phone.
    func recordProductEvent(_ event: ProductEventPayload, queuedMs: Int) async throws
    /// The answer to "Help us build a better KROK": "yes" (with the notice version shown), "not_now" or "off".
    func setInsightsConsent(answer: String, noticeVersion: String?, appVersion: String) async throws
    /// A message from "Message us" (kind "message") or the top-user card (kind "top_user"). Returns the message id; the optional reply email is added afterwards with addFeedbackEmail.
    func sendFeedback(kind: String, text: String, replyEmail: String?, appVersion: String) async throws -> String
    /// The optional reply email, asked after the message was sent; `id` is what sendFeedback returned.
    func addFeedbackEmail(id: String, email: String) async throws
    /// "Not now" on the top-user card.
    func snoozeTopUserCard() async throws
    /// Notification settings. `token`: the push token to store, or nil to leave it unchanged; `clearToken` removes it.
    func setPushSettings(token: String?, clearToken: Bool, sync: Bool, workout: Bool, news: Bool) async throws
    /// Checks the Final Surge login with Final Surge, stores it encrypted on the server and starts reading the plan.
    func connectFinalSurge(email: String, password: String) async throws -> FinalSurgeStatus
    /// Deletes the stored Final Surge login and every stored plan.
    func disconnectFinalSurge() async throws
    /// Whether the AI assistants may read the training plan (off until the user turns it on).
    func setFinalSurgeSharing(on: Bool) async throws -> FinalSurgeStatus
    /// Intervals.icu's sign-in page for this account. The server keeps the token; the phone never sees it.
    func startIntervalsConnect() async throws -> IntervalsConnectStart
    /// How the sign-in started with `startIntervalsConnect` ended.
    func intervalsConnectResult(attempt: String) async throws -> IntervalsConnectResult
    /// Hides the plan from the AI, deletes it, and revokes KROK's access at Intervals.icu.
    func disconnectIntervals() async throws
    /// Polar's sign-in page for Full history (v4) or Live sync (v3). Tokens stay on KROK's server.
    func startPolarConnect(api: PolarAPI) async throws -> PolarConnectStart
    /// How the Polar sign-in started with `startPolarConnect` ended.
    func polarConnectResult(attempt: String) async throws -> PolarConnectResult
    /// Deletes all Polar data from KROK and revokes KROK's access at Polar.
    func disconnectPolar() async throws
    /// Concept2's sign-in page for this account. The server keeps the tokens; the phone never sees them.
    func startConcept2Connect() async throws -> Concept2ConnectStart
    /// How the sign-in started with `startConcept2Connect` ended.
    func concept2ConnectResult(attempt: String) async throws -> Concept2ConnectResult
    /// Deletes the Concept2 connection and every imported Concept2 workout from KROK.
    func disconnectConcept2() async throws
    /// Lyfta's OAuth authorize page for this account.
    func startLyftaConnect() async throws -> LyftaConnectStart
    /// How the sign-in started with `startLyftaConnect` ended.
    func lyftaConnectResult(attempt: String) async throws -> LyftaConnectResult
    /// Deletes imported Lyfta workouts and revokes KROK's access at Lyfta.
    func disconnectLyfta() async throws
    /// Withings' sign-in page for this account. The server keeps the tokens; the phone never sees them.
    func startWithingsConnect() async throws -> WithingsConnectStart
    /// How the sign-in started with `startWithingsConnect` ended.
    func withingsConnectResult(attempt: String) async throws -> WithingsConnectResult
    /// Revokes KROK's access at Withings and deletes all imported Withings data from KROK.
    func disconnectWithings() async throws
    /// Google's consent page for Google Health. The server keeps the tokens; the phone never sees them.
    func startGoogleHealthConnect() async throws -> GoogleHealthConnectStart
    /// How the sign-in started with `startGoogleHealthConnect` ended.
    func googleHealthConnectResult(attempt: String) async throws -> GoogleHealthConnectResult
    /// Revokes KROK's access at Google and deletes all imported Google Health data from KROK.
    func disconnectGoogleHealth() async throws
    /// Checks the Airthings API client the person made and keeps it encrypted on the server. The secret is sent once, never kept on the phone.
    func connectAirthings(clientId: String, clientSecret: String) async throws -> AirthingsStatus
    /// Deletes the stored credentials and all imported Airthings data from KROK.
    func disconnectAirthings() async throws
    /// Wahoo's sign-in page for this account. The server keeps the tokens; the phone never sees them.
    func startWahooConnect() async throws -> WahooConnectStart
    /// How the sign-in started with `startWahooConnect` ended.
    func wahooConnectResult(attempt: String) async throws -> WahooConnectResult
    /// Revokes KROK's access at Wahoo and deletes all imported Wahoo data from KROK.
    func disconnectWahoo() async throws
    /// Suunto Cloud OAuth connection (docs/integrations/plans/suunto.md).
    func startSuuntoConnect() async throws -> SuuntoConnectStart
    func suuntoConnectResult(attempt: String) async throws -> SuuntoConnectResult
    func disconnectSuunto() async throws
    /// On-device Garmin GDPR export-ZIP history importer (docs/integrations/plans/garmin-export-zip.md).
    func startGarminImport() async throws -> GarminImportStart
    func uploadGarminExportBatch(_ batch: GarminImportBatch) async throws
    func finishGarminImport(connVersion: Int, skippedFiles: Int) async throws -> GarminStatus
    func disconnectGarmin() async throws
    /// Xert OAuth 2.0 sign-in page (`activities:write`).
    func xertConnectStart() async throws -> XertConnectStart
    func xertConnectResult(attempt: String) async throws -> XertConnectResult
    func disconnectXert() async throws
    func setXertSettings(_ settings: IntervalsStatus.SendSettings) async throws
    func xertUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer
    /// Ride with GPS OAuth 2.0 sign-in page (API v1).
    func rwgpsConnectStart() async throws -> RideWithGPSConnectStart
    func rwgpsConnectResult(attempt: String) async throws -> RideWithGPSConnectResult
    func disconnectRwgps() async throws
    func setRwgpsSettings(_ settings: IntervalsStatus.SendSettings) async throws
    func rwgpsUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer
    /// Nolio OAuth 2.0 + PKCE sign-in page (API v2).
    func nolioConnectStart() async throws -> NolioConnectStart
    func nolioConnectResult(attempt: String) async throws -> NolioConnectResult
    func disconnectNolio() async throws
    func setNolioSettings(_ settings: IntervalsStatus.SendSettings) async throws
    func nolioUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer
    func xhaleConnectStart() async throws -> TrainXhaleConnectStart
    func xhaleConnectResult(attempt: String) async throws -> TrainXhaleConnectResult
    func disconnectXhale() async throws
    func setXhaleSettings(_ settings: IntervalsStatus.SendSettings) async throws
    func xhaleUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer
    func mmtConnectStart() async throws -> MapMyTracksConnectStart
    func mmtConnectResult(attempt: String) async throws -> MapMyTracksConnectResult
    func disconnectMmt() async throws
    func setMmtSettings(_ settings: IntervalsStatus.SendSettings) async throws
    func mmtUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer
    func mmfConnectStart() async throws -> MapMyFitnessConnectStart
    func mmfConnectResult(attempt: String) async throws -> MapMyFitnessConnectResult
    func disconnectMmf() async throws
    func setMmfSettings(_ settings: IntervalsStatus.SendSettings) async throws
    func mmfUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer
    /// Strava's authorize page for this account (or that the pilot is full).
    func stravaConnectStart() async throws -> StravaConnectStart
    /// What is pushed: all workouts or chosen types, and whether Apple's own workouts are skipped.
    func setStravaSettings(_ settings: StravaStatus.Settings) async throws -> StravaStatus
    /// Revokes KROK's access at Strava and forgets the connection. Workouts already on Strava stay there.
    func disconnectStrava() async throws
    /// Hands one workout's FIT file (gzip, base64) to the server, which checks it and sends it to Strava.
    /// `manual`: the person picked it under "Past workouts" (may be from before connecting, up to a year old).
    func stravaUpload(workoutId: String, connGen: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer
    /// The same for Intervals.icu (the server checks Intervals.icu doesn't already have the session before sending).
    func intervalsUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer
    /// Which new workouts go to Intervals.icu.
    func setIntervalsSettings(_ settings: IntervalsStatus.SendSettings) async throws
    /// Which daily wellness metrics (RHR, HRV SDNN, SpO2) go to Intervals.icu.
    func setIntervalsWellness(_ settings: IntervalsStatus.WellnessSettings) async throws
    /// Planned workouts the assistant asked to put on (or take off) the Apple Watch.
    func watchQueue(timeZone: String) async throws -> WatchQueue
    /// What the phone did with each of them (fixed codes only).
    func reportWatchQueue(_ results: [WatchQueueResult]) async throws
}

extension Backend {
    /// The app is waiting for an assistant to connect. Only the UI-test fake acts on it (it "connects" a moment later).
    func awaitingSetUp(provider: String) async {}
    func connectFinalSurge(email: String, password: String) async throws -> FinalSurgeStatus { throw BackendError.notConfigured }
    func disconnectFinalSurge() async throws { throw BackendError.notConfigured }
    func setFinalSurgeSharing(on: Bool) async throws -> FinalSurgeStatus { throw BackendError.notConfigured }
    func startIntervalsConnect() async throws -> IntervalsConnectStart { throw BackendError.notConfigured }
    func intervalsConnectResult(attempt: String) async throws -> IntervalsConnectResult { throw BackendError.notConfigured }
    func disconnectIntervals() async throws { throw BackendError.notConfigured }
    func startPolarConnect(api: PolarAPI) async throws -> PolarConnectStart { throw BackendError.notConfigured }
    func polarConnectResult(attempt: String) async throws -> PolarConnectResult { throw BackendError.notConfigured }
    func disconnectPolar() async throws { throw BackendError.notConfigured }
    func startConcept2Connect() async throws -> Concept2ConnectStart { throw BackendError.notConfigured }
    func concept2ConnectResult(attempt: String) async throws -> Concept2ConnectResult { throw BackendError.notConfigured }
    func disconnectConcept2() async throws { throw BackendError.notConfigured }
    func startLyftaConnect() async throws -> LyftaConnectStart { throw BackendError.notConfigured }
    func lyftaConnectResult(attempt: String) async throws -> LyftaConnectResult { throw BackendError.notConfigured }
    func disconnectLyfta() async throws { throw BackendError.notConfigured }
    func startWithingsConnect() async throws -> WithingsConnectStart { throw BackendError.notConfigured }
    func withingsConnectResult(attempt: String) async throws -> WithingsConnectResult { throw BackendError.notConfigured }
    func disconnectWithings() async throws { throw BackendError.notConfigured }
    func startGoogleHealthConnect() async throws -> GoogleHealthConnectStart { throw BackendError.notConfigured }
    func googleHealthConnectResult(attempt: String) async throws -> GoogleHealthConnectResult { throw BackendError.notConfigured }
    func disconnectGoogleHealth() async throws { throw BackendError.notConfigured }
    func connectAirthings(clientId: String, clientSecret: String) async throws -> AirthingsStatus { throw BackendError.notConfigured }
    func disconnectAirthings() async throws { throw BackendError.notConfigured }
    func startWahooConnect() async throws -> WahooConnectStart { throw BackendError.notConfigured }
    func wahooConnectResult(attempt: String) async throws -> WahooConnectResult { throw BackendError.notConfigured }
    func disconnectWahoo() async throws { throw BackendError.notConfigured }
    func startSuuntoConnect() async throws -> SuuntoConnectStart { throw BackendError.notConfigured }
    func suuntoConnectResult(attempt: String) async throws -> SuuntoConnectResult { throw BackendError.notConfigured }
    func disconnectSuunto() async throws { throw BackendError.notConfigured }
    func startGarminImport() async throws -> GarminImportStart { throw BackendError.notConfigured }
    func uploadGarminExportBatch(_ batch: GarminImportBatch) async throws { throw BackendError.notConfigured }
    func finishGarminImport(connVersion: Int, skippedFiles: Int) async throws -> GarminStatus { throw BackendError.notConfigured }
    func disconnectGarmin() async throws { throw BackendError.notConfigured }
    func xertConnectStart() async throws -> XertConnectStart { throw BackendError.notConfigured }
    func xertConnectResult(attempt: String) async throws -> XertConnectResult { throw BackendError.notConfigured }
    func disconnectXert() async throws { throw BackendError.notConfigured }
    func setXertSettings(_ settings: IntervalsStatus.SendSettings) async throws { throw BackendError.notConfigured }
    func xertUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer { throw BackendError.notConfigured }
    func rwgpsConnectStart() async throws -> RideWithGPSConnectStart { throw BackendError.notConfigured }
    func rwgpsConnectResult(attempt: String) async throws -> RideWithGPSConnectResult { throw BackendError.notConfigured }
    func disconnectRwgps() async throws { throw BackendError.notConfigured }
    func setRwgpsSettings(_ settings: IntervalsStatus.SendSettings) async throws { throw BackendError.notConfigured }
    func rwgpsUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer { throw BackendError.notConfigured }
    func nolioConnectStart() async throws -> NolioConnectStart { throw BackendError.notConfigured }
    func nolioConnectResult(attempt: String) async throws -> NolioConnectResult { throw BackendError.notConfigured }
    func disconnectNolio() async throws { throw BackendError.notConfigured }
    func setNolioSettings(_ settings: IntervalsStatus.SendSettings) async throws { throw BackendError.notConfigured }
    func nolioUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer { throw BackendError.notConfigured }
    func xhaleConnectStart() async throws -> TrainXhaleConnectStart { throw BackendError.notConfigured }
    func xhaleConnectResult(attempt: String) async throws -> TrainXhaleConnectResult { throw BackendError.notConfigured }
    func disconnectXhale() async throws { throw BackendError.notConfigured }
    func setXhaleSettings(_ settings: IntervalsStatus.SendSettings) async throws { throw BackendError.notConfigured }
    func xhaleUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer { throw BackendError.notConfigured }
    func mmtConnectStart() async throws -> MapMyTracksConnectStart { throw BackendError.notConfigured }
    func mmtConnectResult(attempt: String) async throws -> MapMyTracksConnectResult { throw BackendError.notConfigured }
    func disconnectMmt() async throws { throw BackendError.notConfigured }
    func setMmtSettings(_ settings: IntervalsStatus.SendSettings) async throws { throw BackendError.notConfigured }
    func mmtUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer { throw BackendError.notConfigured }
    func mmfConnectStart() async throws -> MapMyFitnessConnectStart { throw BackendError.notConfigured }
    func mmfConnectResult(attempt: String) async throws -> MapMyFitnessConnectResult { throw BackendError.notConfigured }
    func disconnectMmf() async throws { throw BackendError.notConfigured }
    func setMmfSettings(_ settings: IntervalsStatus.SendSettings) async throws { throw BackendError.notConfigured }
    func mmfUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer { throw BackendError.notConfigured }
    func stravaConnectStart() async throws -> StravaConnectStart { throw BackendError.notConfigured }
    func setStravaSettings(_ settings: StravaStatus.Settings) async throws -> StravaStatus { throw BackendError.notConfigured }
    func disconnectStrava() async throws { throw BackendError.notConfigured }
    func stravaUpload(workoutId: String, connGen: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer { throw BackendError.notConfigured }
    func intervalsUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer { throw BackendError.notConfigured }
    func setIntervalsSettings(_ settings: IntervalsStatus.SendSettings) async throws { throw BackendError.notConfigured }
    func setIntervalsWellness(_ settings: IntervalsStatus.WellnessSettings) async throws { throw BackendError.notConfigured }
    func watchQueue(timeZone: String) async throws -> WatchQueue { WatchQueue(offered: false, items: []) }
    func reportWatchQueue(_ results: [WatchQueueResult]) async throws {}
    func setInsightsConsent(answer: String, noticeVersion: String?, appVersion: String) async throws {}
    func setPushSettings(token: String?, clearToken: Bool, sync: Bool, workout: Bool, news: Bool) async throws {}
    func sendFeedback(kind: String, text: String, replyEmail: String?, appVersion: String) async throws -> String { throw BackendError.notConfigured }
    func addFeedbackEmail(id: String, email: String) async throws { throw BackendError.notConfigured }
    func snoozeTopUserCard() async throws {}
    func setRaceGoal(raceId: String, raceName: String, raceDate: String, goalSeconds: Int?) async throws { throw BackendError.notConfigured }
    func hasAppleAccount() async -> Bool { false }
    func linkAppleAccount(_ result: AppleSignInResult, allowExistingAccount: Bool, replacingFreshAccount freshUid: String?) async throws { throw BackendError.notConfigured }
    func revokeAppleAuthorization(_ authorizationCode: String) async throws { throw BackendError.notConfigured }
    func signInReviewer(email: String, password: String) async throws { throw BackendError.notConfigured }
    func recordProductEvent(name: String, appVersion: String, outcome: String? = nil, durationMs: Int? = nil) async throws {}
    func recordProductEvent(_ event: ProductEventPayload, queuedMs: Int) async throws {
        try await recordProductEvent(name: event.name, appVersion: event.appVersion, outcome: event.outcome, durationMs: event.durationMs)
    }
}

enum BackendError: LocalizedError {
    case notConfigured, notSignedIn, badResponse, notReviewer

    var errorDescription: String? {
        switch self {
        case .notConfigured: return "The app is not configured yet."
        case .notSignedIn: return "Could not sign in. Check your internet connection."
        case .badResponse: return "Unexpected response from the server."
        case .notReviewer: return "That is not a review account."
        }
    }
}
