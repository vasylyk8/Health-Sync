import FirebaseAppCheck
import FirebaseAuth
import FirebaseCore
import FirebaseFunctions
import FirebaseStorage
import Foundation

/// Production backend: Firebase Auth (anonymous), callable functions and Storage uploads.
final class FirebaseBackend: Backend, @unchecked Sendable {
    static let region = "europe-west1"

    /// Configures Firebase if GoogleService-Info.plist is bundled. Returns false otherwise.
    static func configure() -> Bool {
        guard FirebaseApp.app() == nil else { return true }
        guard Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil else { return false }
        AppCheck.setAppCheckProviderFactory(AppCheckFactory())
        FirebaseApp.configure()
        return true
    }

    private var functions: Functions { Functions.functions(region: Self.region) }

    private let signInLock = NSLock()
    private var pendingSignIn: Task<String, Error>?

    /// One sign-in at a time: calls that overlap while nobody is signed in (for example the "health_connect_started"
    /// event and the sign-in of onboarding, right after Log out) share one anonymous account instead of each creating
    /// their own and leaving the phone with an account its onboarding does not know about.
    func signIn() async throws -> String {
        let task: Task<String, Error> = signInLock.withLock {
            if let pendingSignIn { return pendingSignIn }
            let created = Task { try await self.performSignIn() }
            pendingSignIn = created
            return created
        }
        defer { signInLock.withLock { pendingSignIn = nil } }
        return try await task.value
    }

    private func performSignIn() async throws -> String {
        if let user = Auth.auth().currentUser {
            do {
                _ = try await user.getIDToken()
                return user.uid
            } catch let error as NSError where error.domain == AuthErrorDomain && Self.deadAccountCodes.contains(error.code) {
                // The account was removed on the server (for example a deletion finished after the app
                // was reinstalled). Start over with a new anonymous account instead of failing forever.
                try? Auth.auth().signOut()
            }
        }
        return try await Auth.auth().signInAnonymously().user.uid
    }

    /// FirebaseAuth error codes meaning the cached user no longer exists or can no longer be used:
    /// userDisabled 17005, userNotFound 17011, invalidUserToken 17017, userTokenExpired 17021.
    private static let deadAccountCodes: Set<Int> = [17005, 17011, 17017, 17021]

    func registerDevice(timeZone: String) async throws {
        _ = try await call("registerDevice", ["tz": timeZone])
    }

    func recordProductEvent(name: String, appVersion: String, outcome: String?, durationMs: Int?) async throws {
        var payload: [String: Any] = ["name": name, "appVersion": appVersion]
        if let outcome { payload["outcome"] = outcome }
        if let durationMs { payload["durationMs"] = durationMs }
        _ = try await call("recordProductEvent", payload)
    }

    func recordProductEvent(_ event: ProductEventPayload, queuedMs: Int) async throws {
        var payload: [String: Any] = ["name": event.name, "appVersion": event.appVersion, "channel": event.channel, "eventId": event.id, "queuedMs": queuedMs]
        if let outcome = event.outcome { payload["outcome"] = outcome }
        if let durationMs = event.durationMs { payload["durationMs"] = durationMs }
        if let uploaded = event.uploadedBatches { payload["uploadedBatches"] = uploaded }
        if let pending = event.pendingBatches { payload["pendingBatches"] = pending }
        for (key, value) in event.extra ?? [:] { payload[key] = value }
        if let osMajor = event.osMajor { payload["osMajor"] = osMajor }
        _ = try await call("recordProductEvent", payload)
    }

    func setInsightsConsent(answer: String, noticeVersion: String?, appVersion: String) async throws {
        var payload: [String: Any] = ["answer": answer, "appVersion": appVersion]
        if let noticeVersion { payload["noticeVersion"] = noticeVersion }
        _ = try await call("setInsightsConsent", payload)
    }

    func sendFeedback(kind: String, text: String, replyEmail: String?, appVersion: String) async throws -> String {
        var payload: [String: Any] = ["kind": kind, "text": text, "appVersion": appVersion]
        if let replyEmail { payload["replyEmail"] = replyEmail }
        let result = try await call("sendFeedback", payload)
        guard let id = (result as? [String: Any])?["id"] as? String else { throw BackendError.badResponse }
        return id
    }

    func addFeedbackEmail(id: String, email: String) async throws {
        _ = try await call("addFeedbackEmail", ["id": id, "replyEmail": email])
    }

    func snoozeTopUserCard() async throws {
        _ = try await call("snoozeTopUserCard", [:])
    }

    func setPushSettings(token: String?, clearToken: Bool, sync: Bool, workout: Bool, news: Bool) async throws {
        var payload: [String: Any] = ["sync": sync, "workout": workout, "news": news]
        if clearToken { payload["token"] = NSNull() } else if let token { payload["token"] = token }
        _ = try await call("setPushSettings", payload)
    }

    /// Tells the server this install's throwaway account is switching to the account the Apple ID already owns, so the
    /// install is never counted as a separate person. Best effort and before the switch (it must come from that account).
    private func reportAccountRestored() async {
        _ = try? await call("recordProductEvent", ["name": "account_restored", "channel": BuildChannel.current])
    }

    func createLink(provider: String) async throws -> String {
        let data = try await call("createConnectorLink", ["provider": provider])
        guard let url = (data as? [String: Any])?["url"] as? String else { throw BackendError.badResponse }
        return url
    }

    func disconnect(provider: String) async throws {
        _ = try await call("disconnectProvider", ["provider": provider])
    }

    func deleteAllData() async throws {
        _ = try await call("deleteAllData", [:])
    }

    func setCategories(_ ids: [String]) async throws {
        _ = try await call("setCategories", ["categories": ids])
    }

    func setRaceGoal(raceId: String, raceName: String, raceDate: String, goalSeconds: Int?) async throws {
        var payload: [String: Any] = ["raceId": raceId, "raceName": raceName, "raceDate": raceDate]
        payload["goalSeconds"] = goalSeconds ?? NSNull()
        _ = try await call("setRaceGoal", payload)
    }

    func status() async throws -> ServerStatus {
        let data = try await call("getStatus", [:])
        let json = try JSONSerialization.data(withJSONObject: data ?? [:])
        return try JSONDecoder().decode(ServerStatus.self, from: json)
    }

    func watchQueue(timeZone: String) async throws -> WatchQueue {
        let data = try await call("getWatchQueue", ["tz": timeZone])
        return try JSONDecoder().decode(WatchQueue.self, from: JSONSerialization.data(withJSONObject: data ?? [:]))
    }

    func reportWatchQueue(_ results: [WatchQueueResult]) async throws {
        guard !results.isEmpty else { return }
        let list: [[String: Any]] = results.map { r in
            var d: [String: Any] = ["id": r.id, "hash": r.hash, "outcome": r.outcome]
            if let code = r.code { d["code"] = code }
            return d
        }
        _ = try await call("reportWatchQueue", ["results": list])
    }

    func connectFinalSurge(email: String, password: String) async throws -> FinalSurgeStatus {
        try Self.decodeFinalSurge(await call("connectFinalSurge", ["email": email, "password": password]))
    }

    func disconnectFinalSurge() async throws {
        _ = try await call("disconnectFinalSurge", [:])
    }

    func setFinalSurgeSharing(on: Bool) async throws -> FinalSurgeStatus {
        try Self.decodeFinalSurge(await call("setFinalSurgeSharing", ["on": on]))
    }

    func startIntervalsConnect() async throws -> IntervalsConnectStart {
        let d = try await call("startIntervalsConnect", [:]) as? [String: Any]
        guard let text = d?["authorizeUrl"] as? String, let url = URL(string: text), url.scheme == "https",
              let attempt = d?["attempt"] as? String else { throw BackendError.badResponse }
        return IntervalsConnectStart(url: url, attempt: attempt)
    }

    func intervalsConnectResult(attempt: String) async throws -> IntervalsConnectResult {
        let d = try await call("intervalsConnectResult", ["attempt": attempt]) as? [String: Any]
        guard let status = d?["status"] as? String else { throw BackendError.badResponse }
        var intervals: IntervalsStatus?
        if let view = d?["intervals"] as? [String: Any] {
            intervals = try? JSONDecoder().decode(IntervalsStatus.self, from: JSONSerialization.data(withJSONObject: view))
        }
        return IntervalsConnectResult(status: status, error: d?["error"] as? String, intervals: intervals)
    }

    func disconnectIntervals() async throws {
        _ = try await call("disconnectIntervals", [:])
    }

    func startPolarConnect(api: PolarAPI) async throws -> PolarConnectStart {
        let d = try await call("startPolarConnect", ["api": api.rawValue]) as? [String: Any]
        guard let text = d?["authorizeUrl"] as? String, let url = URL(string: text), url.scheme == "https",
              let attempt = d?["attempt"] as? String else { throw BackendError.badResponse }
        return PolarConnectStart(url: url, attempt: attempt, api: api)
    }

    func polarConnectResult(attempt: String) async throws -> PolarConnectResult {
        let d = try await call("polarConnectResult", ["attempt": attempt]) as? [String: Any]
        guard let status = d?["status"] as? String else { throw BackendError.badResponse }
        var polar: PolarStatus?
        if let view = d?["polar"] as? [String: Any] {
            polar = try? JSONDecoder().decode(PolarStatus.self, from: JSONSerialization.data(withJSONObject: view))
        }
        return PolarConnectResult(status: status, error: d?["error"] as? String, polar: polar)
    }

    func disconnectPolar() async throws {
        _ = try await call("disconnectPolar", [:])
    }

    func startConcept2Connect() async throws -> Concept2ConnectStart {
        let d = try await call("startConcept2Connect", [:]) as? [String: Any]
        guard let text = d?["authorizeUrl"] as? String, let url = URL(string: text), url.scheme == "https",
              let attempt = d?["attempt"] as? String else { throw BackendError.badResponse }
        return Concept2ConnectStart(url: url, attempt: attempt)
    }

    func concept2ConnectResult(attempt: String) async throws -> Concept2ConnectResult {
        let d = try await call("concept2ConnectResult", ["attempt": attempt]) as? [String: Any]
        guard let status = d?["status"] as? String else { throw BackendError.badResponse }
        var concept2: Concept2Status?
        if let view = d?["concept2"] as? [String: Any] {
            concept2 = try? JSONDecoder().decode(Concept2Status.self, from: JSONSerialization.data(withJSONObject: view))
        }
        return Concept2ConnectResult(status: status, error: d?["error"] as? String, concept2: concept2)
    }

    func disconnectConcept2() async throws {
        _ = try await call("disconnectConcept2", [:])
    }

    func startLyftaConnect() async throws -> LyftaConnectStart {
        let d = try await call("startLyftaConnect", [:]) as? [String: Any]
        guard let text = d?["authorizeUrl"] as? String, let url = URL(string: text), url.scheme == "https",
              let attempt = d?["attempt"] as? String else { throw BackendError.badResponse }
        return LyftaConnectStart(url: url, attempt: attempt)
    }

    func lyftaConnectResult(attempt: String) async throws -> LyftaConnectResult {
        let d = try await call("lyftaConnectResult", ["attempt": attempt]) as? [String: Any]
        guard let status = d?["status"] as? String else { throw BackendError.badResponse }
        var lyfta: LyftaStatus?
        if let view = d?["lyfta"] as? [String: Any] {
            lyfta = try? JSONDecoder().decode(LyftaStatus.self, from: JSONSerialization.data(withJSONObject: view))
        }
        return LyftaConnectResult(status: status, error: d?["error"] as? String, lyfta: lyfta)
    }

    func disconnectLyfta() async throws {
        _ = try await call("disconnectLyfta", [:])
    }

    func startWithingsConnect() async throws -> WithingsConnectStart {
        let d = try await call("startWithingsConnect", [:]) as? [String: Any]
        guard let text = d?["authorizeUrl"] as? String, let url = URL(string: text), url.scheme == "https",
              let attempt = d?["attempt"] as? String else { throw BackendError.badResponse }
        return WithingsConnectStart(url: url, attempt: attempt)
    }

    func withingsConnectResult(attempt: String) async throws -> WithingsConnectResult {
        let d = try await call("withingsConnectResult", ["attempt": attempt]) as? [String: Any]
        guard let status = d?["status"] as? String else { throw BackendError.badResponse }
        var withings: WithingsStatus?
        if let view = d?["withings"] as? [String: Any] {
            withings = try? JSONDecoder().decode(WithingsStatus.self, from: JSONSerialization.data(withJSONObject: view))
        }
        return WithingsConnectResult(status: status, error: d?["error"] as? String, withings: withings)
    }

    func disconnectWithings() async throws {
        _ = try await call("disconnectWithings", [:])
    }

    func startGoogleHealthConnect() async throws -> GoogleHealthConnectStart {
        let d = try await call("startGoogleHealthConnect", [:]) as? [String: Any]
        guard let text = d?["authorizeUrl"] as? String, let url = URL(string: text), url.scheme == "https",
              let attempt = d?["attempt"] as? String else { throw BackendError.badResponse }
        return GoogleHealthConnectStart(url: url, attempt: attempt)
    }

    func googleHealthConnectResult(attempt: String) async throws -> GoogleHealthConnectResult {
        let d = try await call("googleHealthConnectResult", ["attempt": attempt]) as? [String: Any]
        guard let status = d?["status"] as? String else { throw BackendError.badResponse }
        var view: GoogleHealthStatus?
        if let raw = d?["googleHealth"] as? [String: Any] {
            view = try? JSONDecoder().decode(GoogleHealthStatus.self, from: JSONSerialization.data(withJSONObject: raw))
        }
        return GoogleHealthConnectResult(status: status, error: d?["error"] as? String, googleHealth: view)
    }

    func disconnectGoogleHealth() async throws {
        _ = try await call("disconnectGoogleHealth", [:])
    }

    func connectAirthings(clientId: String, clientSecret: String) async throws -> AirthingsStatus {
        let d = try await call("connectAirthings", ["clientId": clientId, "clientSecret": clientSecret]) as? [String: Any]
        guard let raw = d?["airthings"] as? [String: Any] ?? d,
              let view = try? JSONDecoder().decode(AirthingsStatus.self, from: JSONSerialization.data(withJSONObject: raw)) else { throw BackendError.badResponse }
        return view
    }

    func disconnectAirthings() async throws {
        _ = try await call("disconnectAirthings", [:])
    }

    func startWahooConnect() async throws -> WahooConnectStart {
        let d = try await call("startWahooConnect", [:]) as? [String: Any]
        guard let text = d?["authorizeUrl"] as? String, let url = URL(string: text), url.scheme == "https",
              let attempt = d?["attempt"] as? String else { throw BackendError.badResponse }
        return WahooConnectStart(url: url, attempt: attempt)
    }

    func wahooConnectResult(attempt: String) async throws -> WahooConnectResult {
        let d = try await call("wahooConnectResult", ["attempt": attempt]) as? [String: Any]
        guard let status = d?["status"] as? String else { throw BackendError.badResponse }
        var wahoo: WahooStatus?
        if let view = d?["wahoo"] as? [String: Any] {
            wahoo = try? JSONDecoder().decode(WahooStatus.self, from: JSONSerialization.data(withJSONObject: view))
        }
        return WahooConnectResult(status: status, error: d?["error"] as? String, wahoo: wahoo)
    }

    func disconnectWahoo() async throws {
        _ = try await call("disconnectWahoo", [:])
    }

    func startSuuntoConnect() async throws -> SuuntoConnectStart {
        let d = try await call("startSuuntoConnect", [:]) as? [String: Any]
        guard let text = (d?["url"] as? String) ?? (d?["authorizeUrl"] as? String),
              let url = URL(string: text), url.scheme == "https",
              let attempt = d?["attempt"] as? String else { throw BackendError.badResponse }
        return SuuntoConnectStart(url: url, attempt: attempt)
    }

    func suuntoConnectResult(attempt: String) async throws -> SuuntoConnectResult {
        let d = try await call("suuntoConnectResult", ["attempt": attempt]) as? [String: Any]
        guard let status = d?["status"] as? String else { throw BackendError.badResponse }
        var suunto: SuuntoStatus?
        if let view = d?["suunto"] as? [String: Any] {
            suunto = try? JSONDecoder().decode(SuuntoStatus.self, from: JSONSerialization.data(withJSONObject: view))
        }
        return SuuntoConnectResult(status: status, error: d?["error"] as? String, suunto: suunto)
    }

    func disconnectSuunto() async throws {
        _ = try await call("disconnectSuunto", [:])
    }

    func startGarminImport() async throws -> GarminImportStart {
        let d = try await call("startGarminImport", [:]) as? [String: Any]
        guard let v = (d?["connVersion"] as? NSNumber)?.intValue, v >= 1 else { throw BackendError.badResponse }
        return GarminImportStart(connVersion: v)
    }

    func uploadGarminExportBatch(_ batch: GarminImportBatch) async throws {
        let encoder = JSONEncoder()
        var payload: [String: Any] = ["connVersion": batch.connVersion]
        if let workouts = batch.workouts {
            let encoded = try encoder.encode(workouts)
            payload["workouts"] = try JSONSerialization.jsonObject(with: encoded)
        }
        if let days = batch.days {
            let encoded = try encoder.encode(days)
            payload["days"] = try JSONSerialization.jsonObject(with: encoded)
        }
        if let ws = batch.windowStart, let we = batch.windowEnd {
            payload["window"] = ["start": ws, "end": we]
        }
        _ = try await call("uploadGarminExportBatch", payload)
    }

    func finishGarminImport(connVersion: Int, skippedFiles: Int) async throws -> GarminStatus {
        let d = try await call("finishGarminImport", ["connVersion": connVersion, "skippedFiles": skippedFiles]) as? [String: Any]
        guard let view = d?["garmin"] as? [String: Any] else { throw BackendError.badResponse }
        return try JSONDecoder().decode(GarminStatus.self, from: JSONSerialization.data(withJSONObject: view))
    }

    func disconnectGarmin() async throws {
        _ = try await call("disconnectGarmin", [:])
    }

    func stravaConnectStart() async throws -> StravaConnectStart {
        let d = try await call("stravaConnectStart", [:]) as? [String: Any]
        if d?["blocked"] as? String == "capacity_full" { return .capacityFull }
        guard let text = d?["url"] as? String, let url = URL(string: text), url.scheme == "https" else { throw BackendError.badResponse }
        return .url(url)
    }

    func setStravaSettings(_ settings: StravaStatus.Settings) async throws -> StravaStatus {
        let data = try await call("setStravaSettings", ["mode": settings.mode, "types": settings.types, "krokLine": settings.addsKrokLine])
        guard let data else { throw BackendError.badResponse }
        return try JSONDecoder().decode(StravaStatus.self, from: JSONSerialization.data(withJSONObject: data))
    }

    func disconnectStrava() async throws {
        _ = try await call("disconnectStrava", [:])
    }

    func stravaUpload(workoutId: String, connGen: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        try StravaUploadAnswer.parse(await call("stravaUpload", ["workoutId": workoutId, "connGen": connGen, "startHint": startHint, "fitGzip": fitGzip, "manual": manual, "again": again]))
    }

    func intervalsUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        try StravaUploadAnswer.parse(await call("intervalsUpload", ["workoutId": workoutId, "connVersion": connVersion, "startHint": startHint, "fitGzip": fitGzip, "manual": manual, "again": again]))
    }

    func setIntervalsSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        _ = try await call("setIntervalsSettings", ["mode": settings.mode, "types": settings.types])
    }

    func setIntervalsWellness(_ settings: IntervalsStatus.WellnessSettings) async throws {
        _ = try await call("setIntervalsWellness", ["restingHr": settings.restingHr, "hrv": settings.hrv, "spo2": settings.spo2])
    }

    func xertConnectStart() async throws -> XertConnectStart {
        guard let data = try await call("xertConnectStart", [:]) as? [String: Any],
              let urlStr = data["url"] as? String, let url = URL(string: urlStr), url.scheme == "https",
              let attempt = data["attempt"] as? String else {
            throw BackendError.badResponse
        }
        return XertConnectStart(url: url, attempt: attempt)
    }

    func xertConnectResult(attempt: String) async throws -> XertConnectResult {
        guard let data = try await call("xertConnectResult", ["attempt": attempt]) as? [String: Any],
              let outcome = data["outcome"] as? String else {
            throw BackendError.badResponse
        }
        return XertConnectResult(outcome: outcome)
    }

    func disconnectXert() async throws {
        _ = try await call("disconnectXert", [:])
    }

    func setXertSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        _ = try await call("setXertSettings", ["mode": settings.mode, "types": settings.types])
    }

    func xertUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        try StravaUploadAnswer.parse(await call("xertUpload", ["workoutId": workoutId, "connVersion": connVersion, "startHint": startHint, "fitGzip": fitGzip, "manual": manual, "again": again]))
    }

    func rwgpsConnectStart() async throws -> RideWithGPSConnectStart {
        guard let data = try await call("rwgpsConnectStart", [:]) as? [String: Any],
              let urlStr = data["url"] as? String, let url = URL(string: urlStr), url.scheme == "https",
              let attempt = data["attempt"] as? String else {
            throw BackendError.badResponse
        }
        return RideWithGPSConnectStart(url: url, attempt: attempt)
    }

    func rwgpsConnectResult(attempt: String) async throws -> RideWithGPSConnectResult {
        guard let data = try await call("rwgpsConnectResult", ["attempt": attempt]) as? [String: Any],
              let outcome = data["outcome"] as? String else {
            throw BackendError.badResponse
        }
        return RideWithGPSConnectResult(outcome: outcome)
    }

    func disconnectRwgps() async throws {
        _ = try await call("disconnectRwgps", [:])
    }

    func setRwgpsSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        _ = try await call("setRwgpsSettings", ["mode": settings.mode, "types": settings.types])
    }

    func rwgpsUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        try StravaUploadAnswer.parse(await call("rwgpsUpload", ["workoutId": workoutId, "connVersion": connVersion, "startHint": startHint, "fitGzip": fitGzip, "manual": manual, "again": again]))
    }

    func nolioConnectStart() async throws -> NolioConnectStart {
        guard let data = try await call("nolioConnectStart", [:]) as? [String: Any],
              let urlStr = data["url"] as? String, let url = URL(string: urlStr), url.scheme == "https",
              let attempt = data["attempt"] as? String else {
            throw BackendError.badResponse
        }
        return NolioConnectStart(url: url, attempt: attempt)
    }

    func nolioConnectResult(attempt: String) async throws -> NolioConnectResult {
        guard let data = try await call("nolioConnectResult", ["attempt": attempt]) as? [String: Any],
              let outcome = data["outcome"] as? String else {
            throw BackendError.badResponse
        }
        return NolioConnectResult(outcome: outcome)
    }

    func disconnectNolio() async throws {
        _ = try await call("disconnectNolio", [:])
    }

    func setNolioSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        _ = try await call("setNolioSettings", ["mode": settings.mode, "types": settings.types])
    }

    func nolioUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        try StravaUploadAnswer.parse(await call("nolioUpload", ["workoutId": workoutId, "connVersion": connVersion, "startHint": startHint, "fitGzip": fitGzip, "manual": manual, "again": again]))
    }

    func xhaleConnectStart() async throws -> TrainXhaleConnectStart {
        guard let data = try await call("xhaleConnectStart", [:]) as? [String: Any],
              let urlStr = data["url"] as? String, let url = URL(string: urlStr), url.scheme == "https",
              let attempt = data["attempt"] as? String else {
            throw BackendError.badResponse
        }
        return TrainXhaleConnectStart(url: url, attempt: attempt)
    }

    func xhaleConnectResult(attempt: String) async throws -> TrainXhaleConnectResult {
        guard let data = try await call("xhaleConnectResult", ["attempt": attempt]) as? [String: Any],
              let outcome = data["outcome"] as? String else {
            throw BackendError.badResponse
        }
        return TrainXhaleConnectResult(outcome: outcome)
    }

    func disconnectXhale() async throws {
        _ = try await call("disconnectXhale", [:])
    }

    func setXhaleSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        _ = try await call("setXhaleSettings", ["mode": settings.mode, "types": settings.types])
    }

    func xhaleUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        try StravaUploadAnswer.parse(await call("xhaleUpload", ["workoutId": workoutId, "connVersion": connVersion, "startHint": startHint, "fitGzip": fitGzip, "manual": manual, "again": again]))
    }

    func mmtConnectStart() async throws -> MapMyTracksConnectStart {
        guard let data = try await call("mmtConnectStart", [:]) as? [String: Any],
              let urlStr = data["url"] as? String, let url = URL(string: urlStr), url.scheme == "https",
              let attempt = data["attempt"] as? String else {
            throw BackendError.badResponse
        }
        return MapMyTracksConnectStart(url: url, attempt: attempt)
    }

    func mmtConnectResult(attempt: String) async throws -> MapMyTracksConnectResult {
        guard let data = try await call("mmtConnectResult", ["attempt": attempt]) as? [String: Any],
              let outcome = data["outcome"] as? String else {
            throw BackendError.badResponse
        }
        return MapMyTracksConnectResult(outcome: outcome)
    }

    func disconnectMmt() async throws {
        _ = try await call("disconnectMmt", [:])
    }

    func setMmtSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        _ = try await call("setMmtSettings", ["mode": settings.mode, "types": settings.types])
    }

    func mmtUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        try StravaUploadAnswer.parse(await call("mmtUpload", ["workoutId": workoutId, "connVersion": connVersion, "startHint": startHint, "fitGzip": fitGzip, "manual": manual, "again": again]))
    }

    func mmfConnectStart() async throws -> MapMyFitnessConnectStart {
        guard let data = try await call("mmfConnectStart", [:]) as? [String: Any],
              let urlStr = data["url"] as? String, let url = URL(string: urlStr), url.scheme == "https",
              let attempt = data["attempt"] as? String else {
            throw BackendError.badResponse
        }
        return MapMyFitnessConnectStart(url: url, attempt: attempt)
    }

    func mmfConnectResult(attempt: String) async throws -> MapMyFitnessConnectResult {
        guard let data = try await call("mmfConnectResult", ["attempt": attempt]) as? [String: Any],
              let outcome = data["outcome"] as? String else {
            throw BackendError.badResponse
        }
        return MapMyFitnessConnectResult(outcome: outcome)
    }

    func disconnectMmf() async throws {
        _ = try await call("disconnectMmf", [:])
    }

    func setMmfSettings(_ settings: IntervalsStatus.SendSettings) async throws {
        _ = try await call("setMmfSettings", ["mode": settings.mode, "types": settings.types])
    }

    func mmfUpload(workoutId: String, connVersion: Int, startHint: Int64, fitGzip: String, manual: Bool, again: Bool) async throws -> StravaUploadAnswer {
        try StravaUploadAnswer.parse(await call("mmfUpload", ["workoutId": workoutId, "connVersion": connVersion, "startHint": startHint, "fitGzip": fitGzip, "manual": manual, "again": again]))
    }

    private static func decodeFinalSurge(_ data: Any?) throws -> FinalSurgeStatus {
        guard let data else { throw BackendError.badResponse }
        return try JSONDecoder().decode(FinalSurgeStatus.self, from: JSONSerialization.data(withJSONObject: data))
    }

    func batchExists(batchId: String) async throws -> Bool {
        let data = try await call("batchExists", ["batchId": batchId])
        return (data as? [String: Any])?["exists"] as? Bool ?? false
    }

    func signOut() async {
        try? Auth.auth().signOut()
    }

    func hasAppleAccount() async -> Bool {
        Auth.auth().currentUser?.providerData.contains(where: { $0.providerID == "apple.com" }) ?? false
    }

    func linkAppleAccount(_ result: AppleSignInResult, allowExistingAccount: Bool, replacingFreshAccount freshUid: String?) async throws {
        _ = try await signIn()
        guard let user = Auth.auth().currentUser else { throw BackendError.notSignedIn }
        let credential = OAuthProvider.appleCredential(withIDToken: result.idToken, rawNonce: result.nonce, fullName: nil)
        if user.providerData.contains(where: { $0.providerID == "apple.com" }) {
            _ = try await user.reauthenticate(with: credential)
            return
        }
        // The throwaway install account; if the Apple ID already owns a KROK account, the app switches away from it.
        let installUid = user.uid
        do {
            _ = try await user.link(with: credential)
        } catch let error as NSError where error.domain == AuthErrorDomain && error.code == AuthErrorCode.credentialAlreadyInUse.rawValue {
            // The Apple Account already owns a KROK account. Switching to it is allowed only on the account page of
            // onboarding (`freshUid` is set), where the signed-in account is the anonymous one this onboarding just
            // created; or before onboarding, with an empty outbox. Never silently switch an active user's dataset.
            let updated = error.userInfo[AuthErrorUserInfoUpdatedCredentialKey] as? AuthCredential
            if freshUid != nil, user.isAnonymous {
                // Any anonymous account on the account page is this onboarding's: it holds only a copy of this phone's
                // data, which is uploaded again to the restored account. It is not matched by uid, because a retry
                // after a deletion that finished (or a sign-out that raced) signs in as a new anonymous account.
                // Delete it first (if that fails nothing has changed) and restore the account the Apple ID owns.
                await reportAccountRestored()
                _ = try await call("deleteAllData", [:])
                // The credential Firebase hands back is the one that can still be used; the original may be spent.
                _ = try await Auth.auth().signIn(with: updated ?? credential)
            } else {
                guard let updated else { throw AppleSignInError.accountConflict }
                let currentStatus = try await status()
                guard allowExistingAccount, user.isAnonymous, currentStatus.typesWithData == 0 else { throw AppleSignInError.accountConflict }
                await reportAccountRestored()
                _ = try await Auth.auth().signIn(with: updated)
            }
        }
        _ = try await Auth.auth().currentUser?.getIDToken(forcingRefresh: true)
        // Analytics: the account switched to names the install it came from, so the operator's own reinstalls are left
        // out of the install numbers. Best effort; sent from the restored account.
        if let current = Auth.auth().currentUser?.uid, current != installUid {
            _ = try? await call("recordProductEvent", ["name": "restore_completed", "previousInstall": installUid, "channel": BuildChannel.current])
        }
    }

    func signInReviewer(email: String, password: String) async throws {
        let result = try await Auth.auth().signIn(withEmail: email, password: password)
        // Only the dedicated, server-marked reviewer account may use this path; any other password account is signed out again.
        let token = try await result.user.getIDTokenResult(forcingRefresh: true)
        guard token.claims["krokReviewer"] as? Bool == true else {
            try? Auth.auth().signOut()
            throw BackendError.notReviewer
        }
    }

    func revokeAppleAuthorization(_ authorizationCode: String) async throws {
        try await Auth.auth().revokeToken(withAuthorizationCode: authorizationCode)
    }

    func upload(batchId: String, gz: Data, sha256: String, typeId: String) async throws {
        guard let uid = Auth.auth().currentUser?.uid else { throw BackendError.notSignedIn }
        guard let projectId = FirebaseApp.app()?.options.projectID else { throw BackendError.notConfigured }
        let storage = Storage.storage(url: "gs://\(projectId)-incoming")
        // Fail after a minute instead of Firebase's default ten, so a stalled upload shows up as a paused
        // sync (retried later, nothing lost) instead of a progress bar that never moves.
        storage.maxUploadRetryTime = 60
        let ref = storage.reference(withPath: "incoming/\(uid)/\(batchId).ndjson.gz")
        let meta = StorageMetadata()
        meta.contentType = "application/gzip"
        meta.customMetadata = ["schema": "1", "sha256": sha256]
        let attempts = UploadAttempts()
        let retried = attempts.begin(batchId)
        do {
            _ = try await SyncProbe.measure("network.storageUpload") { try await ref.putDataAsync(gz, metadata: meta) }
            attempts.finish(batchId)
        } catch let error as NSError where error.domain == StorageErrorDomain && error.code == StorageErrorCode.unauthorized.rawValue {
            // Storage rules only allow creating an object once, so "unauthorized" is either a retry of an
            // upload that already arrived (fine) or a real rejection (rules, App Check), which must not be
            // mistaken for success or the sync anchor would move past data the server never received.
            attempts.finish(batchId)
            switch try? await batchExists(batchId: batchId) {
            case .some(true): return
            case .some(false): throw error
            case .none:
                // The server could not be asked (offline, or an older server): only trust an interrupted retry.
                if retried { return }
                throw error
            }
        }
    }

    private func call(_ name: String, _ payload: [String: Any]) async throws -> Any? {
        _ = try await signIn()
        return try await SyncProbe.measure("network.callable." + name) { () async throws -> Any? in try await functions.httpsCallable(name).call(payload).data }
    }
}

private final class AppCheckFactory: NSObject, AppCheckProviderFactory {
    func createProvider(with app: FirebaseApp) -> AppCheckProvider? {
        #if targetEnvironment(simulator) || DEBUG
        return AppCheckDebugProvider(app: app)
        #else
        return AppAttestProvider(app: app)
        #endif
    }
}


final class FirebaseDiagnosticUploader: DiagnosticTransferReporting, @unchecked Sendable {
    let backend: FirebaseBackend
    let expectedUID: String
    private let lock = NSLock()
    private var totals: [String: Double] = [:]
    private let metrics = DiagnosticHTTPMetrics()
    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral; configuration.timeoutIntervalForRequest = 300
        return URLSession(configuration: configuration, delegate: metrics, delegateQueue: nil)
    }()
    deinit { session.finishTasksAndInvalidate() }
    init(backend: FirebaseBackend, expectedUID: String) { self.backend = backend; self.expectedUID = expectedUID }
    func upload(batchId: String, gz: Data, sha256: String, typeId: String) async throws {
        let receipt = try await backend.diagnosticUpload(gz: gz, sha256: sha256, expectedUID: expectedUID, session: session)
        lock.withLock { for (key, value) in receipt { totals[key, default: 0] += value }; totals["requests", default: 0] += 1 }
    }
    func transferSummary() -> String { lock.withLock { "Network transaction metrics: \(metrics.snapshot)\n" + "Isolated HTTPS/ingestion/readback: " + totals.sorted { $0.key < $1.key }.map { "\($0.key)=\(String(format: "%.3f", $0.value))" }.joined(separator: " · ") + "\nConnection/server durations can overlap and must not be summed as elapsed time. Storage SDK internals are not exposed by this HTTPS probe." } }
}
extension FirebaseBackend {
    func diagnosticUpload(gz: Data, sha256: String, expectedUID: String, session: URLSession) async throws -> [String: Double] {
        guard let user = Auth.auth().currentUser, user.uid == expectedUID, gz.count <= 5 * 1024 * 1024, let project = FirebaseApp.app()?.options.projectID else { throw BackendError.notSignedIn }
        let token = try await SyncProbe.measure("network.authToken") { try await user.getIDToken() }
        guard Auth.auth().currentUser?.uid == expectedUID else { throw BackendError.notSignedIn }
        let url = URL(string: "https://\(Self.region)-\(project).cloudfunctions.net/diagnosticProbe")!
        var request = URLRequest(url: url); request.httpMethod = "POST"; request.timeoutInterval = 300
        request.setValue("application/json", forHTTPHeaderField: "Content-Type"); request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        if let appToken = try? await AppCheck.appCheck().token(forcingRefresh: false) { request.setValue(appToken.token, forHTTPHeaderField: "X-Firebase-AppCheck") }
        let body = try JSONSerialization.data(withJSONObject: ["data": ["expectedUid": expectedUID, "gz": gz.base64EncodedString(), "sha256": sha256]])
        let (bytes, response) = try await SyncProbe.measure("network.isolatedHTTPS") { try await session.upload(for: request, from: body) }
        guard (response as? HTTPURLResponse)?.statusCode == 200, let result = try JSONSerialization.jsonObject(with: bytes) as? [String: Any], let receipt = (result["result"] ?? result["data"]) as? [String: Any], Auth.auth().currentUser?.uid == expectedUID,
            receipt["accountVerified"] as? Bool == true, receipt["sha256"] as? String == sha256, receipt["duplicateVerified"] as? Bool == true, let delta = receipt["maxDelta"] as? Double, delta <= 1e-9 else { throw BackendError.badResponse }
        var timings: [String: Double] = [:]
        for key in ["bytes", "records", "readbackRows", "parseMs", "ingestMs", "duplicateMs", "readbackMs", "totalMs"] { if let number = receipt[key] as? NSNumber { timings["server." + key] = number.doubleValue } }
        return timings
    }
}
