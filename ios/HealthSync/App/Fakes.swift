import Foundation

/// In-memory backend used by UI tests and previews (launch argument `-uiTesting`).
/// A provider becomes "set up" a moment after the setup sheet starts waiting for it, simulating the AI connecting.
final class FakeBackend: Backend, @unchecked Sendable {
    private let lock = NSLock()
    private var links: [String: String] = [:]
    private var setUp: [String: Bool] = [:]
    private var categories: [String] = ["core"]
    private(set) var uploads: [String] = []
    var lastVisibleAt: Double?
    private var appleLinked: Bool
    /// `-noAutoSetUp` keeps a provider "not set up" so a test can stay on the setup sheet as long as it needs.
    private let autoSetUp: Bool
    init(appleLinked: Bool = false, autoSetUp: Bool = true) {
        self.appleLinked = appleLinked
        self.autoSetUp = autoSetUp
    }
    func hasAppleAccount() async -> Bool { lock.withLock { appleLinked } }
    /// Accepts the UI-test stand-in for Apple's sheet without linking (`-appleLinked` launches as a linked account).
    func linkAppleAccount(_ result: AppleSignInResult, allowExistingAccount: Bool, replacingFreshAccount freshUid: String?) async throws {}

    /// UI tests only: the reviewer sign-in accepts one fixed pair.
    func signInReviewer(email: String, password: String) async throws {
        guard email == "reviewer@example.test", password == "ui-test-password" else { throw BackendError.notReviewer }
    }

    func signIn() async throws -> String { "fake-user" }
    func registerDevice(timeZone: String) async throws {}

    func createLink(provider: String) async throws -> String {
        let url = "https://health-sync.example/mcp/\(provider)-\(UUID().uuidString.prefix(8))"
        lock.withLock { links[provider] = url }
        return url
    }

    func awaitingSetUp(provider: String) async {
        guard autoSetUp else { return }
        Task {
            try? await Task.sleep(for: .seconds(6))
            self.lock.withLock { self.setUp[provider] = true }
        }
    }

    /// UI-test screenshots: an assistant already set up at launch (`-claudeSetUp`).
    func presetSetUp(_ provider: String) { lock.withLock { setUp[provider] = true } }

    func disconnect(provider: String) async throws {
        lock.withLock {
            links[provider] = nil
            setUp[provider] = nil
        }
    }

    func deleteAllData() async throws { lock.withLock { links = [:]; setUp = [:] } }

    func setCategories(_ ids: [String]) async throws { lock.withLock { categories = ids } }
    func setRaceGoal(raceId: String, raceName: String, raceDate: String, goalSeconds: Int?) async throws {}

    func status() async throws -> ServerStatus {
        lock.withLock {
            ServerStatus(registered: true, deleting: false, setUp: setUp, lastVisibleAt: lastVisibleAt ?? Date().timeIntervalSince1970 * 1000 - 120_000,
                         historySyncedBackTo: Date(timeIntervalSince1970: 1_552_000_000).timeIntervalSince1970 * 1000, typesWithData: 42, categories: categories, insights: insights, finalSurge: finalSurge, strava: strava, intervals: intervals, polar: polar, concept2: concept2, lyfta: lyfta, withings: withings, googleHealth: googleHealth, airthings: airthings, wahoo: wahoo, suunto: suunto, garmin: garmin, xert: xert, rwgps: rwgps, nolio: nolio, xhale: xhale, mmt: mmt, mmf: mmf, topUserAsk: topUserAsk, connections: connections, export: export, watch: watch)
        }
    }

    func batchExists(batchId: String) async throws -> Bool { true }

    /// Final Surge (UI tests: `-finalSurge` offers it). The fake accepts one password.
    var finalSurge: FinalSurgeStatus?
    static let finalSurgeTestPassword = "ui-test-password"
    func connectFinalSurge(email: String, password: String) async throws -> FinalSurgeStatus {
        guard password == Self.finalSurgeTestPassword else { throw FakeFinalSurgeError.badLogin }
        let s = FinalSurgeStatus(offered: true, connected: true, status: "ok", errorCode: nil, lastSyncAt: Date().timeIntervalSince1970 * 1000, planned: 12, shareWithAI: true)
        lock.withLock { finalSurge = s }
        return s
    }
    func disconnectFinalSurge() async throws { lock.withLock { finalSurge = .notConnected } }
    func setFinalSurgeSharing(on: Bool) async throws -> FinalSurgeStatus {
        try lock.withLock {
            guard var s = finalSurge, s.connected else { throw BackendError.badResponse }
            s.shareWithAI = on
            finalSurge = s
            return s
        }
    }

    /// The Connections screen and new home (UI tests: `-connections` switches them on).
    var connections: ConnectionsStatus?
    /// Apple Watch workouts (UI tests: `-watchOffered`, `-watchWaiting` for one waiting workout).
    var watch: WatchQueueStatus?
    /// On-device workout export (UI tests: `-exportOffered` switches it on).
    var export: ExportStatus?

    /// Intervals.icu (UI tests: `-intervals` offers it, `-intervalsConnected` starts connected). Signing in succeeds at once.
    var intervals: IntervalsStatus?
    static let intervalsConnected = IntervalsStatus(offered: true, connected: true, status: "ok", errorCode: nil,
                                                    lastSyncAt: Date().timeIntervalSince1970 * 1000, planned: 8, canReadPlan: true, canSend: true,
                                                    connectedAt: Date().addingTimeInterval(-86_400).timeIntervalSince1970 * 1000, connVersion: 1,
                                                    send: .defaults, recent: [], recentDays: 365, recentMax: 200)
    func startIntervalsConnect() async throws -> IntervalsConnectStart {
        lock.withLock { intervals = Self.intervalsConnected }
        // The app's own link: the model skips the browser sheet for it.
        return IntervalsConnectStart(url: URL(string: "krok-connect://intervals?status=ok")!, attempt: String(repeating: "a", count: 64))
    }
    func intervalsConnectResult(attempt: String) async throws -> IntervalsConnectResult {
        lock.withLock { IntervalsConnectResult(status: "ok", error: nil, intervals: intervals) }
    }
    func disconnectIntervals() async throws { lock.withLock { intervals = .notConnected } }
    private(set) var intervalsUploads: [String] = []
    /// What `intervalsUpload` answers (unit tests set it).
    var intervalsAnswer: StravaUploadAnswer = .sent("processed")
    func intervalsUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        lock.withLock {
            intervalsUploads.append(workoutId)
            if case .sent(let state) = intervalsAnswer, var s = intervals {
                let now = Date().timeIntervalSince1970 * 1000
                var recent = s.recent ?? []
                recent.removeAll { $0.workoutId == workoutId }
                recent.insert(.init(workoutId: workoutId, state: state, reason: nil, handedAt: now, updatedAt: now), at: 0)
                s.recent = recent
                intervals = s
            }
            return intervalsAnswer
        }
    }
    func setIntervalsSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        try lock.withLock {
            guard var s = intervals, s.connected else { throw BackendError.badResponse }
            s.send = settings
            intervals = s
        }
    }
    func setIntervalsWellness(_ settings: IntervalsStatus.WellnessSettings) async throws {
        try lock.withLock {
            guard var s = intervals, s.connected else { throw BackendError.badResponse }
            s.wellness = settings
            intervals = s
        }
    }

    /// Polar (UI tests: `-polar`, `-polarConnected`, `-polarPartial`, `-polarReconnect`).
    var polar: PolarStatus?
    static let polarConnected = PolarStatus(
        offered: true, connected: true, status: "ok", errorCode: nil,
        lastSyncAt: Date().timeIntervalSince1970 * 1000 - 180_000, workouts: 42,
        history: .init(connected: true, status: "ok"), live: .init(connected: true, status: "ok")
    )
    static let polarPartial = PolarStatus(
        offered: true, connected: true, status: "ok", errorCode: nil,
        lastSyncAt: Date().timeIntervalSince1970 * 1000 - 180_000, workouts: 42,
        history: .init(connected: true, status: "ok"), live: .init(connected: false, status: nil)
    )
    static let polarReconnect = PolarStatus(
        offered: true, connected: true, status: "reconnect", errorCode: "unauthorized",
        lastSyncAt: Date().timeIntervalSince1970 * 1000 - 86_400_000, workouts: 42,
        history: .init(connected: true, status: "reconnect"), live: .init(connected: true, status: "ok")
    )
    func startPolarConnect(api: PolarAPI) async throws -> PolarConnectStart {
        lock.withLock {
            var cur = polar ?? .notConnected
            cur.connected = true
            cur.status = "ok"
            cur.lastSyncAt = Date().timeIntervalSince1970 * 1000
            cur.workouts = max(cur.workouts, 42)
            if api == .v4 { cur.history = .init(connected: true, status: "ok") }
            else { cur.live = .init(connected: true, status: "ok") }
            polar = cur
        }
        return PolarConnectStart(url: URL(string: "krok-connect://polar?status=ok&api=\(api.rawValue)")!, attempt: String(repeating: "b", count: 64), api: api)
    }
    func polarConnectResult(attempt: String) async throws -> PolarConnectResult {
        lock.withLock { PolarConnectResult(status: "ok", error: nil, polar: polar) }
    }
    func disconnectPolar() async throws { lock.withLock { polar = .notConnected } }
    /// Concept2 Logbook (UI tests: `-concept2` offers it, `-concept2Connected` starts connected). Signing in succeeds at once.
    var concept2: Concept2Status?
    static let concept2Connected = Concept2Status(offered: true, connected: true, status: "ok", errorCode: nil,
                                                  lastSyncAt: Date().timeIntervalSince1970 * 1000, workouts: 42)
    func startConcept2Connect() async throws -> Concept2ConnectStart {
        lock.withLock { concept2 = Self.concept2Connected }
        return Concept2ConnectStart(url: URL(string: "krok-connect://concept2?status=ok")!, attempt: String(repeating: "b", count: 64))
    }
    func concept2ConnectResult(attempt: String) async throws -> Concept2ConnectResult {
        lock.withLock { Concept2ConnectResult(status: "ok", error: nil, concept2: concept2) }
    }
    func disconnectConcept2() async throws { lock.withLock { concept2 = .notConnected } }

    /// Lyfta (UI tests: `-lyfta` offers it, `-lyftaConnected` starts connected). Signing in succeeds at once.
    var lyfta: LyftaStatus?
    static let lyftaConnected = LyftaStatus(offered: true, connected: true, status: "ok", errorCode: nil,
                                            lastSyncAt: Date().timeIntervalSince1970 * 1000, workouts: 24)
    func startLyftaConnect() async throws -> LyftaConnectStart {
        lock.withLock { lyfta = Self.lyftaConnected }
        return LyftaConnectStart(url: URL(string: "krok-connect://lyfta?status=ok")!, attempt: String(repeating: "c", count: 64))
    }
    func lyftaConnectResult(attempt: String) async throws -> LyftaConnectResult {
        lock.withLock { LyftaConnectResult(status: "ok", error: nil, lyfta: lyfta) }
    }
    func disconnectLyfta() async throws { lock.withLock { lyfta = .notConnected } }

    /// Withings (UI tests: `-withings` offers it, `-withingsConnected` starts connected). Signing in succeeds at once.
    var withings: WithingsStatus?
    static let withingsConnected = WithingsStatus(offered: true, connected: true, status: "ok", errorCode: nil,
                                                  lastSyncAt: Date().timeIntervalSince1970 * 1000, workouts: 14, days: 90)
    func startWithingsConnect() async throws -> WithingsConnectStart {
        lock.withLock { withings = Self.withingsConnected }
        return WithingsConnectStart(url: URL(string: "krok-connect://withings?status=ok")!, attempt: String(repeating: "d", count: 64))
    }
    func withingsConnectResult(attempt: String) async throws -> WithingsConnectResult {
        lock.withLock { WithingsConnectResult(status: "ok", error: nil, withings: withings) }
    }
    func disconnectWithings() async throws { lock.withLock { withings = .notConnected } }

    /// Google Health (UI tests: `-googleHealth` offers it, `-googleHealthConnected` starts connected). Signing in succeeds at once.
    var googleHealth: GoogleHealthStatus?
    static let googleHealthConnected = GoogleHealthStatus(offered: true, connected: true, status: "ok", errorCode: nil,
                                                          lastSyncAt: Date().timeIntervalSince1970 * 1000, workouts: 21, days: 120,
                                                          granted: ["activity", "metrics", "sleep"])
    func startGoogleHealthConnect() async throws -> GoogleHealthConnectStart {
        lock.withLock { googleHealth = Self.googleHealthConnected }
        return GoogleHealthConnectStart(url: URL(string: "krok-connect://googlehealth?status=ok")!, attempt: String(repeating: "e", count: 64))
    }
    func googleHealthConnectResult(attempt: String) async throws -> GoogleHealthConnectResult {
        lock.withLock { GoogleHealthConnectResult(status: "ok", error: nil, googleHealth: googleHealth) }
    }
    func disconnectGoogleHealth() async throws { lock.withLock { googleHealth = .notConnected } }

    /// Airthings (UI tests: `-airthings` offers it, `-airthingsConnected` starts connected). The fake accepts one client secret.
    var airthings: AirthingsStatus?
    static let airthingsTestSecret = "ui-test-secret-0000"
    static let airthingsConnected = AirthingsStatus(offered: true, connected: true, status: "ok", errorCode: nil,
                                                    lastSyncAt: Date().timeIntervalSince1970 * 1000, rooms: 2, days: 365)
    func connectAirthings(clientId: String, clientSecret: String) async throws -> AirthingsStatus {
        guard clientSecret == Self.airthingsTestSecret else { throw FakeAirthingsError.badLogin }
        lock.withLock { airthings = Self.airthingsConnected }
        return Self.airthingsConnected
    }
    func disconnectAirthings() async throws { lock.withLock { airthings = .notConnected } }

    /// Wahoo (UI tests: `-wahoo` offers it, `-wahooConnected` starts connected). Signing in succeeds at once.
    var wahoo: WahooStatus?
    static let wahooConnected = WahooStatus(offered: true, connected: true, status: "ok", errorCode: nil,
                                            lastSyncAt: Date().timeIntervalSince1970 * 1000, workouts: 24, days: 1)
    func startWahooConnect() async throws -> WahooConnectStart {
        lock.withLock { wahoo = Self.wahooConnected }
        return WahooConnectStart(url: URL(string: "krok-connect://wahoo?status=ok")!, attempt: String(repeating: "e", count: 64))
    }
    func wahooConnectResult(attempt: String) async throws -> WahooConnectResult {
        lock.withLock { WahooConnectResult(status: "ok", error: nil, wahoo: wahoo) }
    }
    func disconnectWahoo() async throws { lock.withLock { wahoo = .notConnected } }

    /// Suunto Cloud (UI tests: `-suunto` offers it, `-suuntoConnected` starts connected). Signing in succeeds at once.
    var suunto: SuuntoStatus?
    static let suuntoConnected = SuuntoStatus(offered: true, connected: true, status: "ok", errorCode: nil,
                                              lastSyncAt: Date().timeIntervalSince1970 * 1000, workouts: 19, days: 30)
    func startSuuntoConnect() async throws -> SuuntoConnectStart {
        lock.withLock { suunto = Self.suuntoConnected }
        return SuuntoConnectStart(url: URL(string: "krok-connect://suunto?status=ok")!, attempt: String(repeating: "f", count: 64))
    }
    func suuntoConnectResult(attempt: String) async throws -> SuuntoConnectResult {
        lock.withLock { SuuntoConnectResult(status: "ok", error: nil, suunto: suunto) }
    }
    func disconnectSuunto() async throws { lock.withLock { suunto = .notConnected } }

    /// Garmin Connect export-ZIP importer (UI tests: `-garmin` offers it, `-garminConnected` starts connected).
    var garmin: GarminStatus?
    static let garminConnected = GarminStatus(offered: true, connected: true, status: "ok",
                                              lastSyncAt: Date().timeIntervalSince1970 * 1000, workouts: 42, days: 180, skippedFiles: 2)
    func startGarminImport() async throws -> GarminImportStart { GarminImportStart(connVersion: 1) }
    func uploadGarminExportBatch(_ batch: GarminImportBatch) async throws {}
    func finishGarminImport(connVersion: Int, skippedFiles: Int) async throws -> GarminStatus {
        let updated = GarminStatus(offered: true, connected: true, status: "ok",
                                   lastSyncAt: Date().timeIntervalSince1970 * 1000, workouts: 42, days: 180, skippedFiles: skippedFiles)
        lock.withLock { garmin = updated }
        return updated
    }
    func disconnectGarmin() async throws { lock.withLock { garmin = .notConnected } }

    /// Xert (UI tests: `-xert` offers it, `-xertConnected` starts connected). Signing in succeeds at once.
    var xert: XertStatus?
    static let xertConnected = XertStatus(offered: true, connected: true, status: "ok", errorCode: nil,
                                          connectedAt: Date().timeIntervalSince1970 * 1000, connVersion: 1,
                                          send: .defaults, recent: [], recentDays: 365, recentMax: 200)
    func xertConnectStart() async throws -> XertConnectStart {
        lock.withLock { xert = Self.xertConnected }
        return XertConnectStart(url: URL(string: "krok-connect://xert?status=ok")!, attempt: String(repeating: "f", count: 32))
    }
    func xertConnectResult(attempt: String) async throws -> XertConnectResult {
        XertConnectResult(outcome: "ok")
    }
    func disconnectXert() async throws { lock.withLock { xert = .notConnected } }
    func setXertSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        lock.withLock { xert?.send = settings }
    }
    func xertUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        .sent("processed")
    }

    /// Ride with GPS (UI tests: `-rwgps` offers it, `-rwgpsConnected` starts connected). Signing in succeeds at once.
    var rwgps: RideWithGPSStatus?
    static let rwgpsConnected = RideWithGPSStatus(offered: true, connected: true, status: "ok", errorCode: nil,
                                                  connectedAt: Date().timeIntervalSince1970 * 1000, connVersion: 1,
                                                  send: .defaults, recent: [], recentDays: 365, recentMax: 200)
    func rwgpsConnectStart() async throws -> RideWithGPSConnectStart {
        lock.withLock { rwgps = Self.rwgpsConnected }
        return RideWithGPSConnectStart(url: URL(string: "krok-connect://rwgps?status=ok")!, attempt: String(repeating: "e", count: 32))
    }
    func rwgpsConnectResult(attempt: String) async throws -> RideWithGPSConnectResult {
        RideWithGPSConnectResult(outcome: "ok")
    }
    func disconnectRwgps() async throws { lock.withLock { rwgps = .notConnected } }
    func setRwgpsSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        lock.withLock { rwgps?.send = settings }
    }
    func rwgpsUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        .sent("processed")
    }

    /// Nolio (UI tests: `-nolio` offers it, `-nolioConnected` starts connected). Signing in succeeds at once.
    var nolio: NolioStatus?
    static let nolioConnected = NolioStatus(offered: true, connected: true, status: "ok", errorCode: nil,
                                            connectedAt: Date().timeIntervalSince1970 * 1000, connVersion: 1,
                                            send: .defaults, recent: [], recentDays: 365, recentMax: 200)
    func nolioConnectStart() async throws -> NolioConnectStart {
        lock.withLock { nolio = Self.nolioConnected }
        return NolioConnectStart(url: URL(string: "krok-connect://nolio?status=ok")!, attempt: String(repeating: "f", count: 32))
    }
    func nolioConnectResult(attempt: String) async throws -> NolioConnectResult {
        NolioConnectResult(outcome: "ok")
    }
    func disconnectNolio() async throws { lock.withLock { nolio = .notConnected } }
    func setNolioSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        lock.withLock { nolio?.send = settings }
    }
    func nolioUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        .sent("processed")
    }

    /// Train xHale (UI tests: `-xhale` offers it, `-xhaleConnected` starts connected). Signing in succeeds at once.
    var xhale: TrainXhaleStatus?
    static let xhaleConnected = TrainXhaleStatus(offered: true, connected: true, status: "ok", errorCode: nil,
                                                 connectedAt: Date().timeIntervalSince1970 * 1000, connVersion: 1,
                                                 send: .defaults, recent: [], recentDays: 365, recentMax: 200)
    func xhaleConnectStart() async throws -> TrainXhaleConnectStart {
        lock.withLock { xhale = Self.xhaleConnected }
        return TrainXhaleConnectStart(url: URL(string: "krok-connect://train_xhale?status=ok")!, attempt: String(repeating: "h", count: 32))
    }
    func xhaleConnectResult(attempt: String) async throws -> TrainXhaleConnectResult {
        TrainXhaleConnectResult(outcome: "ok")
    }
    func disconnectXhale() async throws { lock.withLock { xhale = .notConnected } }
    func setXhaleSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        lock.withLock { xhale?.send = settings }
    }
    func xhaleUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        .sent("processed")
    }

    /// Map My Tracks (UI tests: `-mmt` offers it, `-mmtConnected` starts connected). Signing in succeeds at once.
    var mmt: MapMyTracksStatus?
    static let mmtConnected = MapMyTracksStatus(offered: true, connected: true, status: "ok", errorCode: nil,
                                                connectedAt: Date().timeIntervalSince1970 * 1000, connVersion: 1,
                                                send: .defaults, recent: [], recentDays: 365, recentMax: 200)
    func mmtConnectStart() async throws -> MapMyTracksConnectStart {
        lock.withLock { mmt = Self.mmtConnected }
        return MapMyTracksConnectStart(url: URL(string: "krok-connect://map_my_tracks?status=ok")!, attempt: String(repeating: "m", count: 32))
    }
    func mmtConnectResult(attempt: String) async throws -> MapMyTracksConnectResult {
        MapMyTracksConnectResult(outcome: "ok")
    }
    func disconnectMmt() async throws { lock.withLock { mmt = .notConnected } }
    func setMmtSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        lock.withLock { mmt?.send = settings }
    }
    func mmtUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        .sent("processed")
    }

    /// MapMyFitness (UI tests: `-mmf` offers it, `-mmfConnected` starts connected). Signing in succeeds at once.
    var mmf: MapMyFitnessStatus?
    static let mmfConnected = MapMyFitnessStatus(offered: true, connected: true, status: "ok", errorCode: nil,
                                                 connectedAt: Date().timeIntervalSince1970 * 1000, connVersion: 1,
                                                 send: .defaults, recent: [], recentDays: 365, recentMax: 200)
    func mmfConnectStart() async throws -> MapMyFitnessConnectStart {
        lock.withLock { mmf = Self.mmfConnected }
        return MapMyFitnessConnectStart(url: URL(string: "krok-connect://mapmyfitness?status=ok")!, attempt: String(repeating: "f", count: 32))
    }
    func mmfConnectResult(attempt: String) async throws -> MapMyFitnessConnectResult {
        MapMyFitnessConnectResult(outcome: "ok")
    }
    func disconnectMmf() async throws { lock.withLock { mmf = .notConnected } }
    func setMmfSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        lock.withLock { mmf?.send = settings }
    }
    func mmfUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        .sent("processed")
    }

    /// Strava (UI tests: `-strava` offers it, `-stravaFull` makes the pilot full). Connecting succeeds at once.
    var strava: StravaStatus?
    var stravaFull = false
    private(set) var stravaUploads: [String] = []
    /// Uploads the person synced from "Recent workouts".
    private(set) var stravaManualUploads: [String] = []
    /// Uploads the person sent again ("Sync again").
    private(set) var stravaAgainUploads: [String] = []
    /// What `stravaUpload` answers (unit tests set it).
    var stravaAnswer: StravaUploadAnswer = .sent("posted")
    func stravaConnectStart() async throws -> StravaConnectStart {
        if stravaFull { return .capacityFull }
        lock.withLock {
            strava = StravaStatus(offered: true, connected: true, status: "ok", connectedAt: Date().timeIntervalSince1970 * 1000, connGen: 1,
                                  settings: .defaults, recent: [])
        }
        return .url(URL(string: "krok-strava://done?status=ok")!)
    }
    func setStravaSettings(_ settings: StravaStatus.Settings) async throws -> StravaStatus {
        try lock.withLock {
            guard var s = strava, s.connected else { throw BackendError.badResponse }
            s.settings = settings
            strava = s
            return s
        }
    }
    func disconnectStrava() async throws { lock.withLock { strava = .notConnected } }
    func stravaUpload(workoutId: String, connGen: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        lock.withLock {
            stravaUploads.append(workoutId)
            if manual { stravaManualUploads.append(workoutId) }
            if again { stravaAgainUploads.append(workoutId) }
            // Strava finishes at once in the fake, so "Recent workouts" shows the row as Synced.
            if case .sent = stravaAnswer, var s = strava {
                let now = Date().timeIntervalSince1970 * 1000
                // "Sync again" in UI tests: Strava still has it (a duplicate), so nothing changes there.
                s.recent.removeAll { $0.workoutId == workoutId }
                s.recent.insert(.init(workoutId: workoutId, state: again ? "duplicate" : "processed", reason: nil, handedAt: now, updatedAt: now), at: 0)
                strava = s
            }
            if again, case .sent = stravaAnswer { return .sent("duplicate") }
            return stravaAnswer
        }
    }

    /// What the app last sent (unit tests read these).
    private(set) var insightsAnswers: [String] = []
    private(set) var pushSettings: [(token: String?, clearToken: Bool, sync: Bool, workout: Bool, news: Bool)] = []
    /// What `status()` reports for "Help us build a better KROK"; nil (an older server) by default, so UI tests never see it.
    var insights: InsightsStatus?
    func setInsightsConsent(answer: String, noticeVersion: String?, appVersion: String) async throws {
        lock.withLock {
            insightsAnswers.append(answer)
            if var i = insights { i.on = answer == "yes"; i.askAgain = false; insights = i }
        }
    }
    func setPushSettings(token: String?, clearToken: Bool, sync: Bool, workout: Bool, news: Bool) async throws {
        lock.withLock { pushSettings.append((token, clearToken, sync, workout, news)) }
    }
    /// What `status()` reports for the top-user card; nil (an older server) by default.
    var topUserAsk: Bool?
    private(set) var feedback: [(kind: String, text: String, replyEmail: String?)] = []
    private(set) var topUserSnoozes = 0
    var feedbackFails = false
    func sendFeedback(kind: String, text: String, replyEmail: String?, appVersion: String) async throws -> String {
        try lock.withLock {
            if feedbackFails { throw BackendError.badResponse }
            feedback.append((kind, text, replyEmail))
            if kind == "top_user" { topUserAsk = false }
            return "f\(feedback.count - 1)"
        }
    }
    func addFeedbackEmail(id: String, email: String) async throws {
        try lock.withLock {
            guard id.hasPrefix("f"), let i = Int(id.dropFirst()), feedback.indices.contains(i) else { throw BackendError.badResponse }
            feedback[i].replyEmail = email
        }
    }
    func snoozeTopUserCard() async throws { lock.withLock { topUserSnoozes += 1; topUserAsk = false } }

    func signOut() async {}

    func upload(batchId: String, gz: Data, sha256: String, typeId: String) async throws {
        lock.withLock { uploads.append(batchId) }
    }
}

/// Health source with no data (UI tests, simulator demos). `-limitedHistory` shares only the past 30 days, as iOS 27 offers.
final class FakeHealthSource: HealthSource, @unchecked Sendable {
    private let limited = ProcessInfo.processInfo.arguments.contains("-limitedHistory")
    var isAvailable: Bool { true }
    func historyAccess(categories: Set<String>) async -> HistoryAccess {
        limited ? .limited(from: Calendar.current.startOfDay(for: Date().addingTimeInterval(-30 * 86_400))) : .full
    }
    func requestAuthorization(scope: SyncScope) async throws {}
    func workouts(from: Date, to: Date) async throws -> [Record] { [] }
    func anchoredPage(_ type: SyncType, anchor: Data?, limit: Int) async throws -> AnchoredPage {
        AnchoredPage(records: [], newAnchor: Data("a".utf8), objectCount: 0)
    }
    func workoutIndex() async throws -> [WorkoutRef] { [] }
    func workoutDetail(id: String, gen: Int64) async throws -> [Record]? { nil }
    func dailyContext(from: Date, to: Date) async throws -> [Record] { [] }
    func earliestDailyDate() async throws -> Date? { nil }
    func observeWorkouts(onChange: @escaping @Sendable (@escaping @Sendable () -> Void) -> Void) {}
}

enum FakeAirthingsError: LocalizedError {
    case badLogin
    var errorDescription: String? { "Airthings did not accept that Client ID and Client Secret." }
}

enum FakeFinalSurgeError: LocalizedError {
    case badLogin
    var errorDescription: String? { "Final Surge did not accept this email and password." }
}

/// Strava's view of Apple Health in UI tests: a few workout types and one run from three days ago (before connecting, so
/// only "Past workouts" offers it).
struct FakeStravaHealth: StravaHealth {
    static let pastRunId = "0F0F0F0F-0000-4000-8000-000000000001"
    private static let pastRun: StravaWorkout = {
        let end = Int64((Date().timeIntervalSince1970 - 3 * 86_400) * 1000)
        return StravaWorkout(id: pastRunId, startMs: end - 1_800_000, endMs: end, actName: "Running", source: .thirdParty, indoor: false,
                             durationS: 1_800, distanceM: 5_020, appName: "Runna")
    }()
    /// Strava's own copy of a ride (written back to Apple Health by the Strava app): listed, but never synced.
    static let stravaRideId = "0F0F0F0F-0000-4000-8000-000000000002"
    private static let stravaRide: StravaWorkout = {
        let end = Int64((Date().timeIntervalSince1970 - 5 * 86_400) * 1000)
        return StravaWorkout(id: stravaRideId, startMs: end - 3_600_000, endMs: end, actName: "Cycling", source: .stravaOrigin, indoor: false,
                             durationS: 3_600, distanceM: 24_300, appName: "Strava")
    }()
    func workouts(endedAfter: Date) async throws -> [StravaWorkout] {
        [Self.pastRun, Self.stravaRide].filter { Double($0.endMs) / 1000 >= endedAfter.timeIntervalSince1970 }
    }
    func hasRoute(_ workoutId: String) async throws -> Bool? { workoutId == Self.pastRunId ? true : nil }
    func fitInput(_ workout: StravaWorkout, sport: (sport: Int, subSport: Int)) async throws -> FITInput? {
        guard workout.id == Self.pastRunId else { return nil }
        return FITInput(sport: sport.sport, subSport: sport.subSport, startMs: workout.startMs, endMs: workout.endMs, tzOffsetS: 0, pauses: [], route: [],
                        hr: [], power: [], cadence: [], distance: [], totals: .init())
    }
    func workoutTypes() async throws -> [String] { ["Running", "Strength Training", "Cycling"] }
}
