import BackgroundTasks
import HealthKit
import SwiftUI
import UIKit
import UserNotifications

/// App state and actions. Views stay dumb; everything testable lives here.
@MainActor
final class AppModel: ObservableObject {
    /// welcome → account (Apple sign-in, while the first sync already runs) → home.
    enum Phase { case welcome, account, home }

    @Published var showDiagnostics = false
    @Published var suiteRunning = false
    @Published var suiteReport: DiagnosticRunReport?
    @Published var suiteReports: [DiagnosticRunReport] = []
    private var suiteTask: Task<Void, Never>?
    private var captureNextSync = false
    @Published var phase: Phase
    /// Every change (a refresh, or a sheet's connect or disconnect) updates the connecting funnel (noteConnections).
    @Published var status: ServerStatus = .empty { didSet { noteConnections(seed: false) } }
    @Published var progress = SyncProgress(detailsDone: 0, detailsTotal: 0, isSyncing: false) {
        didSet {
            keepScreenAwakeDuringFirstSync()
            updateEstimate()
            if progress.historyComplete, !uploadFinished {
                uploadFinished = true
                defaults.set(true, forKey: Self.uploadFinishedKey)
            }
            if progress.limitedFrom != oldValue.limitedFrom { historyAccessChanged() }
        }
    }
    /// Rough time left for the first sync, in coarse steps (see `SyncEstimator`).
    @Published private(set) var estimate = SyncEstimate()
    private var estimator = SyncEstimator()
    @Published var errorMessage: String?
    @Published var busy = false
    @Published var appleAccountLinked = false
    private let appleSignIn = AppleSignIn()
    /// What the connect button is waiting for right now (shown under it), so a stall can be told apart.
    @Published var connectStage = ""
    /// Shown under the sync status when the last sync attempt failed; cleared by the next success.
    @Published var syncIssue: String?
    /// Checks that are running now (opening the app, pull to refresh, a background catch-up while the app is open); Home says "Checking…" while any runs.
    @Published private(set) var checksRunning = 0
    var isChecking: Bool { checksRunning > 0 }

    /// Result of the read-speed test (shown in a sheet); the sync is paused while it runs.
    @Published var benchmarkText = ""
    @Published var benchmarkRunning = false
    @Published var showBenchmark = false
    @Published private(set) var comparisonRunning = false
    @Published var benchmarkTitle = "Speed test"
    private var comparisonTask: Task<Void, Never>?
    private var comparisonStopReason: String?
    private var syncTask: Task<Void, Never>?

    let providers = AIProvider.all
    private let backend: Backend
    private let source: HealthSource
    private let engine: SyncEngine
    private let outbox: Outbox
    private let scope: SyncScope
    private let telemetry: Telemetry
    private let defaults: UserDefaults
    private let appVersion: String
    private let consent: ConsentStore
    private let stravaHealth: StravaHealth
    private let stravaStore: StravaPushStore
    /// Sends new workouts to Strava (set at the end of init; nil only while init runs).
    private(set) var stravaPush: StravaPush?
    private let intervalsStore: StravaPushStore
    /// The same queue for Intervals.icu (docs/integrations/plans/intervals-icu.md): its own store, settings and records.
    private(set) var intervalsPush: StravaPush?
    private let xertStore: StravaPushStore
    /// The same queue for Xert (docs/integrations/plans/xert.md).
    private(set) var xertPush: StravaPush?
    private let rwgpsStore: StravaPushStore
    /// The same queue for Ride with GPS (docs/integrations/plans/ride-with-gps.md).
    private(set) var rwgpsPush: StravaPush?
    private let nolioStore: StravaPushStore
    /// The same queue for Nolio (docs/integrations/plans/nolio.md).
    private(set) var nolioPush: StravaPush?
    private let xhaleStore: StravaPushStore
    /// The same queue for Train xHale (docs/integrations/plans/xhale.md).
    private(set) var xhalePush: StravaPush?
    private let mmtStore: StravaPushStore
    /// The same queue for Map My Tracks (docs/integrations/plans/map-my-tracks.md).
    private(set) var mmtPush: StravaPush?
    private let mmfStore: StravaPushStore
    /// The same queue for MapMyFitness (docs/integrations/plans/mapmyfitness.md).
    private(set) var mmfPush: StravaPush?
    /// Every destination's queue, in the order they run (the server checks each one against KROK's synced copy).
    private var pushes: [StravaPush] { [stravaPush, intervalsPush, xertPush, rwgpsPush, nolioPush, xhalePush, mmtPush, mmfPush].compactMap { $0 } }
    /// Data categories switched on (core is always on).
    @Published private(set) var enabledCategories: Set<String> = ["core"]
    private var started = false
    private var observing = false

    /// The version of the "Help us build a better KROK" screen this app shows (the server refuses a yes for an unknown one).
    /// The notice the app shows (Copy.Insights); 2026-12-09 adds rough workout areas. Must be listed on the server.
    static let insightsNoticeVersion = "2026-12-09"
    static let crashReportsOffKey = "crashReportsOff"
    static let pushTokenKey = "pushToken"
    static let deviceReportedKey = "deviceReportedAt"
    private static let uiTesting = ProcessInfo.processInfo.arguments.contains("-uiTesting")
    /// "Help us build a better KROK" is on screen.
    @Published var showInsightsAsk = false
    /// The notification pre-prompt is on screen.
    @Published var showNotificationsAsk = false
    @Published var showSettings = false
    /// "Message us" is open.
    @Published var showMessageUs = false
    /// The one-question card for top users ("What feature should we build next?") is on screen.
    @Published var showTopUserAsk = false
    /// "Share your full history" is on screen: Apple Health shares only the past 30 days (iOS 27), with the taps to change it.
    @Published var showHistoryAccess = false
    /// The explanation opened by itself once while the history is limited (Home keeps a line that opens it again).
    static let historyAccessShownKey = "historyAccessExplained"
    private var topUserAskedThisLaunch = false
    @Published private(set) var notificationPrefs = NotificationPrefs()
    @Published private(set) var notificationsAuthorized = false
    @Published private(set) var crashReportsOn = true
    private var insightsAskedThisLaunch = false
    private var lastScreen: String?
    /// The post-workout reminder reads Apple Health directly: off in UI tests, previews and benchmarks.
    var workoutRemindersEnabled = false
    static let healthConnectedKey = "healthConnected"
    /// App Review mode: signed in as the dedicated reviewer account; Apple Health is never read and nothing is uploaded.
    static let reviewDemoKey = "reviewDemo"
    @Published private(set) var isReviewDemo = false
    /// Set once Health is connected until Sign in with Apple is done (the app reopens on the account page).
    static let pendingAccountKey = "pendingAccount"
    /// The anonymous account created during onboarding; the only one Sign in with Apple may replace on a restore.
    static let onboardingUidKey = "onboardingUid"
    /// The account this phone's outbox (what was already uploaded) belongs to.
    static let syncedUidKey = "syncedUid"
    /// Set once the first upload has finished, so Home opens straight into its finished look.
    static let uploadFinishedKey = "uploadFinished"
    /// Assistants the person allowed, on this phone, to read their data (the in-app consent before connecting).
    static let aiConsentKey = "aiConsentProviders"

    /// True once the person tapped Allow on the consent screen for this assistant. Cleared by Disconnect, Log out,
    /// Delete All My Data and leaving review mode, so the consent is asked again before any new connection.
    func hasAIConsent(_ p: AIProvider) -> Bool {
        (defaults.stringArray(forKey: Self.aiConsentKey) ?? []).contains(p.id)
    }

    func recordAIConsent(_ p: AIProvider) {
        reportAction("setup_allow_\(p.id)")
        reportStarted(p.id)
        let ids = Set(defaults.stringArray(forKey: Self.aiConsentKey) ?? []).union([p.id])
        defaults.set(ids.sorted(), forKey: Self.aiConsentKey)
    }

    private func clearAIConsent(_ p: AIProvider? = nil) {
        guard let p else { defaults.removeObject(forKey: Self.aiConsentKey); return }
        let ids = (defaults.stringArray(forKey: Self.aiConsentKey) ?? []).filter { $0 != p.id }
        defaults.set(ids, forKey: Self.aiConsentKey)
    }

    /// The special edition (race medal) showing on Home, if any.
    var edition: SpecialEdition?
    /// The expected finish time the person entered for `edition`, in seconds.
    @Published private(set) var goalSeconds: Int?
    /// True from the moment the first upload has finished.
    @Published private(set) var uploadFinished: Bool
    /// The send started by the last `saveGoal` (tests wait for it).
    private(set) var goalSend: Task<Void, Never>?
    private var goals: RaceGoalStore { RaceGoalStore(defaults: defaults) }

    init(backend: Backend, source: HealthSource, outbox: Outbox, scope: SyncScope, telemetry: Telemetry, defaults: UserDefaults = .standard,
         stravaHealth: StravaHealth? = nil, stravaStore: StravaPushStore? = nil, intervalsStore: StravaPushStore? = nil, xertStore: StravaPushStore? = nil, rwgpsStore: StravaPushStore? = nil, nolioStore: StravaPushStore? = nil, xhaleStore: StravaPushStore? = nil, mmtStore: StravaPushStore? = nil, mmfStore: StravaPushStore? = nil) {
        self.backend = backend
        self.stravaHealth = stravaHealth ?? NoStravaHealth()
        self.stravaStore = stravaStore ?? MemoryStravaPushStore()
        self.intervalsStore = intervalsStore ?? MemoryStravaPushStore()
        self.xertStore = xertStore ?? MemoryStravaPushStore()
        self.rwgpsStore = rwgpsStore ?? MemoryStravaPushStore()
        self.nolioStore = nolioStore ?? MemoryStravaPushStore()
        self.xhaleStore = xhaleStore ?? MemoryStravaPushStore()
        self.mmtStore = mmtStore ?? MemoryStravaPushStore()
        self.mmfStore = mmfStore ?? MemoryStravaPushStore()
        self.source = source
        self.outbox = outbox
        self.scope = scope
        self.telemetry = telemetry
        self.defaults = defaults
        let edition = SpecialEdition.active()
        self.edition = edition
        goalSeconds = edition.flatMap { RaceGoalStore(defaults: defaults).goal(for: $0.id) }
        uploadFinished = defaults.bool(forKey: Self.uploadFinishedKey)
        requestedServices = Set(defaults.stringArray(forKey: Self.requestedServicesKey) ?? [])
        let copied = Set(defaults.stringArray(forKey: Self.copiedQuestionsKey) ?? [])
        copiedQuestions = copied
        askOrderCopied = copied
        let defaultCategories = Set(scope.categories.filter { $0.default == true }.map(\.id))
        let consent = ConsentStore(defaults: defaults, fallback: defaultCategories)
        // A choice saved by an older version may name groups that no longer exist (glucose, medications, symptoms...).
        let validCategories = Set(scope.categories.map(\.id))
        if consent.hasChoice { consent.set(consent.enabled.intersection(validCategories)) }
        self.consent = consent
        enabledCategories = consent.enabled
        var config = SyncEngine.Config()
        config.device = UIDevice.current.model
        config.appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0"
        appVersion = config.appVersion
        engine = SyncEngine(source: source, uploader: backend, outbox: outbox, scope: scope, config: config, telemetry: telemetry, categories: { consent.enabled })
        notificationPrefs = NotificationPrefs.load(defaults)
        let crashOn = !defaults.bool(forKey: Self.crashReportsOffKey)
        crashReportsOn = crashOn
        telemetry.setCrashReporting(crashOn)
        if !defaults.bool(forKey: Self.healthConnectedKey) {
            phase = .welcome
        } else {
            phase = defaults.bool(forKey: Self.pendingAccountKey) ? .account : .home
        }
        if defaults.bool(forKey: Self.reviewDemoKey) {
            isReviewDemo = true
            appleAccountLinked = true
            phase = .home
        }
        stravaPush = StravaPush(health: self.stravaHealth, backend: backend, store: self.stravaStore,
                                report: { [weak self] name, props in Task { @MainActor in self?.reportProductEvent(name, extra: props) } },
                                ask: { [weak self] type in
                                    await StravaNotice.ask(type: type)
                                    await self?.refreshStravaItems()
                                })
        intervalsPush = StravaPush(health: self.stravaHealth, backend: backend, store: self.intervalsStore, destination: .intervals(backend))
        xertPush = StravaPush(health: self.stravaHealth, backend: backend, store: self.xertStore, destination: .xert(backend))
        rwgpsPush = StravaPush(health: self.stravaHealth, backend: backend, store: self.rwgpsStore, destination: .rideWithGPS(backend))
        nolioPush = StravaPush(health: self.stravaHealth, backend: backend, store: self.nolioStore, destination: .nolio(backend))
        xhalePush = StravaPush(health: self.stravaHealth, backend: backend, store: self.xhaleStore, destination: .xhale(backend))
        mmtPush = StravaPush(health: self.stravaHealth, backend: backend, store: self.mmtStore, destination: .mmt(backend))
        mmfPush = StravaPush(health: self.stravaHealth, backend: backend, store: self.mmfStore, destination: .mmf(backend))
    }

    /// The first sync only makes progress while the phone is unlocked (HealthKit data is unreadable
    /// when it locks), so keep the screen on until the history is in. Normal syncs don't need this.
    private func keepScreenAwakeDuringFirstSync() {
        let firstSync = benchmarkRunning || (progress.isSyncing && !progress.historyComplete)
        if UIApplication.shared.isIdleTimerDisabled != firstSync { UIApplication.shared.isIdleTimerDisabled = firstSync }
    }

    private func updateEstimate() {
        estimator.record(progress, now: ProcessInfo.processInfo.systemUptime)
        if estimator.estimate != estimate { estimate = estimator.estimate }
    }

    /// Analytics is deliberately fail-open and never delays a product action. Events are queued on the phone and sent
    /// in order; one that cannot be sent now (offline, the app closes) is sent on a later open or sync.
    private func reportProductEvent(_ name: String, outcome: String? = nil, durationMs: Int? = nil, uploadedBatches: Int? = nil, pendingBatches: Int? = nil,
                                    extra: [String: String]? = nil, osMajor: Int? = nil) {
        productEvents.append(ProductEventPayload(id: UUID().uuidString.lowercased(), name: name, appVersion: appVersion, channel: BuildChannel.current,
                                                 outcome: outcome, durationMs: durationMs, uploadedBatches: uploadedBatches, pendingBatches: pendingBatches, createdAt: Date(),
                                                 extra: extra, osMajor: osMajor))
        flushProductEvents()
    }

    /// A button or switch was used: one name from the server's fixed list (analytics/contract.ts ACTIONS). Never what was typed.
    func reportAction(_ action: String) {
        reportProductEvent("action_tapped", extra: ["action": action])
    }

    /// When KROK last came to the foreground, to report how long it stayed open (coarse buckets only).
    private var foregroundSince: TimeInterval?

    nonisolated static func sessionLengthBucket(seconds: TimeInterval) -> String {
        seconds < 10 ? "under_10s" : seconds < 60 ? "10s_1m" : seconds < 300 ? "1m_5m" : "5m_plus"
    }

    /// The app went to the background: how long it was open (queued; sent on the next open if iOS stops the app first).
    func appBackgrounded() {
        guard let since = foregroundSince else { return }
        foregroundSince = nil
        reportProductEvent("app_backgrounded", extra: ["length": Self.sessionLengthBucket(seconds: ProcessInfo.processInfo.systemUptime - since)])
    }

    private var productEvents: ProductEventQueue { ProductEventQueue(defaults: defaults) }
    private var flushingProductEvents = false

    private func flushProductEvents() {
        guard !flushingProductEvents else { return }
        flushingProductEvents = true
        let backend = self.backend, queue = productEvents
        Task {
            defer { flushingProductEvents = false }
            while let event = queue.load().first {
                do {
                    try await backend.recordProductEvent(event, queuedMs: queue.queuedMs(event))
                    queue.remove(id: event.id)
                } catch {
                    queue.noteFailedAttempt(id: event.id)
                    return
                }
            }
        }
    }

    /// Saves the running totals (called when the app goes to the background).
    func flushStats() {
        Task { await engine.flushStats() }
    }

    // MARK: Onboarding

    func connectHealth() async {
        busy = true
        defer {
            busy = false
            connectStage = ""
        }
        // Which step failed, so a failure can be told apart (Health permission, sign-in, registration).
        var stage = "start"
        do {
            // Best effort and intentionally before Health permission: this measures permission-flow drop-off.
            reportProductEvent("health_connect_started")
            guard source.isAvailable else {
                errorMessage = "Apple Health isn't available on this device."
                return
            }
            // HealthKit never reveals which read permissions were granted; we proceed either way
            // and show "No readable Health data found" later if nothing arrives.
            // First connection: the default data groups are on (change them in Apple Health).
            let firstChoice = !consent.hasChoice
            consent.persist()
            enabledCategories = consent.enabled
            stage = "health-permission"
            // Only a stall is shown (progress is silent): if Apple Health neither shows its permission screen nor
            // answers, say what to do instead of spinning silently (seen on a real iPhone after many reinstalls).
            let hint = Task { @MainActor [weak self, delay = permissionHintDelay] in
                try await Task.sleep(for: delay)
                self?.connectStage = Self.permissionStallHint
            }
            defer { hint.cancel() }
            try await source.requestAuthorization(scope: scope, categories: consent.enabled)
            hint.cancel()
            connectStage = ""
            stage = "sign-in"
            let backend = self.backend
            let uid = try await Self.withTimeout(seconds: 25) { try await backend.signIn() }
            stage = "register"
            let tz = TimeZone.current.identifier
            try await Self.withTimeout(seconds: 25) { try await backend.registerDevice(timeZone: tz) }
            if firstChoice {
                let chosen = consent.enabled.sorted()
                try await Self.withTimeout(seconds: 25) { try await backend.setCategories(chosen) }
            }
            defaults.set(true, forKey: Self.healthConnectedKey)
            defaults.set(true, forKey: Self.pendingAccountKey)
            defaults.set(uid, forKey: Self.onboardingUidKey)
            defaults.set(uid, forKey: Self.syncedUidKey)
            telemetry.event("health_connected")
            reportProductEvent("health_connected")
            busy = false
            withMotion(Motion.smooth) { phase = .account }
            // The upload starts now, while the person is on the account page.
            start()
            // "Help us build a better KROK" and notifications are asked on Home, right after Sign in with Apple.
        } catch {
            let ns = error as NSError
            telemetry.nonFatal("connect.\(stage)", code: ns.code)
            // The step and error code carry no health data; they make a failure diagnosable from a screenshot.
            // HealthKit's own text names the problem (for example which data type it refused); it contains no health data.
            let detail = ns.domain == "com.apple.healthkit" ? " \(ns.localizedDescription)" : ""
            errorMessage = friendly(error) + "\n\n(\(stage): \(ns.domain) \(ns.code))\(detail)"
        }
    }

    /// How long to wait for Apple Health before showing `permissionStallHint` (tests shorten it).
    var permissionHintDelay: Duration = .seconds(12)
    static let permissionStallHint = "Apple Health isn't responding. If you don't see its permission screen, restart your iPhone, then open KROK and try again."

    private struct StepTimeout: LocalizedError {
        var errorDescription: String? { "This is taking too long. Check your connection and try again." }
    }

    /// Returns when `work` finishes or after `seconds`, whichever comes first (an unanswered system sheet is left behind
    /// rather than waited for; a task group would wait for it).
    private static func finishWithin(seconds: Double, _ work: @escaping @Sendable () async -> Void) async {
        let gate = OneShot()
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let finish: @Sendable () -> Void = { if gate.take() { continuation.resume() } }
            Task.detached {
                await work()
                finish()
            }
            Task.detached {
                try? await Task.sleep(for: .seconds(seconds))
                finish()
            }
        }
    }

    private final class OneShot: @unchecked Sendable {
        private let lock = NSLock()
        private var taken = false
        func take() -> Bool { lock.withLock { defer { taken = true }; return !taken } }
    }

    /// Fails instead of waiting forever when a network step stalls.
    private static func withTimeout<T: Sendable>(seconds: Double, _ body: @escaping @Sendable () async throws -> T) async throws -> T {
        try await withThrowingTaskGroup(of: T.self) { group in
            group.addTask { try await body() }
            group.addTask {
                try await Task.sleep(for: .seconds(seconds))
                throw StepTimeout()
            }
            defer { group.cancelAll() }
            return try await group.next()!
        }
    }

    // MARK: Lifecycle

    /// Called on launch (when already onboarded) and whenever the app becomes active.
    func start() {
        reportProductEvent("app_opened")
        if foregroundSince == nil { foregroundSince = ProcessInfo.processInfo.systemUptime }
        guard phase != .welcome, !benchmarkRunning else { return }
        if isReviewDemo { Task { await refreshReviewDemo() }; return }
        reportDeviceFactsIfDue()
        if notificationPrefs.asked, !Self.uiTesting { Task { await refreshNotificationAuthorization() } }
        Task { await engine.onProgress { p in Task { @MainActor in self.progress = p } } }
        startObservers()
        syncTask = Task {
            // Counted from the start (the permission sheet for new types can come first), so Home shows the check at once.
            checksRunning += 1
            defer { checksRunning -= 1 }
            await requestNewTypes()
            await syncNow(trigger: "open")
        }
        Task { await sendGoalIfPending() }
        // Coming back to KROK (not only a fresh start) is when people are asked: most never fully close the app.
        if phase == .home { Task { await refreshPrompts() } }
    }

    /// Re-reads what the server offers and shows at most one card ("Help us build a better KROK" first, then notifications).
    func refreshPrompts() async {
        await refreshStatus()
        considerPrompts()
    }

    /// In the foreground only (iOS shows the sheet then): types an update added are asked for once, before the sync reads them.
    private func requestNewTypes() async {
        let (source, scope, categories) = (self.source, self.scope, consent.enabled)
        await Self.finishWithin(seconds: 60) { await source.requestNewTypes(scope: scope, categories: categories) }
    }

    /// Saves the expected finish time (kept on the phone, and sent to the server so the person's AI can use it).
    func saveGoal(seconds: Int) {
        guard let edition, SpecialEdition.secondsRange.contains(seconds) else { return }
        goals.save(seconds, for: edition.id)
        goalSeconds = seconds
        goalSend = Task { await sendGoalIfPending() }
    }

    /// Sends the goal if the server does not have it yet; a failure leaves it to the next app start.
    func sendGoalIfPending() async {
        guard let edition, goals.isPending(edition.id), let seconds = goals.goal(for: edition.id) else { return }
        do {
            try await backend.setRaceGoal(raceId: edition.id, raceName: edition.raceName, raceDate: edition.raceDate, goalSeconds: seconds)
            // Changed again while sending: the newer value is still pending.
            if goals.goal(for: edition.id) == seconds { goals.markSent(edition.id) }
        } catch {
            telemetry.nonFatal("goal.send", code: (error as NSError).code)
        }
    }

    /// Pauses the sync (it resumes where it left off), measures HealthKit read speed, then resumes.
    func runSpeedTest() {
        guard !benchmarkRunning else { return }
        benchmarkRunning = true
        benchmarkTitle = "Speed test"
        benchmarkText = "Pausing sync…"
        showBenchmark = true
        UIApplication.shared.isIdleTimerDisabled = true
        Task {
            syncTask?.cancel()
            await syncTask?.value
            syncTask = nil
            await source.benchmark { text in Task { @MainActor in self.benchmarkText = text } }
            benchmarkRunning = false
        }
    }

    /// Full initial-sync comparison, with private temporary outboxes and a local destination.
    func runSyncComparison() {
        guard !benchmarkRunning, Theme.isInternalBuild else { return }
        benchmarkRunning = true
        comparisonRunning = true
        comparisonStopReason = nil
        benchmarkTitle = "Compare initial sync"
        benchmarkText = "Pausing normal sync…\nThis reads your history six times (1, 2 and 4 daily reads, twice each). It can take 20–40 minutes, plus cooling. Keep KROK open. Your synced data is retained; nothing is sent to the server."
        showBenchmark = true
        UIApplication.shared.isIdleTimerDisabled = true
        let chosen = enabledCategories
        comparisonTask = Task {
            syncTask?.cancel()
            await syncTask?.value
            syncTask = nil
            do {
                try await engine.pauseForDiagnostic()
                try Task.checkCancellation()
                let scope = self.scope
                let result = try await PhoneSyncComparison.run(scope: scope, categories: chosen,
                    sourceFactory: { HealthKitSource(scope: scope) },
                    onUpdate: { text in Task { @MainActor in
                        if self.comparisonRunning && self.comparisonStopReason == nil { self.benchmarkText = text }
                    } })
                benchmarkText = result.report
            } catch is CancellationError {
                benchmarkText += "\nStopped: \(comparisonStopReason ?? "cancelled"). Partial runs are not a valid full comparison. Temporary batches are removed."
            } catch is PhoneSyncComparison.TooHot {
                benchmarkText += "\nStopped: the phone needs to cool. Retry later; unfinished runs are not included as successful."
            } catch is PhoneSyncComparison.ConditionsChanged {
                benchmarkText += "\nStopped: Low Power Mode changed during the test. Retry with consistent settings."
            } catch {
                // Error codes only: avoid accidentally exporting private values in an error description.
                let ns = error as NSError
                benchmarkText += "\nTest failed (\(ns.domain) \(ns.code)). Temporary test data is removed; normal synced data is retained."
            }
            // Suppress queued progress updates before yielding to the normal engine.
            comparisonRunning = false
            await engine.resumeAfterDiagnostic()
            benchmarkRunning = false
            comparisonTask = nil
            UIApplication.shared.isIdleTimerDisabled = false
        }
    }

    func stopSyncComparison(reason: String = "stopped by you") {
        guard comparisonRunning else { return }
        comparisonStopReason = reason
        benchmarkText += "\nStopping… waiting for active reads to finish."
        comparisonTask?.cancel()
    }

    /// Closing the results resumes the sync.
    func finishSpeedTest() {
        UIApplication.shared.isIdleTimerDisabled = false
        showBenchmark = false
        guard !benchmarkRunning else { return }
        start()
    }

    /// Registers the HealthKit observers that let iOS wake the app for new data. Must also run when
    /// iOS relaunches the app in the background (before any screen appears), so the app calls it
    /// at launch, not only when a scene becomes active.
    func startObservers() {
        guard phase != .welcome, !isReviewDemo, !observing else { return }
        observing = true
        let engine = self.engine
        let reminders = workoutRemindersEnabled
        let pushes = self.pushes
        source.observeWorkouts { done in
            Task {
                try? await engine.runWorkoutChanges(deadline: Date().addingTimeInterval(20))
                // After the sync, so the server already has the workout it checks the file against.
                for push in pushes { await push.run(deadline: Date().addingTimeInterval(15)) }
                if reminders {
                    await WorkoutReminder.check(store: HKHealthStore(), defaults: .standard, assistant: UserDefaults.standard.string(forKey: WorkoutReminder.assistantKey))
                }
                done()
            }
        }
        observeOtherData()
        if stravaStore.load().config != nil || intervalsStore.load().config != nil || xhaleStore.load().config != nil || mmtStore.load().config != nil || mmfStore.load().config != nil { observeStravaRoutes() }
        // Apple Health can be read again once the phone is unlocked: catch up on a workout that ended while it was locked.
        NotificationCenter.default.addObserver(forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main) { _ in
            Task {
                try? await engine.runWorkoutChanges(deadline: Date().addingTimeInterval(20))
                for push in pushes { await push.run(deadline: Date().addingTimeInterval(15)) }
            }
        }
    }

    /// Background wake-ups for heart rate, steps and the extra data groups that are switched on (also after one is switched on).
    private func observeOtherData() {
        let engine = self.engine
        source.observeOtherData(categories: consent.enabled) { done in
            Task {
                try? await engine.runWorkoutChanges(deadline: Date().addingTimeInterval(20))
                done()
            }
        }
    }

    /// An existing install that never made a choice gets the default data groups the first time it runs this version.
    private func applyDefaultCategoriesIfNeeded() async {
        guard !consent.hasChoice else { return }
        consent.persist()
        enabledCategories = consent.enabled
        let chosen = consent.enabled
        do {
            try await source.requestAuthorization(scope: scope, categories: chosen)
            try await backend.setCategories(chosen.sorted())
            for id in chosen where id != "core" { try await engine.categoryEnabled(id) }
            observeOtherData()
        } catch {
            // Try again next time: forget the stored choice so the defaults are applied again.
            defaults.removeObject(forKey: ConsentStore.key)
        }
    }

    /// Pull down to refresh: starts a check if none is running and keeps the spinner until it finishes, so the screen
    /// shows the result ("Checked just now"). The wait is capped, so the spinner never hangs for the minutes a large
    /// sync can take: after that the check carries on and Home keeps saying "Checking…". During the first sync the
    /// spinner only blinks (that sync has its own status).
    func pullToRefresh() async {
        pulling = true
        defer { pulling = false }
        if !isChecking && !progress.isSyncing {
            syncTask = Task { await syncNow(trigger: "pull") }
        }
        let started = Date()
        let cap: TimeInterval = max(pullMinWait, progress.historyComplete ? Self.refreshWaitCap : 1)
        try? await Task.sleep(for: .seconds(pullMinWait))
        while isChecking, Date().timeIntervalSince(started) < cap {
            try? await Task.sleep(for: .milliseconds(250))
        }
    }

    /// The shortest a pull to refresh waits; UI screenshots hold it longer so the status-line spinner can be captured.
    var pullMinWait: TimeInterval = 1
    /// A pull to refresh is waiting (the new Home shows it on the status line instead of a spinner under it).
    @Published private(set) var pulling = false

    /// The longest a pull to refresh waits for the check to finish.
    static let refreshWaitCap: TimeInterval = 10

    /// Signs in and checks the account is the one this phone's outbox belongs to. If the account changed (for example the
    /// old one was deleted on the server and the app fell back to a new anonymous one), what was "already uploaded" went to
    /// the old account: register the new one and start the first sync over. Returns true when that happened.
    @discardableResult
    func ensureCurrentAccount() async throws -> Bool {
        let uid = try await backend.signIn()
        defer { defaults.set(uid, forKey: Self.syncedUidKey) }
        guard let known = defaults.string(forKey: Self.syncedUidKey), known != uid else { return false }
        try await startOverOnRestoredAccount()
        return true
    }

    /// trigger: what started it ("open", "pull", "background", "category" or "other"), reported with the sync's outcome.
    func syncNow(trigger: String = "other") async {
        guard !benchmarkRunning else { return }
        if isReviewDemo { await refreshReviewDemo(); return }
        guard captureNextSync else { await performSyncNow(trigger: trigger); return }
        captureNextSync = false
        let passive = SyncProbeRecorder(), sampling = Task { @MainActor in
            while !Task.isCancelled { try? Task.checkCancellation(); passive.sampleDevice(); do { try await Task.sleep(for: .seconds(2)) } catch { break } }
        }
        let result = await SyncProbe.$recorder.withValue(passive) { await performSyncNow(trigger: trigger) }
        sampling.cancel(); await sampling.value
        let finished = result == "complete"
        var report = DiagnosticRunReport(); report.preset = "Actual normal sync"; report.status = finished ? "complete" : result == "paused" ? "paused" : "incomplete"
        report.configuration["engineOutcome"] = result
        report.text = "Actual normal sync (real uploads), including account/configuration checks and engine retries. Engine outcome: \(result). Timings only; no diagnostic accuracy comparison.\n" + passive.summary()
        report.cases = [DiagnosticCaseReport(name: "normal-sync", transfer: "production real", elapsed: passive.snapshot().elapsed, records: 0, complete: finished, verdict: "Timing only; engine outcome: \(result)", snapshot: passive.snapshot(compact: true), kind: finished ? "normalSync" : "incomplete")]
        try? DiagnosticReportStore().save(report); reloadDiagnosticReports()
    }

    /// Returns how the sync ended so a recording can say so ("complete" only when the engine finished).
    @discardableResult
    private func performSyncNow(trigger: String) async -> String {
        guard !benchmarkRunning else { return "skipped (a diagnostic was running)" }
        checksRunning += 1
        defer { checksRunning -= 1 }
        let syncStarted = ProcessInfo.processInfo.systemUptime
        do {
            try await ensureCurrentAccount()
            appleAccountLinked = await backend.hasAppleAccount()
            if !started {
                started = true
                try await backend.registerDevice(timeZone: TimeZone.current.identifier)
            }
            await refreshStatus()
            await applyDefaultCategoriesIfNeeded()
            // A background wake-up may be using the engine for a moment; wait for it instead of skipping the sync.
            // Only this sync's uploads are reported with its outcome (background runs report nothing).
            _ = await engine.takeUploadCounts()
            var outcome = try await engine.run()
            var waits = 0
            while outcome == .alreadyRunning && waits < 6 {
                waits += 1
                try await Task.sleep(for: .seconds(5))
                outcome = try await engine.run()
            }
            await refreshStatus()
            syncIssue = nil
            let duration = Int(max(0, (ProcessInfo.processInfo.systemUptime - syncStarted) * 1_000))
            let uploads = await engine.takeUploadCounts()
            reportProductEvent("sync_finished", outcome: "success", durationMs: min(duration, 3_600_000), uploadedBatches: uploads.uploaded, pendingBatches: uploads.pending,
                               extra: ["trigger": trigger])
            scheduleBackgroundSyncIfNeeded()
            Task { await self.runStravaPush() }
            switch outcome {
            case .finished: return "complete"
            case .outOfTime: return "incomplete (ran out of time; it continues on the next sync)"
            case .alreadyRunning: return "incomplete (the engine stayed busy; this sync did not run)"
            }
        } catch is CancellationError {
            return "paused"
        } catch {
            scheduleBackgroundSyncIfNeeded()
            telemetry.nonFatal("sync", code: (error as NSError).code)
            let offline = (error as NSError).domain == NSURLErrorDomain
            syncIssue = offline
                ? "You're offline. KROK will sync again when you're connected."
                : "Sync paused. Pull down to try again."
            let duration = Int(max(0, (ProcessInfo.processInfo.systemUptime - syncStarted) * 1_000))
            let uploads = await engine.takeUploadCounts()
            reportProductEvent("sync_finished", outcome: offline ? "offline" : "error", durationMs: min(duration, 3_600_000), uploadedBatches: uploads.uploaded, pendingBatches: uploads.pending,
                               extra: offline ? ["trigger": trigger] : ["trigger": trigger, "errorKind": Self.syncErrorKind(error, healthReadable: UIApplication.shared.isProtectedDataAvailable)])
            return "incomplete (\(offline ? "offline" : "error \((error as NSError).domain) \((error as NSError).code)"))"
        }
    }

    /// Why a sync failed, as one of the server's fixed reasons (never the error text). "health_locked": iOS ran the sync while
    /// the phone was locked, when Apple Health cannot be read; it is retried once the phone is unlocked.
    nonisolated static func syncErrorKind(_ error: Error, healthReadable: Bool) -> String {
        let e = error as NSError
        if e.domain == HKErrorDomain {
            if e.code == HKError.Code.errorDatabaseInaccessible.rawValue { return "health_locked" }
            if e.code == HKError.Code.errorAuthorizationDenied.rawValue || e.code == HKError.Code.errorAuthorizationNotDetermined.rawValue { return "health_denied" }
        }
        if !healthReadable { return "health_locked" }
        if e.domain == NSURLErrorDomain { return "network" }
        if error is BackendError { return (error as? BackendError) == .notSignedIn ? "auth" : "server" }
        let domain = e.domain.lowercased()
        if domain.contains("functions") { return "server" }
        if domain.contains("storage") || domain.contains("upload") { return "upload" }
        if domain.contains("auth") { return "auth" }
        return "other"
    }

    /// While workout details are still uploading, ask iOS for background time to continue. (HealthKit
    /// data is only readable while the phone is unlocked, so this helps only when iOS runs it then.)
    /// Asks iOS for an occasional background refresh even when everything is in (it decides when; roughly every few hours at best).
    func scheduleBackgroundRefresh() {
        // Submitting a request for a task nobody registered a handler for crashes (UI tests, previews).
        guard phase != .welcome, !isReviewDemo, BackgroundTaskRegistry.shared.refreshRegistered else { return }
        let request = BGAppRefreshTaskRequest(identifier: AppModel.refreshTaskId)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 60 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    static let refreshTaskId = "app.healthsync.refresh"

    private lazy var watchScheduling = WatchScheduling(backend: backend)

    /// Puts queued planned workouts on the Apple Watch (or takes them off). While KROK is on screen iOS may ask once for
    /// permission to schedule workouts; in the background a missing permission is reported and asked for on the next open.
    func runWatchQueue() async {
        guard phase != .welcome, !isReviewDemo else { return }
        await watchScheduling.run(interactive: UIApplication.shared.applicationState == .active)
    }

    /// Whether iOS lets KROK put workouts on the Watch (Connections row and the Apple Watch screen).
    @Published private(set) var watchPermission: WatchPermission = .unknown
    /// UI tests only: a simulator can't give the permission, so a test sets the answer it wants.
    var watchPermissionForTesting: WatchPermission?
    /// Workouts the assistant queued that the phone hasn't put on the Watch yet (0 while the feature is off for this account).
    var watchWaiting: Int { status.watch?.offered == true ? (status.watch?.pending ?? 0) : 0 }

    func refreshWatchPermission() async {
        if let forced = watchPermissionForTesting { watchPermission = forced; return }
        watchPermission = await WatchScheduling.permission()
    }

    /// The Allow button on the Apple Watch screen: Apple's one-time prompt, shown now so the first workout doesn't wait for it.
    func allowWatch() async {
        reportStarted("apple_watch")
        if watchPermissionForTesting != nil { watchPermission = .allowed; return }
        watchPermission = await WatchScheduling.requestPermission()
        if watchPermission == .allowed { await runWatchQueue() }
    }

    /// A silent push from the server: something is waiting for the Watch.
    func watchWake() async {
        await runWatchQueue()
    }

    /// What a background refresh does: the same quick catch-up as a wake for new data.
    func runBackgroundRefresh() async {
        guard !benchmarkRunning, !isReviewDemo else { return }
        scheduleBackgroundRefresh()
        if status.watch?.offered == true { await runWatchQueue() }
        try? await engine.runWorkoutChanges(deadline: Date().addingTimeInterval(25))
        for push in pushes { await push.run(deadline: Date().addingTimeInterval(15)) }
    }

    func scheduleBackgroundSyncIfNeeded() {
        scheduleBackgroundRefresh()
        guard phase != .welcome, !isReviewDemo, !progress.historyComplete else { return }
        let request = BGProcessingTaskRequest(identifier: AppModel.backgroundTaskId)
        request.requiresNetworkConnectivity = true
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    static let backgroundTaskId = "app.healthsync.sync"

    func refreshStatus() async {
        guard let s = try? await backend.status() else { return }
        // The permission first, so the Watch row never looks off for a moment (that would count as a new connection).
        if s.watch?.offered == true { await refreshWatchPermission() }
        status = s
        statusLoaded = true
        // Planned workouts the assistant asked to put on the Apple Watch (only while the feature is on for this account).
        if let watch = s.watch, watch.offered, watch.pending > 0 {
            Task { await self.runWatchQueue() }
        }
        await applyStravaStatus()
        await applyIntervalsStatus()
        await applyXertStatus()
        await applyRwgpsStatus()
        await applyNolioStatus()
        await applyXhaleStatus()
        await applyMmtStatus()
        await applyMmfStatus()
        noteConnections(seed: true)
        // The workout reminder runs in background wake-ups without the model: it reads which assistant to name from here.
        let names = AIProvider.known.filter { s.setUp[$0.id] == true }.map(\.name)
        defaults.set(names.count == 1 ? names[0] : (names.isEmpty ? nil : "your AI"), forKey: WorkoutReminder.assistantKey)
        // After a reinstall the phone has no choice yet: adopt what the server already holds.
        if !consent.hasChoice, let remote = s.categories {
            consent.set(Set(remote).intersection(Set(scope.categories.map(\.id))))
            enabledCategories = consent.enabled
        }
    }

    // MARK: Data categories

    /// Categories offered in Settings (everything in the coverage file except the always-on core group).
    var optionalCategories: [CoverageCategory] { scope.categories.filter { $0.id != "core" } }

    func isEnabled(_ id: String) -> Bool { enabledCategories.contains(id) }

    /// Switches a data category on (asks Apple Health for access to its types) or off (its data is deleted on the server).
    func setCategory(_ id: String, on: Bool) async {
        guard id != "core", isEnabled(id) != on else { return }
        busy = true
        defer { busy = false }
        var next = consent.enabled
        do {
            if on {
                next.insert(id)
                try await source.requestAuthorization(scope: scope, categories: next)
            } else {
                next.remove(id)
            }
            // The server first: a failed call leaves the choice unchanged instead of syncing data it would reject.
            try await backend.setCategories(next.sorted())
            consent.set(next)
            enabledCategories = consent.enabled
            if on { try await engine.categoryEnabled(id) } else { try await engine.categoryDisabled(id) }
            telemetry.event(on ? "category_on" : "category_off", ["category": id])
            await refreshStatus()
            if on {
                observeOtherData()
                syncTask?.cancel()
                syncTask = Task { await syncNow(trigger: "category") }
            }
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Providers

    func isSetUp(_ p: AIProvider) -> Bool { status.setUp[p.id] == true }

    /// Polls until the assistant has used KROK at least once.
    func waitUntilSetUp(_ p: AIProvider) async {
        await backend.awaitingSetUp(provider: p.id)
        while !Task.isCancelled && !isSetUp(p) {
            try? await Task.sleep(for: .seconds(3))
            await refreshStatus()
        }
        if isSetUp(p) { telemetry.event("provider_set_up", ["provider": p.id]) }
    }

    func disconnect(_ p: AIProvider) async {
        reportAction("setup_disconnect_\(p.id)")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnect(provider: p.id)
            Keychain.set(nil, for: "link.\(p.id)")
            clearAIConsent(p)
            telemetry.event("provider_disconnected", ["provider": p.id])
            await refreshStatus()
        } catch {
            errorMessage = friendly(error)
        }
    }

    func deleteAllData() async {
        busy = true
        defer { busy = false }
        do {
            if await backend.hasAppleAccount() {
                let identity = try await appleSignIn.authorize()
                try await backend.linkAppleAccount(identity, allowExistingAccount: false, replacingFreshAccount: nil)
                try await backend.revokeAppleAuthorization(identity.authorizationCode)
            }
            try await backend.deleteAllData()
            telemetry.event("data_deleted")
            clearLocalChoices()
            Keychain.removeAll()
            outbox.reset()
            outbox.deleteSavedProgress()
            await engine.resetStats()
            estimator = SyncEstimator()
            estimate = SyncEstimate()
            progress = SyncProgress(detailsDone: 0, detailsTotal: 0, isSyncing: false)
            await backend.signOut()
            defaults.removeObject(forKey: Self.healthConnectedKey)
            defaults.removeObject(forKey: Self.pendingAccountKey)
            defaults.removeObject(forKey: Self.onboardingUidKey)
            defaults.removeObject(forKey: Self.syncedUidKey)
            defaults.removeObject(forKey: Self.uploadFinishedKey)
            defaults.removeObject(forKey: Self.aiConsentKey)
            goals.clear(editions: SpecialEdition.all)
            goalSeconds = nil
            uploadFinished = false
            status = .empty
            forgetStrava()
            appleAccountLinked = false
            started = false
            // Clear `busy` before the screen changes: the new welcome screen must never render (or
            // miss an update to) a stale spinner with a disabled button.
            busy = false
            withMotion(Motion.smooth) { phase = .welcome }
        } catch {
            errorMessage = friendly(error)
        }
    }

    /// Signs out of this phone and returns to the welcome page. Nothing is deleted on the server: the account, its data
    /// and the assistants' connections stay, and signing in with the same Apple Account during onboarding restores them.
    func logOut() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        await stopSync(waitingAtMost: 20)
        telemetry.event("signed_out")
        // Keep this account's sync progress: signing back in to it then only syncs what is new.
        if let account = try? await backend.signIn() { outbox.saveProgress(account: account) }
        // This phone stops receiving the account's notifications.
        if notificationPrefs.asked { try? await backend.setPushSettings(token: nil, clearToken: true, sync: false, workout: false, news: false) }
        clearLocalChoices()
        Keychain.removeAll()
        outbox.reset()
        await engine.resetStats()
        estimator = SyncEstimator()
        estimate = SyncEstimate()
        progress = SyncProgress(detailsDone: 0, detailsTotal: 0, isSyncing: false)
        await backend.signOut()
        defaults.removeObject(forKey: Self.healthConnectedKey)
        defaults.removeObject(forKey: Self.pendingAccountKey)
        defaults.removeObject(forKey: Self.onboardingUidKey)
        defaults.removeObject(forKey: Self.syncedUidKey)
        defaults.removeObject(forKey: Self.uploadFinishedKey)
        defaults.removeObject(forKey: Self.aiConsentKey)
        goals.clear(editions: SpecialEdition.all)
        goalSeconds = nil
        uploadFinished = false
        status = .empty
        forgetStrava()
        appleAccountLinked = false
        started = false
        busy = false
        withMotion(Motion.smooth) { phase = .welcome }
    }

    // MARK: Connections screen and new home (docs/integrations/connections-hub.md)

    static let requestedServicesKey = "requestedServices"
    @Published var showConnections = false
    /// Services this phone tapped "Request" on: the button stays "Requested", and one person's taps are counted once.
    @Published private(set) var requestedServices: Set<String> = []

    /// The server's switch for the new Home and the Connections screen; off (or an older server): Home stays as before.
    /// The server's first answer has arrived. Until then Home shows the new layout (never the old one for a second first,
    /// owner, 19 Dec 2026): the server has had Connections on for everyone since 15 Dec.
    @Published private(set) var statusLoaded = false
    var connectionsOffered: Bool { status.connections?.offered == true || !statusLoaded }
    /// On-device workout file export (FIT/GPX/CSV) and write-only iOS Calendar.
    var exportOffered: Bool { status.export?.offered == true }

    func recentWorkoutsForExport(days: Int = 30) async -> [StravaWorkout] {
        let cutoff = Date().addingTimeInterval(-Double(days) * 86_400)
        let list = (try? await stravaHealth.workouts(endedAfter: cutoff)) ?? []
        return list.sorted { $0.startMs > $1.startMs }
    }

    /// Whether the workout has a GPS route in Apple Health. nil: couldn't tell (the format stays open).
    func workoutHasRoute(_ workout: StravaWorkout) async -> Bool? {
        try? await stravaHealth.hasRoute(workout.id)
    }

    func exportWorkoutFile(_ workout: StravaWorkout, format: ExportFormat, trimRadius: RouteTrimRadius) async throws -> ExportedFile {
        try await WorkoutExporter.export(workout: workout, format: format, trimRadius: trimRadius, health: stravaHealth)
    }

    func exportWorkoutToCalendar(_ workout: StravaWorkout) async throws -> CalendarExportResult {
        try await CalendarExporter.export(workout: workout)
    }

    func requestService(_ service: Service) {
        guard !requestedServices.contains(service.id) else { return }
        // One row for an app that goes both ways: the tap counts for both ways (the server counts each).
        for s in [service, ServiceCatalog.twin(of: service)].compactMap({ $0 }) where !requestedServices.contains(s.id) {
            requestedServices.insert(s.id)
            reportAction(s.requestAction)
        }
        defaults.set(requestedServices.sorted(), forKey: Self.requestedServicesKey)
    }

    /// What a row shows. An app that goes both ways is one row: it needs you if either way does, and it is on if either is.
    func displayState(_ service: Service) -> ConnectionState {
        let own = connectionState(service)
        guard let twin = ServiceCatalog.twin(of: service) else { return own }
        let other = connectionState(twin)
        if own.needsYou { return own }
        if other.needsYou { return other }
        if own.isOn { return own }
        if other.isOn { return other }
        if own == .notYet && other == .requested { return .requested }
        return own
    }

    /// What the server last said about a built service, in the shape all services share.
    func snapshot(_ sheet: Service.Sheet) -> ServiceSnapshot? {
        switch sheet {
        case .appleWatch:
            return status.watch.map { ServiceSnapshot(offered: $0.offered, connected: $0.offered && watchPermission == .allowed, status: nil, needsReconnect: false,
                                                      sending: $0.offered && watchPermission == .allowed && $0.pending > 0) }
        case .strava:
            return strava.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect,
                                                waiting: !stravaPendingTypes.isEmpty,
                                                sending: !stravaSending.isEmpty || stravaItems.contains { $0.state == .waiting }) }
        case .finalSurge:
            return finalSurge.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .intervals:
            return intervals.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .polar:
            return polar.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .concept2:
            return concept2.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .lyfta:
            return lyfta.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .withings:
            return withings.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .googleHealth:
            return googleHealth.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .airthings:
            return airthings.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .wahoo:
            return wahoo.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .suunto:
            return suunto.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .garmin:
            return garmin.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .xert:
            return xert.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .rideWithGPS:
            return rwgps.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .nolio:
            return nolio.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .trainXhale:
            return xhale.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .mapMyTracks:
            return mmt.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        case .mapMyFitness:
            return mmf.map { ServiceSnapshot(offered: $0.offered, connected: $0.connected, status: $0.status, needsReconnect: $0.needsReconnect) }
        }
    }

    func connectionState(_ service: Service) -> ConnectionState {
        var snap = service.sheet.flatMap(snapshot)
        // One Intervals.icu sign-in covers both rows; a half the person didn't allow on Intervals.icu's page needs a new sign-in.
        if intervalsHalfMissing(service.id) { snap?.needsReconnect = true }
        return ServiceCatalog.state(of: service, snapshot: snap, requested: requestedServices.contains(service.id))
    }

    /// Built services that are on, in catalog order (the small logos on Home's Connections button).
    var servicesOn: [Service] { ServiceCatalog.all.filter { connectionState($0).isOn } }
    var connectionsSummary: String { ServiceCatalog.summary(ServiceCatalog.all.map(connectionState), assistants: assistantsSetUp.count) }
    var connectionsNeedYou: Bool { ServiceCatalog.all.contains { connectionState($0).needsYou } }

    // MARK: Connecting funnel (analytics: tapped, started, finished; per service and per AI)

    static let seenConnectedKey = "connections.seenConnected"

    /// Connecting began: the sign-in page opened, the login was sent, or Allow was tapped for an AI. Ids only.
    func reportStarted(_ id: String) {
        reportAction("started_" + id)
    }

    /// The end of the funnel: reports "connected_<id>" the first time this phone sees a service or an AI connected, from
    /// what the server says (so a connection finished in a browser counts too). The first check after installing only
    /// remembers what is already on, so updating the app doesn't count old connections. Something the server says is
    /// off is forgotten, so connecting it again counts again. Runs on every status change, so a disconnect and a new
    /// connection inside one sheet both register; only a server refresh may do the first remembering (`seed`).
    func noteConnections(seed: Bool) {
        var on = Set<String>(), off = Set<String>()
        for service in ServiceCatalog.all {
            guard let snap = service.sheet.flatMap(snapshot) else { continue }
            if snap.connected && !intervalsHalfMissing(service.id) { on.insert(service.id) } else { off.insert(service.id) }
        }
        for p in AIProvider.known {
            if isSetUp(p) { on.insert(p.id) } else if status.registered { off.insert(p.id) }
        }
        guard let stored = defaults.stringArray(forKey: Self.seenConnectedKey) else {
            if seed { defaults.set(on.sorted(), forKey: Self.seenConnectedKey) }
            return
        }
        let seen = Set(stored)
        for id in on.subtracting(seen).sorted() { reportAction("connected_" + id) }
        let next = seen.subtracting(off).union(on)
        if next != seen { defaults.set(next.sorted(), forKey: Self.seenConnectedKey) }
    }

    /// One Intervals.icu sign-in covers two Connections rows: true for the row whose half the person didn't allow on
    /// Intervals.icu's page (plan for "intervals", sending for "intervals_out"). That row isn't connected yet.
    private func intervalsHalfMissing(_ id: String) -> Bool {
        guard let icu = intervals, icu.connected else { return false }
        return (id == "intervals_out" && !icu.sends) || (id == "intervals" && !icu.readsPlan)
    }

    /// Assistants set up for this account, in the app's usual order.
    var assistantsSetUp: [AIProvider] { AIProvider.known.filter(isSetUp) }

    // MARK: Try asking (shared/try-asking.json)

    static let copiedQuestionsKey = "tryAsking.copied"
    /// Questions this phone copied: they move to the back so Home offers something new.
    @Published private(set) var copiedQuestions: Set<String> = []
    /// The copied questions Home orders by. Updated only when Home picks again: a new day or a new workout. Not on the
    /// tap, a refresh or coming back from the AI, so the copied prompt stays on screen (owner, 15 Dec 2026).
    @Published private(set) var askOrderCopied: Set<String> = []
    private var askPickedDay: Date?
    /// The prompt Home shows (nil: the first) and the one just copied, whose Open links show until a swipe.
    @Published var askShown: String?
    @Published var askCopiedId: String?
    /// Workout types of the last 90 days and the newest workout, read from Apple Health on the phone (never sent).
    @Published private(set) var recentWorkoutKinds: Set<TryAskingSignals.Kind> = []
    @Published private(set) var lastWorkout: TryAskingSignals.LastWorkout?

    var askSignals: TryAskingSignals {
        let raceDay = goalSeconds == nil ? nil : edition.flatMap { Calendar.current.date(from: $0.raceDay) }
        return .make(stats: progress.stats, recentKinds: recentWorkoutKinds, lastWorkout: lastWorkout,
                     plan: finalSurge?.connected == true || intervals?.connected == true, raceDay: raceDay)
    }

    func askQuestions(now: Date = Date()) -> [AskQuestion] {
        TryAsking.pick(.bundled, signals: askSignals, copied: askOrderCopied, now: now)
    }

    /// Reads Apple Health on the phone; UI tests swap in a fixed answer.
    var askWorkoutsReader: () async -> (kinds: Set<TryAskingSignals.Kind>, last: TryAskingSignals.LastWorkout?) = {
        await TryAsking.readWorkouts(store: HKHealthStore())
    }

    func refreshAskWorkouts(now: Date = Date()) async {
        let r = await askWorkoutsReader()
        let day = Calendar.current.startOfDay(for: now)
        if askPickedDay != day || r.last != lastWorkout || r.kinds != recentWorkoutKinds {
            askOrderCopied = copiedQuestions
            askPickedDay = day
            askShown = nil
            askCopiedId = nil
        }
        recentWorkoutKinds = r.kinds
        lastWorkout = r.last
    }

    /// Copy puts the question on the clipboard; the tap is counted by question id only (never its text or any data).
    func copyQuestion(_ q: AskQuestion) {
        UIPasteboard.general.string = q.text
        reportAction("try_asking_copy")
        reportAction("ask_" + q.id)
        copiedQuestions.insert(q.id)
        defaults.set(copiedQuestions.sorted(), forKey: Self.copiedQuestionsKey)
    }

    /// Opens a new chat in the assistant (its web address, which iOS hands to the installed app).
    func openAssistant(_ provider: AIProvider) {
        reportAction("open_ai_\(provider.id)")
        UIApplication.shared.open(provider.chatURL)
    }

    // MARK: Final Surge training plan

    @Published var showFinalSurge = false
    var finalSurge: FinalSurgeStatus? { status.finalSurge }
    /// The Home row shows only when the server offers Final Surge to this account (owner first, then everyone).
    var finalSurgeOffered: Bool { finalSurge?.offered == true || finalSurge?.connected == true }

    /// Returns true when Final Surge accepted the login. The password is sent once and never stored on the phone.
    func connectFinalSurge(email: String, password: String) async -> Bool {
        reportAction("final_surge_connect")
        reportStarted("final_surge")
        busy = true
        defer { busy = false }
        do {
            status.finalSurge = try await backend.connectFinalSurge(email: email, password: password)
            telemetry.event("finalsurge_connected", [:])
            return true
        } catch {
            errorMessage = Self.finalSurgeMessage(for: error)
            return false
        }
    }

    func disconnectFinalSurge() async {
        reportAction("final_surge_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectFinalSurge()
            status.finalSurge = .notConnected
            telemetry.event("finalsurge_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    func setFinalSurgeSharing(on: Bool) async {
        do {
            status.finalSurge = try await backend.setFinalSurgeSharing(on: on)
        } catch {
            errorMessage = friendly(error)
        }
    }

    /// The server's own words for a wrong password, "Final Surge could not be reached" and "not available yet".
    static func finalSurgeMessage(for error: Error) -> String {
        let ns = error as NSError
        if ns.domain == "com.firebase.functions", [3, 9, 14].contains(ns.code) { return ns.localizedDescription }
        return message(for: error)
    }

    // MARK: Intervals.icu training plan (docs/INTERVALS.md)

    /// The app's own link the server sends the browser back to after Intervals.icu's sign-in page.
    static let intervalsScheme = "krok-connect"
    @Published var showIntervals = false
    /// Which Connections row opened the sheet ("intervals" or "intervals_out"), for the connecting funnel.
    var intervalsOpenedFrom = "intervals"
    var intervals: IntervalsStatus? { status.intervals }
    /// The Home chip shows only when the server offers Intervals.icu to this account (owner first, then everyone).
    var intervalsOffered: Bool { intervals?.offered == true || intervals?.connected == true }

    /// Opens Intervals.icu's own sign-in page (a secure browser sheet), then asks the server how it ended.
    /// The token stays on the server; only "ok", "denied" or "error" reaches the phone.
    func connectIntervals() async {
        reportAction("intervals_connect")
        // One sign-in, two Connections rows: the funnel counts the row the person came from.
        if intervalsOpenedFrom == "intervals_out" { reportStarted("intervals_out") } else { reportStarted("intervals") }
        busy = true
        defer { busy = false }
        var result = "error"
        do {
            let start = try await backend.startIntervalsConnect()
            // The test backend answers with the app's own link straight away.
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let answer = try await backend.intervalsConnectResult(attempt: start.attempt)
            if let view = answer.intervals { status.intervals = view }
            result = answer.status
        } catch is CancellationError {
            result = "cancelled"
        } catch {
            telemetry.nonFatal("intervals_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return }
        }
        if result == "ok" { telemetry.event("intervals_connected", [:]) }
        await refreshStatus()
        if let message = Copy.Intervals.connectMessage(result) { errorMessage = message }
        if result == "ok" { await runStravaPush() }
    }

    func disconnectIntervals() async {
        reportAction("intervals_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectIntervals()
            status.intervals = .notConnected
            telemetry.event("intervals_disconnected", [:])
            intervalsRecent = []
            await applyIntervalsStatus()
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Polar AccessLink (docs/integrations/plans/polar.md)

    var polar: PolarStatus? { status.polar }

    /// Runs Polar's two authorizations in a row: Full history (v4) first, then Live sync (v3).
    /// If the user cancels step 2, Full history stays connected and Live sync can be added later.
    func connectPolarBoth() async {
        let first = await connectPolarStep(api: .v4, reportStart: true)
        guard first == "ok" else { return }
        _ = await connectPolarStep(api: .v3, reportStart: false)
    }

    /// Connects or reconnects one of Polar's two authorizations (`v4` Full history or `v3` Live sync).
    func connectPolar(api: PolarAPI) async {
        _ = await connectPolarStep(api: api, reportStart: true)
    }

    private func connectPolarStep(api: PolarAPI, reportStart: Bool) async -> String {
        if reportStart {
            reportAction("polar_connect")
            reportStarted("polar")
        }
        busy = true
        defer { busy = false }
        var result = "error"
        do {
            let start = try await backend.startPolarConnect(api: api)
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let answer = try await backend.polarConnectResult(attempt: start.attempt)
            if let view = answer.polar { status.polar = view }
            result = answer.status
        } catch is CancellationError {
            result = "cancelled"
        } catch {
            telemetry.nonFatal("polar_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return "error" }
        }
        if result == "ok" { telemetry.event("polar_connected", ["api": api.rawValue]) }
        await refreshStatus()
        if let message = Copy.Polar.connectMessage(result) { errorMessage = message }
        return result
    }

    func disconnectPolar() async {
        reportAction("polar_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectPolar()
            status.polar = .notConnected
            telemetry.event("polar_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Lyfta strength workouts and sets (docs/integrations/plans/lyfta.md)

    var lyfta: LyftaStatus? { status.lyfta }

    /// Opens Lyfta's OAuth sign-in page, then asks the server how it ended.
    /// Tokens stay on KROK's server; only "ok", "denied", or "error" reaches the phone.
    func connectLyfta() async {
        reportAction("lyfta_connect")
        reportStarted("lyfta")
        busy = true
        defer { busy = false }
        var result = "error"
        do {
            let start = try await backend.startLyftaConnect()
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let answer = try await backend.lyftaConnectResult(attempt: start.attempt)
            if let view = answer.lyfta { status.lyfta = view }
            result = answer.status
        } catch is CancellationError {
            result = "cancelled"
        } catch {
            telemetry.nonFatal("lyfta_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return }
        }
        if result == "ok" { telemetry.event("lyfta_connected", [:]) }
        await refreshStatus()
        if let message = Copy.Lyfta.connectMessage(result) { errorMessage = message }
    }

    func disconnectLyfta() async {
        reportAction("lyfta_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectLyfta()
            status.lyfta = .notConnected
            telemetry.event("lyfta_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Sending workouts to Intervals.icu (the Strava queue's second destination)

    @Published private(set) var intervalsRecent: [StravaRecentRow] = []
    @Published private(set) var intervalsRecentLoading = false
    @Published private(set) var intervalsSending: Set<String> = []
    private var intervalsSettingsSeq = 0
    var intervalsSend: IntervalsStatus.SendSettings { intervals?.send ?? .defaults }
    var intervalsRecentDays: Int { StravaPush.recentDays(intervals?.recentDays) }
    var intervalsRecentMax: Int { StravaPush.recentMax(intervals?.recentMax) }

    /// Hands the server's view of the connection to the Intervals.icu queue. Without the sending permission nothing is sent.
    private func applyIntervalsStatus() async {
        guard let push = intervalsPush else { return }
        var config: StravaPushConfig?
        if let s = status.intervals, s.connected, let version = s.connVersion, let at = s.connectedAt {
            let send = s.send ?? .defaults
            config = StravaPushConfig(connGen: version, connectedAtMs: Int64(at), mode: send.mode, types: send.types, insightsOn: false,
                                      needsReconnect: s.needsReconnect || !s.sends, recentDays: s.recentDays, recentMax: s.recentMax)
        }
        await push.update(config: config)
        if config != nil { observeStravaRoutes() }
    }

    func loadIntervalsRecent() async {
        guard let push = intervalsPush else { return }
        intervalsRecentLoading = true
        defer { intervalsRecentLoading = false }
        intervalsRecent = await push.recentWorkouts()
    }

    /// Sync on a row of "Recent workouts", or "Sync again" on a synced one.
    func syncIntervalsWorkout(_ w: StravaWorkout, again: Bool = false) async {
        guard let push = intervalsPush, !intervalsSending.contains(w.id) else { return }
        intervalsSending.insert(w.id)
        await push.sendNow(w, again: again)
        await refreshStatus()
        intervalsRecent = await push.recentWorkouts()
        intervalsSending.remove(w.id)
    }

    func intervalsRowStatus(_ row: StravaRecentRow) -> StravaRowStatus {
        let delivery = intervals?.recent?.first { $0.workoutId == row.id }?.state
        return StravaRowStatus.of(row, delivery: delivery, sending: intervalsSending.contains(row.id))
    }

    var intervalsWellness: IntervalsStatus.WellnessSettings { intervals?.wellness ?? .defaults }

    @discardableResult
    func setIntervalsWellness(_ next: IntervalsStatus.WellnessSettings) async -> Bool {
        guard next != intervalsWellness else { return true }
        let previous = intervalsWellness
        status.intervals?.wellness = next
        do {
            try await backend.setIntervalsWellness(next)
            await refreshStatus()
            return true
        } catch {
            status.intervals?.wellness = previous
            errorMessage = friendly(error)
            return false
        }
    }

    /// Returns false when the server refused the change (the message is in `errorMessage`).
    @discardableResult
    func setIntervalsSend(_ next: IntervalsStatus.SendSettings) async -> Bool {
        guard next != intervalsSend else { return true }
        let previous = intervalsSend
        status.intervals?.send = next
        intervalsSettingsSeq += 1
        let seq = intervalsSettingsSeq
        do {
            try await backend.setIntervalsSettings(next)
            guard seq == intervalsSettingsSeq else { return true }
            await refreshStatus()
            return true
        } catch {
            if seq == intervalsSettingsSeq { status.intervals?.send = previous }
            errorMessage = friendly(error)
            return false
        }
    }

    // MARK: Concept2 Logbook workouts (docs/integrations/plans/concept2.md)

    var concept2: Concept2Status? { status.concept2 }
    var concept2Offered: Bool { concept2?.offered == true || concept2?.connected == true }

    func connectConcept2() async {
        reportAction("concept2_connect")
        reportStarted("concept2")
        busy = true
        defer { busy = false }
        var result = "error"
        do {
            let start = try await backend.startConcept2Connect()
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let answer = try await backend.concept2ConnectResult(attempt: start.attempt)
            if let view = answer.concept2 { status.concept2 = view }
            result = answer.status
        } catch is CancellationError {
            result = "cancelled"
        } catch {
            telemetry.nonFatal("concept2_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return }
        }
        if result == "ok" { telemetry.event("concept2_connected", [:]) }
        await refreshStatus()
        if let message = Copy.Concept2.connectMessage(result) { errorMessage = message }
    }

    func disconnectConcept2() async {
        reportAction("concept2_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectConcept2()
            status.concept2 = .notConnected
            telemetry.event("concept2_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Withings (docs/integrations/plans/withings.md)

    var withings: WithingsStatus? { status.withings }
    var withingsOffered: Bool { withings?.offered == true || withings?.connected == true }

    func connectWithings() async {
        reportAction("withings_connect")
        reportStarted("withings")
        busy = true
        defer { busy = false }
        var result = "error"
        do {
            let start = try await backend.startWithingsConnect()
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let answer = try await backend.withingsConnectResult(attempt: start.attempt)
            if let view = answer.withings { status.withings = view }
            result = answer.status
        } catch is CancellationError {
            result = "cancelled"
        } catch {
            telemetry.nonFatal("withings_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return }
        }
        if result == "ok" { telemetry.event("withings_connected", [:]) }
        await refreshStatus()
        if let message = Copy.Withings.connectMessage(result) { errorMessage = message }
    }

    func disconnectWithings() async {
        reportAction("withings_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectWithings()
            status.withings = .notConnected
            telemetry.event("withings_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Google Health (docs/integrations/plans/google-health.md)

    var googleHealth: GoogleHealthStatus? { status.googleHealth }

    func connectGoogleHealth() async {
        reportAction("google_health_connect")
        reportStarted("google_health")
        busy = true
        defer { busy = false }
        var result = "error"
        var reason: String?
        do {
            let start = try await backend.startGoogleHealthConnect()
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let answer = try await backend.googleHealthConnectResult(attempt: start.attempt)
            if let view = answer.googleHealth { status.googleHealth = view }
            result = answer.status
            reason = answer.error
        } catch is CancellationError {
            result = "cancelled"
        } catch {
            telemetry.nonFatal("google_health_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return }
        }
        if result == "ok" { telemetry.event("google_health_connected", [:]) }
        await refreshStatus()
        if let message = Copy.GoogleHealth.connectMessage(result, reason: reason) { errorMessage = message }
    }

    func disconnectGoogleHealth() async {
        reportAction("google_health_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectGoogleHealth()
            status.googleHealth = .notConnected
            telemetry.event("google_health_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Airthings (docs/integrations/plans/airthings.md)

    var airthings: AirthingsStatus? { status.airthings }

    /// Returns true when Airthings accepted the Client ID and Secret. The secret is sent once and never stored on the phone.
    func connectAirthings(clientId: String, clientSecret: String) async -> Bool {
        reportAction("airthings_connect")
        reportStarted("airthings")
        busy = true
        defer { busy = false }
        do {
            status.airthings = try await backend.connectAirthings(clientId: clientId, clientSecret: clientSecret)
            telemetry.event("airthings_connected", [:])
            return true
        } catch {
            telemetry.nonFatal("airthings_connect", code: (error as NSError).code)
            errorMessage = Self.finalSurgeMessage(for: error)
            return false
        }
    }

    func disconnectAirthings() async {
        reportAction("airthings_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectAirthings()
            status.airthings = .notConnected
            telemetry.event("airthings_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Wahoo (docs/integrations/plans/wahoo.md)

    var wahoo: WahooStatus? { status.wahoo }
    var wahooOffered: Bool { wahoo?.offered == true || wahoo?.connected == true }

    func connectWahoo() async {
        reportAction("wahoo_connect")
        reportStarted("wahoo")
        busy = true
        defer { busy = false }
        var result = "error"
        do {
            let start = try await backend.startWahooConnect()
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let answer = try await backend.wahooConnectResult(attempt: start.attempt)
            if let view = answer.wahoo { status.wahoo = view }
            result = answer.status
        } catch is CancellationError {
            result = "cancelled"
        } catch {
            telemetry.nonFatal("wahoo_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return }
        }
        if result == "ok" { telemetry.event("wahoo_connected", [:]) }
        await refreshStatus()
        if let message = Copy.Wahoo.connectMessage(result) { errorMessage = message }
    }

    func disconnectWahoo() async {
        reportAction("wahoo_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectWahoo()
            status.wahoo = .notConnected
            telemetry.event("wahoo_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Suunto (docs/integrations/plans/suunto.md)

    var suunto: SuuntoStatus? { status.suunto }
    var suuntoOffered: Bool { suunto?.offered == true || suunto?.connected == true }

    func connectSuunto() async {
        reportAction("suunto_connect")
        reportStarted("suunto")
        busy = true
        defer { busy = false }
        var result = "error"
        do {
            let start = try await backend.startSuuntoConnect()
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let answer = try await backend.suuntoConnectResult(attempt: start.attempt)
            if let view = answer.suunto { status.suunto = view }
            result = answer.status
        } catch is CancellationError {
            result = "cancelled"
        } catch {
            telemetry.nonFatal("suunto_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return }
        }
        if result == "ok" { telemetry.event("suunto_connected", [:]) }
        await refreshStatus()
        if let message = Copy.Suunto.connectMessage(result) { errorMessage = message }
    }

    func disconnectSuunto() async {
        reportAction("suunto_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectSuunto()
            status.suunto = .notConnected
            telemetry.event("suunto_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Garmin Connect (docs/integrations/plans/garmin-export-zip.md)

    var garmin: GarminStatus? { status.garmin }
    var garminOffered: Bool { garmin?.offered == true || garmin?.connected == true }

    func importGarminExport(url: URL, onProgress: @MainActor @Sendable (Double) -> Void) async {
        reportAction("garmin_connect")
        reportStarted("garmin")
        busy = true
        defer { busy = false }
        do {
            let result = try await GarminExportImporter.runImport(fileURL: url, backend: backend, onProgress: onProgress)
            status.garmin = result
            telemetry.event("garmin_imported", [:])
        } catch is CancellationError {
            // Cancelled cleanly
        } catch {
            telemetry.nonFatal("garmin_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) {
                errorMessage = message
            } else {
                errorMessage = (error as? LocalizedError)?.errorDescription ?? friendly(error)
            }
        }
        await refreshStatus()
    }

    func disconnectGarmin() async {
        reportAction("garmin_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectGarmin()
            status.garmin = .notConnected
            telemetry.event("garmin_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Xert (docs/integrations/plans/xert.md)

    var xert: XertStatus? { status.xert }
    var xertOffered: Bool { xert?.offered == true || xert?.connected == true }

    private func applyXertStatus() async {
        guard let push = xertPush else { return }
        var config: StravaPushConfig?
        if let s = status.xert, s.connected, let at = s.connectedAt {
            config = StravaPushConfig(connGen: s.connVersion, connectedAtMs: Int64(at), mode: s.send.mode, types: s.send.types,
                                      insightsOn: false, needsReconnect: s.needsReconnect, recentDays: s.recentDays, recentMax: s.recentMax)
        }
        await push.update(config: config)
        if config != nil { observeStravaRoutes() }
    }

    func connectXert() async {
        reportAction("xert_connect")
        reportStarted("xert")
        busy = true
        defer { busy = false }
        var outcome = "error"
        do {
            let start = try await backend.xertConnectStart()
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let res = try await backend.xertConnectResult(attempt: start.attempt)
            outcome = res.outcome
        } catch is CancellationError {
            outcome = "cancelled"
        } catch {
            telemetry.nonFatal("xert_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return }
        }
        if outcome == "ok" { telemetry.event("xert_connected", [:]) }
        await refreshStatus()
        switch outcome {
        case "ok": break
        case "cancelled": errorMessage = Copy.Xert.denied
        case "expired": errorMessage = Copy.Xert.expired
        default: errorMessage = Copy.Xert.failed
        }
    }

    func setXertSettings(_ settings: IntervalsStatus.SendSettings) async {
        do {
            try await backend.setXertSettings(settings)
            status.xert?.send = settings
            await applyXertStatus()
        } catch {
            errorMessage = friendly(error)
        }
    }

    func disconnectXert() async {
        reportAction("xert_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectXert()
            status.xert = .notConnected
            await applyXertStatus()
            telemetry.event("xert_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Ride with GPS (docs/integrations/plans/ride-with-gps.md)

    var rwgps: RideWithGPSStatus? { status.rwgps }
    var rwgpsOffered: Bool { rwgps?.offered == true || rwgps?.connected == true }

    private func applyRwgpsStatus() async {
        guard let push = rwgpsPush else { return }
        var config: StravaPushConfig?
        if let s = status.rwgps, s.connected, let at = s.connectedAt {
            config = StravaPushConfig(connGen: s.connVersion, connectedAtMs: Int64(at), mode: s.send.mode, types: s.send.types,
                                      insightsOn: false, needsReconnect: s.needsReconnect, recentDays: s.recentDays, recentMax: s.recentMax)
        }
        await push.update(config: config)
        if config != nil { observeStravaRoutes() }
    }

    func connectRideWithGPS() async {
        reportAction("ride_with_gps_connect")
        reportStarted("ride_with_gps")
        busy = true
        defer { busy = false }
        var outcome = "error"
        do {
            let start = try await backend.rwgpsConnectStart()
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let res = try await backend.rwgpsConnectResult(attempt: start.attempt)
            outcome = res.outcome
        } catch is CancellationError {
            outcome = "cancelled"
        } catch {
            telemetry.nonFatal("rwgps_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return }
        }
        if outcome == "ok" { telemetry.event("rwgps_connected", [:]) }
        await refreshStatus()
        switch outcome {
        case "ok": break
        case "cancelled": errorMessage = Copy.RideWithGPS.denied
        case "expired": errorMessage = Copy.RideWithGPS.expired
        default: errorMessage = Copy.RideWithGPS.failed
        }
    }

    func setRideWithGPSSettings(_ settings: IntervalsStatus.SendSettings) async {
        do {
            try await backend.setRwgpsSettings(settings)
            status.rwgps?.send = settings
            await applyRwgpsStatus()
        } catch {
            errorMessage = friendly(error)
        }
    }

    func disconnectRideWithGPS() async {
        reportAction("ride_with_gps_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectRwgps()
            status.rwgps = .notConnected
            await applyRwgpsStatus()
            telemetry.event("rwgps_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Nolio (docs/integrations/plans/nolio.md)

    var nolio: NolioStatus? { status.nolio }
    var nolioOffered: Bool { nolio?.offered == true || nolio?.connected == true }

    private func applyNolioStatus() async {
        guard let push = nolioPush else { return }
        var config: StravaPushConfig?
        if let s = status.nolio, s.connected, let at = s.connectedAt {
            config = StravaPushConfig(connGen: s.connVersion, connectedAtMs: Int64(at), mode: s.send.mode, types: s.send.types,
                                      insightsOn: false, needsReconnect: s.needsReconnect, recentDays: s.recentDays, recentMax: s.recentMax)
        }
        await push.update(config: config)
        if config != nil { observeStravaRoutes() }
    }

    func connectNolio() async {
        reportAction("nolio_connect")
        reportStarted("nolio")
        busy = true
        defer { busy = false }
        var outcome = "error"
        do {
            let start = try await backend.nolioConnectStart()
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let res = try await backend.nolioConnectResult(attempt: start.attempt)
            outcome = res.outcome
        } catch is CancellationError {
            outcome = "cancelled"
        } catch {
            telemetry.nonFatal("nolio_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return }
        }
        if outcome == "ok" { telemetry.event("nolio_connected", [:]) }
        await refreshStatus()
        switch outcome {
        case "ok": break
        case "cancelled": errorMessage = Copy.Nolio.denied
        case "missing_scope": errorMessage = Copy.Nolio.missingScope
        case "expired": errorMessage = Copy.Nolio.expired
        default: errorMessage = Copy.Nolio.failed
        }
    }

    func setNolioSettings(_ settings: IntervalsStatus.SendSettings) async {
        do {
            try await backend.setNolioSettings(settings)
            status.nolio?.send = settings
            await applyNolioStatus()
        } catch {
            errorMessage = friendly(error)
        }
    }

    func disconnectNolio() async {
        reportAction("nolio_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectNolio()
            status.nolio = .notConnected
            await applyNolioStatus()
            telemetry.event("nolio_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Train xHale (docs/integrations/plans/xhale.md)

    var xhale: TrainXhaleStatus? { status.xhale }
    var xhaleOffered: Bool { xhale?.offered == true || xhale?.connected == true }

    private func applyXhaleStatus() async {
        guard let push = xhalePush else { return }
        var config: StravaPushConfig?
        if let s = status.xhale, s.connected, let at = s.connectedAt {
            config = StravaPushConfig(connGen: s.connVersion, connectedAtMs: Int64(at), mode: s.send.mode, types: s.send.types,
                                      insightsOn: false, needsReconnect: s.needsReconnect, recentDays: s.recentDays, recentMax: s.recentMax)
        }
        await push.update(config: config)
        if config != nil { observeStravaRoutes() }
    }

    func connectXhale() async {
        reportAction("train_xhale_connect")
        reportStarted("train_xhale")
        busy = true
        defer { busy = false }
        var outcome = "error"
        do {
            let start = try await backend.xhaleConnectStart()
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let res = try await backend.xhaleConnectResult(attempt: start.attempt)
            outcome = res.outcome
        } catch is CancellationError {
            outcome = "cancelled"
        } catch {
            telemetry.nonFatal("train_xhale_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return }
        }
        if outcome == "ok" { telemetry.event("train_xhale_connected", [:]) }
        await refreshStatus()
        switch outcome {
        case "ok": break
        case "cancelled": errorMessage = Copy.TrainXhale.denied
        case "missing_scope": errorMessage = Copy.TrainXhale.missingScope
        case "expired": errorMessage = Copy.TrainXhale.expired
        default: errorMessage = Copy.TrainXhale.failed
        }
    }

    func setXhaleSettings(_ settings: IntervalsStatus.SendSettings) async {
        do {
            try await backend.setXhaleSettings(settings)
            status.xhale?.send = settings
            await applyXhaleStatus()
        } catch {
            errorMessage = friendly(error)
        }
    }

    func disconnectXhale() async {
        reportAction("train_xhale_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectXhale()
            status.xhale = .notConnected
            await applyXhaleStatus()
            telemetry.event("train_xhale_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Map My Tracks (docs/integrations/plans/map-my-tracks.md)

    var mmt: MapMyTracksStatus? { status.mmt }
    var mmtOffered: Bool { mmt?.offered == true || mmt?.connected == true }

    private func applyMmtStatus() async {
        guard let push = mmtPush else { return }
        var config: StravaPushConfig?
        if let s = status.mmt, s.connected, let at = s.connectedAt {
            config = StravaPushConfig(connGen: s.connVersion, connectedAtMs: Int64(at), mode: s.send.mode, types: s.send.types,
                                      insightsOn: false, needsReconnect: s.needsReconnect, recentDays: s.recentDays, recentMax: s.recentMax)
        }
        await push.update(config: config)
        if config != nil { observeStravaRoutes() }
    }

    func connectMmt() async {
        reportAction("map_my_tracks_connect")
        reportStarted("map_my_tracks")
        busy = true
        defer { busy = false }
        var outcome = "error"
        do {
            let start = try await backend.mmtConnectStart()
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let res = try await backend.mmtConnectResult(attempt: start.attempt)
            outcome = res.outcome
        } catch is CancellationError {
            outcome = "cancelled"
        } catch {
            telemetry.nonFatal("map_my_tracks_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return }
        }
        if outcome == "ok" { telemetry.event("map_my_tracks_connected", [:]) }
        await refreshStatus()
        switch outcome {
        case "ok": break
        case "cancelled": errorMessage = Copy.MapMyTracks.denied
        case "expired": errorMessage = Copy.MapMyTracks.expired
        default: errorMessage = Copy.MapMyTracks.failed
        }
    }

    func setMmtSettings(_ settings: IntervalsStatus.SendSettings) async {
        do {
            try await backend.setMmtSettings(settings)
            status.mmt?.send = settings
            await applyMmtStatus()
        } catch {
            errorMessage = friendly(error)
        }
    }

    func disconnectMmt() async {
        reportAction("map_my_tracks_disconnect")
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectMmt()
            status.mmt = .notConnected
            await applyMmtStatus()
            telemetry.event("map_my_tracks_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: MapMyFitness (docs/integrations/plans/mapmyfitness.md)

    var mmf: MapMyFitnessStatus? { status.mmf }
    var mmfOffered: Bool { mmf?.offered == true || mmf?.connected == true }

    private func applyMmfStatus() async {
        guard let push = mmfPush else { return }
        var config: StravaPushConfig?
        if let s = status.mmf, s.connected, let at = s.connectedAt {
            config = StravaPushConfig(connGen: s.connVersion, connectedAtMs: Int64(at), mode: s.send.mode, types: s.send.types,
                                      insightsOn: false, needsReconnect: s.needsReconnect, recentDays: s.recentDays, recentMax: s.recentMax)
        }
        await push.update(config: config)
        if config != nil { observeStravaRoutes() }
    }

    func connectMmf() async {
        reportAction("mapmyfitness_connect")
        reportStarted("mapmyfitness")
        errorMessage = nil
        busy = true
        defer { busy = false }
        var outcome = "error"
        do {
            let start = try await backend.mmfConnectStart()
            if start.url.scheme != Self.intervalsScheme {
                _ = try await StravaAuth.start(url: start.url, callbackScheme: Self.intervalsScheme)
            }
            let res = try await backend.mmfConnectResult(attempt: start.attempt)
            outcome = res.outcome
        } catch is CancellationError {
            outcome = "cancelled"
        } catch {
            telemetry.nonFatal("mapmyfitness_connect", code: (error as NSError).code)
            if let message = Self.serverMessage(for: error) { errorMessage = message; return }
        }
        if outcome == "ok" { telemetry.event("mapmyfitness_connected", [:]) }
        await refreshStatus()
        switch outcome {
        case "ok": break
        case "cancelled": errorMessage = Copy.MapMyFitness.denied
        case "expired": errorMessage = Copy.MapMyFitness.expired
        default: errorMessage = Copy.MapMyFitness.failed
        }
    }

    func setMmfSettings(_ settings: IntervalsStatus.SendSettings) async {
        errorMessage = nil
        do {
            try await backend.setMmfSettings(settings)
            status.mmf?.send = settings
            await applyMmfStatus()
        } catch {
            errorMessage = friendly(error)
        }
    }

    func disconnectMmf() async {
        reportAction("mapmyfitness_disconnect")
        errorMessage = nil
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectMmf()
            status.mmf = .notConnected
            await applyMmfStatus()
            telemetry.event("mapmyfitness_disconnected", [:])
        } catch {
            errorMessage = friendly(error)
        }
    }

    /// The server's own words for "Too many attempts" and "not available yet" (nil for anything else).
    nonisolated static func serverMessage(for error: Error) -> String? {
        let ns = error as NSError
        guard ns.domain == "com.firebase.functions", [8, 14].contains(ns.code) else { return nil }
        return ns.localizedDescription
    }

    // MARK: Strava push (docs/STRAVA.md)

    /// The app's own link the server returns to after Strava's connect page.
    static let stravaScheme = "krok-strava"
    static let stravaReconnectReportedKey = "stravaReconnectReported"
    @Published var showStrava = false
    /// Workouts on their way to Strava (the phone's own record), newest first.
    @Published private(set) var stravaItems: [StravaPushItem] = []
    /// Types waiting for "Send <type> workouts to Strava?".
    @Published private(set) var stravaPendingTypes: [String] = []
    /// The person's own workout types, most frequent first.
    @Published private(set) var stravaUserTypes: [String] = []
    /// Reading the person's workout types from Apple Health (a spinner under "Choose workout types").
    @Published private(set) var stravaTypesLoading = false
    /// "Recent workouts": every workout within the server's reach (a year), newest first (at most 200).
    @Published private(set) var stravaRecent: [StravaRecentRow] = []
    @Published private(set) var stravaRecentLoading = false
    /// Workouts being synced by hand right now (their rows show "Syncing…").
    @Published private(set) var stravaSending: Set<String> = []
    /// Rows that just answered "Already on Strava" after Sync again (for a few seconds).
    @Published private(set) var stravaAlready: Set<String> = []
    /// A short confirmation at the bottom of "Recent workouts" ("Synced to Strava again").
    @Published var stravaNotice: String?
    /// The latest settings change; an older server answer arriving late does not undo a newer tap.
    private var stravaSettingsSeq = 0
    private var observingRoutes = false

    var strava: StravaStatus? { status.strava }
    /// The Home row shows only when the server offers Strava to this account (owner first, then the pilot).
    var stravaOffered: Bool { strava?.offered == true || strava?.connected == true }
    var stravaSettings: StravaStatus.Settings { strava?.settings ?? .defaults }
    /// "Recent workouts" reach and size, as the server last said.
    var stravaRecentDays: Int { StravaPush.recentDays(strava?.recentDays) }
    var stravaRecentMax: Int { StravaPush.recentMax(strava?.recentMax) }

    /// Hands the server's view of the connection to the push (a new connection starts over).
    private func applyStravaStatus() async {
        guard let push = stravaPush else { return }
        var config: StravaPushConfig?
        if let s = status.strava, s.connected, let gen = s.connGen, let at = s.connectedAt {
            let set = s.settings ?? .defaults
            config = StravaPushConfig(connGen: gen, connectedAtMs: Int64(at), mode: set.mode, types: set.types,
                                      insightsOn: insightsOn, needsReconnect: s.needsReconnect, recentDays: s.recentDays, recentMax: s.recentMax)
            if s.needsReconnect, defaults.integer(forKey: Self.stravaReconnectReportedKey) != gen {
                defaults.set(gen, forKey: Self.stravaReconnectReportedKey)
                reportProductEvent("strava_disconnected", extra: ["reason": "reconnect_needed"])
            }
        }
        await push.update(config: config)
        if config != nil { observeStravaRoutes() }
        await refreshStravaItems()
    }

    /// Log out, delete and leaving review mode: nothing more is sent for this account.
    private func forgetStrava() {
        let push = stravaPush
        stravaItems = []
        stravaRecent = []
        stravaPendingTypes = []
        intervalsRecent = []
        let icu = intervalsPush
        let xt = xertPush
        let rg = rwgpsPush
        let nl = nolioPush
        let xh = xhalePush
        let mm = mmtPush
        let mf = mmfPush
        Task {
            await push?.update(config: nil)
            await icu?.update(config: nil)
            await xt?.update(config: nil)
            await rg?.update(config: nil)
            await nl?.update(config: nil)
            await xh?.update(config: nil)
            await mm?.update(config: nil)
            await mf?.update(config: nil)
        }
    }

    func refreshStravaItems() async {
        guard let push = stravaPush else { return }
        stravaItems = await push.items()
        stravaPendingTypes = await push.pendingTypes()
    }

    /// Runs every destination's queue (Strava, Intervals.icu).
    func runStravaPush(seconds: TimeInterval = 20) async {
        guard phase != .welcome, !isReviewDemo, !benchmarkRunning else { return }
        for push in pushes { await push.run(deadline: Date().addingTimeInterval(seconds)) }
        await refreshStravaItems()
    }

    /// Apple Health often saves the GPS route a little after the workout: wake up for it too.
    private func observeStravaRoutes() {
        guard !observingRoutes, !isReviewDemo, phase != .welcome else { return }
        let pushes = self.pushes
        observingRoutes = true
        stravaHealth.observeRoutes { done in
            Task {
                for push in pushes { await push.run(deadline: Date().addingTimeInterval(20)) }
                done()
            }
        }
    }

    func loadStravaRecent() async {
        guard let push = stravaPush else { return }
        stravaRecentLoading = true
        defer { stravaRecentLoading = false }
        stravaRecent = await push.recentWorkouts()
    }

    /// The person tapped Sync on a row of "Recent workouts", or "Sync again" on a synced one.
    func syncStravaWorkout(_ w: StravaWorkout, again: Bool = false) async {
        guard let push = stravaPush, !stravaSending.contains(w.id) else { return }
        stravaSending.insert(w.id)
        await push.sendNow(w, again: again)
        await refreshStravaItems()
        await refreshStatus()
        stravaRecent = await push.recentWorkouts()
        stravaSending.remove(w.id)
        guard again else { return }
        let state = await push.items().first { $0.id == w.id }?.reason
        if state == "duplicate" {
            // Strava still has it: say so for a moment, then the row reads Synced again.
            stravaAlready.insert(w.id)
            try? await Task.sleep(for: .seconds(4))
            stravaAlready.remove(w.id)
        } else if state == "processed" || state == "posted" {
            stravaNotice = Copy.Strava.syncedAgain
            try? await Task.sleep(for: .seconds(3))
            if stravaNotice == Copy.Strava.syncedAgain { stravaNotice = nil }
        }
    }

    /// What a row of "Recent workouts" shows, from the phone's record and KROK's server record.
    func stravaRowStatus(_ row: StravaRecentRow) -> StravaRowStatus {
        let delivery = strava?.recent.first { $0.workoutId == row.id }?.state
        return StravaRowStatus.of(row, delivery: delivery, sending: stravaSending.contains(row.id), already: stravaAlready.contains(row.id))
    }

    func loadStravaTypes() async {
        stravaTypesLoading = true
        defer { stravaTypesLoading = false }
        let found = (try? await stravaHealth.workoutTypes()) ?? []
        // Chosen types stay listed even when Apple Health no longer has one of them.
        stravaUserTypes = found + stravaSettings.types.filter { !found.contains($0) }.sorted()
    }

    /// Opens Strava's own page (a secure browser sheet) and reports how it ended. The server keeps the tokens.
    func connectStrava() async {
        reportProductEvent("strava_connect_started")
        reportStarted("strava")
        busy = true
        defer { busy = false }
        var result = "error"
        do {
            switch try await backend.stravaConnectStart() {
            case .capacityFull:
                result = "capacity_full"
            case .url(let url):
                // The test backend answers with the app's own link straight away.
                if url.scheme == Self.stravaScheme {
                    result = Self.stravaConnectResult(url)
                } else {
                    result = Self.stravaConnectResult(try await StravaAuth.start(url: url, callbackScheme: Self.stravaScheme))
                }
            }
        } catch is CancellationError {
            result = "cancelled"
        } catch {
            telemetry.nonFatal("strava_connect", code: (error as NSError).code)
        }
        reportProductEvent("strava_connect_result", extra: ["answer": result])
        await refreshStatus()
        if let message = Copy.Strava.connectMessage(result) { errorMessage = message }
        if result == "ok" {
            await loadStravaTypes()
            await runStravaPush()
        }
    }

    /// The `status` the server put on the app's link; anything unexpected counts as an error.
    nonisolated static func stravaConnectResult(_ url: URL) -> String {
        let value = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "status" })?.value
        let known = ["ok", "cancelled", "expired", "missing_write_scope", "capacity_full", "error"]
        guard let value, known.contains(value) else { return "error" }
        return value
    }

    nonisolated static func stravaTypesBucket(_ n: Int) -> String {
        n == 0 ? "0" : n == 1 ? "1" : n <= 3 ? "2-3" : "4+"
    }

    /// Returns false when the server refused the change (the message is in `errorMessage`).
    @discardableResult
    func setStravaSettings(_ next: StravaStatus.Settings) async -> Bool {
        guard next != stravaSettings else { return true }
        // The types on screen count as seen: a later workout of an unticked one is skipped without asking.
        if next.mode == "types", let push = stravaPush { await push.noteKnownTypes(stravaUserTypes) }
        // The screen follows the tap at once; the server's answer then replaces it (or the change is undone).
        let previous = stravaSettings
        status.strava?.settings = next
        stravaSettingsSeq += 1
        let seq = stravaSettingsSeq
        do {
            let answer = try await backend.setStravaSettings(next)
            reportProductEvent("strava_settings_changed", extra: ["stravaMode": next.mode, "typesBucket": Self.stravaTypesBucket(next.types.count)])
            guard seq == stravaSettingsSeq else { return true }
            status.strava = answer
            await applyStravaStatus()
            return true
        } catch {
            if seq == stravaSettingsSeq { status.strava?.settings = previous }
            errorMessage = friendly(error)
            return false
        }
    }

    /// The answer to "Send <type> workouts to Strava?".
    func answerStravaType(_ type: String, send: Bool) async {
        guard let push = stravaPush else { return }
        await push.answer(type: type, send: send)
        var next = stravaSettings
        if send, next.mode == "types", !next.types.contains(type) {
            next.types = (next.types + [type]).sorted()
            await setStravaSettings(next)
        }
        await runStravaPush()
    }

    func disconnectStrava() async {
        busy = true
        defer { busy = false }
        do {
            try await backend.disconnectStrava()
            status.strava = .notConnected
            reportProductEvent("strava_disconnected", extra: ["reason": "user"])
            await applyStravaStatus()
        } catch {
            errorMessage = friendly(error)
        }
    }

    // MARK: Help us build a better KROK, notifications, settings

    var insightsOffered: Bool { status.insights?.offered == true || status.insights?.on == true }
    var insightsOn: Bool { status.insights?.on == true }

    /// Home calls this after refreshing: at most one prompt, the insights screen first.
    /// UI tests only: "-showCard insights|notifications|topUser|messageUs" opens that card on Home, for screenshots.
    private static let uiCard: String? = {
        let a = ProcessInfo.processInfo.arguments
        guard uiTesting, let i = a.firstIndex(of: "-showCard"), i + 1 < a.count else { return nil }
        return a[i + 1]
    }()

    func considerPrompts() {
        if let card = Self.uiCard {
            if card == "insights" { showInsightsAsk = true } else if card == "notifications" { showNotificationsAsk = true } else if card == "topUser" { showTopUserAsk = true } else if card == "messageUs" { showMessageUs = true } else if card == "historyAccess" { showHistoryAccess = true }
            return
        }
        // First: without the full history the rest of KROK gives wrong answers.
        considerHistoryAccess()
        considerInsightsAsk()
        considerNotificationsAsk()
        considerTopUserAsk()
    }

    /// "Share your full history": opens by itself once on Home when Apple Health shares only the past 30 days (iOS 27),
    /// right after the permission sheet or on a later launch. Never on top of another card.
    func considerHistoryAccess() {
        guard progress.limitedFrom != nil, Self.uiCard == nil, !isReviewDemo, phase == .home, !defaults.bool(forKey: Self.historyAccessShownKey),
              !showHistoryAccess, !showInsightsAsk, !showNotificationsAsk, !showTopUserAsk, !showMessageUs else { return }
        defaults.set(true, forKey: Self.historyAccessShownKey)
        showHistoryAccess = true
        reportScreen("history_limited")
    }

    /// The other cards wait while it is open; one may be due now.
    func historyAccessClosed() {
        guard Self.uiCard == nil else { return }
        considerInsightsAsk()
        considerNotificationsAsk()
        considerTopUserAsk()
    }

    /// Opened from the line on Home.
    func openHistoryAccess() {
        showHistoryAccess = true
        reportScreen("history_limited")
    }

    /// Apple Health's answer changed: limited now (explain it), or everything shared again (explain again if it is ever
    /// limited later).
    private func historyAccessChanged() {
        if progress.limitedFrom == nil {
            defaults.removeObject(forKey: Self.historyAccessShownKey)
            showHistoryAccess = false
        } else {
            considerHistoryAccess()
        }
    }

    /// The top-user card: when the server asks (a top user who has not answered), at most once per launch and never on top of
    /// another prompt. "Not now" is counted on the server, which waits 14 days and stops after the second one.
    func considerTopUserAsk() {
        guard status.topUserAsk == true, !topUserAskedThisLaunch, !isReviewDemo, phase == .home, !showInsightsAsk, !showNotificationsAsk, !showMessageUs, !showHistoryAccess else { return }
        topUserAskedThisLaunch = true
        showTopUserAsk = true
        reportScreen("top_user")
    }

    func openMessageUs() {
        reportAction("message_us")
        showMessageUs = true
        reportScreen("message_us")
    }

    /// Sends a message ("message") or the top-user answer ("top_user"). Returns whether it was sent; never logs the text.
    /// Sends the message; returns its id (for the optional email asked afterwards), or nil if it could not be sent.
    func sendFeedback(kind: String, text: String, replyEmail: String? = nil) async -> String? {
        do {
            let id = try await backend.sendFeedback(kind: kind, text: text, replyEmail: replyEmail, appVersion: appVersion)
            if kind == "top_user" { status.topUserAsk = false }
            return id
        } catch {
            return nil
        }
    }

    func addFeedbackEmail(id: String, email: String) async -> Bool {
        do { try await backend.addFeedbackEmail(id: id, email: email); return true } catch { return false }
    }

    func snoozeTopUserAsk() async {
        showTopUserAsk = false
        status.topUserAsk = false
        try? await backend.snoozeTopUserCard()
    }

    /// Shows "Help us build a better KROK" when the server asks for it: on a fresh start or when the person comes back to the
    /// app, at most once per launch ("Not now" is counted on the server, which asks again once after 30 days).
    func considerInsightsAsk() {
        guard status.insights?.askAgain == true, !insightsAskedThisLaunch, !isReviewDemo, phase != .welcome, !showNotificationsAsk, !showHistoryAccess else { return }
        insightsAskedThisLaunch = true
        showInsightsAsk = true
        reportScreen("insights")
    }

    func answerInsights(yes: Bool) async {
        showInsightsAsk = false
        reportProductEvent("insights_answered", extra: ["answer": yes ? "yes" : "not_now"])
        do {
            try await backend.setInsightsConsent(answer: yes ? "yes" : "not_now", noticeVersion: yes ? Self.insightsNoticeVersion : nil, appVersion: appVersion)
        } catch {
            if yes { errorMessage = friendly(error) }
        }
        await refreshStatus()
        // Onboarding order: Apple Health, Sign in with Apple, this card, then notifications. Give the closing sheet a moment.
        try? await Task.sleep(for: .milliseconds(600))
        considerNotificationsAsk()
    }

    func noteInsightsDetailsOpened() {
        reportProductEvent("insights_answered", extra: ["answer": "what_included"])
    }

    /// The Settings switch. Turning it off deletes the profile on the server at once.
    func setInsights(on: Bool) async {
        do {
            try await backend.setInsightsConsent(answer: on ? "yes" : "off", noticeVersion: on ? Self.insightsNoticeVersion : nil, appVersion: appVersion)
        } catch {
            errorMessage = friendly(error)
        }
        await refreshStatus()
    }

    /// The notification pre-prompt: once, on Home, right after sign-up (after "Help us build a better KROK" when that is asked).
    func considerNotificationsAsk() {
        guard !Self.uiTesting, !isReviewDemo, phase == .home, !showInsightsAsk, !showNotificationsAsk, !showHistoryAccess, !notificationPrefs.asked else { return }
        showNotificationsAsk = true
        reportScreen("notifications")
    }

    /// One choice covers every kind: sync alerts, workout reminders and feature news (the prompt names all three).
    func answerNotifications(allow: Bool) async {
        showNotificationsAsk = false
        var granted = false
        if allow { granted = await requestNotificationPermission() }
        let prefs = NotificationPrefs(asked: true, sync: granted, workout: granted, news: granted)
        reportProductEvent("notifications_answered", extra: ["answer": !allow ? "skipped" : (granted ? "allowed" : "denied")])
        notificationPrefs = prefs
        prefs.save(defaults)
        await sendPushSettings()
    }

    /// The single Notifications switch in Settings: on only when iOS allows notifications and KROK may send them.
    var notificationsOn: Bool {
        notificationsAuthorized && (notificationPrefs.sync || notificationPrefs.workout || notificationPrefs.news)
    }

    func setNotifications(on: Bool) async {
        var granted = notificationsAuthorized
        if on && !granted { granted = await requestNotificationPermission() }
        let enabled = on && granted
        let prefs = NotificationPrefs(asked: true, sync: enabled, workout: enabled, news: enabled)
        notificationPrefs = prefs
        prefs.save(defaults)
        await sendPushSettings()
    }

    private func requestNotificationPermission() async -> Bool {
        guard !Self.uiTesting else { return false }
        let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        notificationsAuthorized = granted
        if granted { UIApplication.shared.registerForRemoteNotifications() }
        return granted
    }

    /// Re-reads the permission (it can change in iPhone Settings) and asks iOS for a fresh push token when allowed.
    func refreshNotificationAuthorization() async {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        let allowed = settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
        let changed = allowed != notificationsAuthorized
        notificationsAuthorized = allowed
        if allowed { UIApplication.shared.registerForRemoteNotifications() } else if changed { await sendPushSettings() }
    }

    /// Called when Apple and Firebase hand over the push token (also when it changes).
    func pushTokenReceived(_ token: String) {
        defaults.set(token, forKey: Self.pushTokenKey)
        Task { await sendPushSettings() }
    }

    func notificationOpened(_ type: String) {
        guard ["sync", "workout", "news", "strava"].contains(type) else { return }
        reportProductEvent("notification_opened", extra: ["type": type])
        if type == "strava", phase == .home { showStrava = true }
    }

    /// Sends the choices (and the token while notifications are allowed; otherwise removes it on the server). Best effort.
    private func sendPushSettings() async {
        guard notificationPrefs.asked, phase != .welcome, !isReviewDemo else { return }
        let p = notificationPrefs
        let token = notificationsAuthorized ? defaults.string(forKey: Self.pushTokenKey) : nil
        try? await backend.setPushSettings(token: token, clearToken: !notificationsAuthorized, sync: p.sync, workout: p.workout, news: p.news)
    }

    func setCrashReports(on: Bool) {
        crashReportsOn = on
        defaults.set(!on, forKey: Self.crashReportsOffKey)
        telemetry.setCrashReporting(on)
    }

    /// One event per screen change (repeats of the same screen are not sent again).
    func reportScreen(_ name: String) {
        guard name != lastScreen else { return }
        lastScreen = name
        reportProductEvent("screen_viewed", extra: ["screen": name])
    }

    /// Coarse device facts at most once a week: the region of the phone's locale (the server keeps only a bucket) and the iOS version.
    private func reportDeviceFactsIfDue() {
        let last = defaults.double(forKey: Self.deviceReportedKey)
        guard Date().timeIntervalSince1970 - last > 7 * 86_400, let region = Locale.current.region?.identifier,
              region.count == 2, region.allSatisfy({ $0.isASCII && $0.isUppercase }) else { return }
        defaults.set(Date().timeIntervalSince1970, forKey: Self.deviceReportedKey)
        reportProductEvent("device_reported", extra: ["region": region], osMajor: ProcessInfo.processInfo.operatingSystemVersion.majorVersion)
    }

    /// Log out and Delete All My Data: this phone forgets the notification choices and token (asked again next time).
    private func clearLocalChoices() {
        NotificationPrefs.clear(defaults)
        notificationPrefs = NotificationPrefs()
        defaults.removeObject(forKey: Self.pushTokenKey)
        defaults.removeObject(forKey: WorkoutReminder.assistantKey)
        defaults.removeObject(forKey: Self.requestedServicesKey)
        requestedServices = []
        defaults.removeObject(forKey: Self.copiedQuestionsKey)
        copiedQuestions = []
        askOrderCopied = []
        askPickedDay = nil
        askShown = nil
        askCopiedId = nil
        defaults.removeObject(forKey: Self.seenConnectedKey)
        insightsAskedThisLaunch = false
        showInsightsAsk = false
        showNotificationsAsk = false
    }

    // MARK: App Review mode

    /// Signs in with the reviewer account and opens Home. The account's sample data already lives on the server, so there is
    /// no Apple Health permission, no Apple Account and no upload.
    func signInAsReviewer(email: String, password: String) async -> Bool {
        guard !busy else { return false }
        busy = true
        defer { busy = false }
        do {
            try await backend.signInReviewer(email: email.trimmingCharacters(in: .whitespacesAndNewlines), password: password)
            defaults.set(true, forKey: Self.reviewDemoKey)
            defaults.set(true, forKey: Self.healthConnectedKey)
            defaults.set(false, forKey: Self.pendingAccountKey)
            isReviewDemo = true
            appleAccountLinked = true
            await refreshStatus()
            withMotion(Motion.smooth) { phase = .home }
            return true
        } catch {
            errorMessage = (error as? BackendError)?.errorDescription ?? "Review sign-in failed. Check the email and password."
            return false
        }
    }

    /// Keeps the review session alive and shows the server's view of the sample data.
    private func refreshReviewDemo() async {
        _ = try? await backend.signIn()
        await refreshStatus()
    }

    func exitReviewDemo() async {
        guard isReviewDemo, !busy else { return }
        busy = true
        defer { busy = false }
        await backend.signOut()
        Keychain.removeAll()
        defaults.removeObject(forKey: Self.reviewDemoKey)
        defaults.removeObject(forKey: Self.healthConnectedKey)
        defaults.removeObject(forKey: Self.aiConsentKey)
        defaults.removeObject(forKey: Self.pendingAccountKey)
        status = .empty
        forgetStrava()
        isReviewDemo = false
        appleAccountLinked = false
        started = false
        withMotion(Motion.smooth) { phase = .welcome }
    }

    /// Sign in with Apple from the ••• menu (for accounts that were created before the account page existed).
    func signInWithAppleFromMenu() async {
        guard !busy else { return }
        reportAction("sign_in_menu")
        do {
            let identity = try await appleSignIn.authorize()
            await linkAppleAccount(identity)
        } catch {
            if (error as NSError).code != 1001 { errorMessage = friendly(error) }  // 1001: the person closed Apple's sheet
        }
    }

    func linkAppleAccount(_ result: AppleSignInResult) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        let onboarding = phase == .account
        // Whether the sync was stopped (only when the account changes); otherwise it keeps running during sign-in.
        var stopped = false
        do {
            let allowExisting = phase == .welcome && outbox.pending().isEmpty
            // On the account page the sync is already running on a fresh anonymous account; only that one may be replaced.
            let freshUid = onboarding ? defaults.string(forKey: Self.onboardingUidKey) : nil
            // Linking keeps the same account, so the sync does not wait for it (a running sync can take a minute
            // to stop). Only a restore, which switches to another account, stops the sync first.
            try await backend.linkAppleAccount(result, allowExistingAccount: allowExisting, replacingFreshAccount: freshUid)
            reportProductEvent("apple_linked")
            appleAccountLinked = await backend.hasAppleAccount()
            if let freshUid, let current = try? await backend.signIn(), current != freshUid {
                stopped = true
                // The sync running on the replaced account is thrown away: don't make the person wait for it to wind down.
                await stopSync(waitingAtMost: 3)
                try await startOverOnRestoredAccount()
                defaults.set(current, forKey: Self.syncedUidKey)
            }
            if onboarding {
                defaults.set(false, forKey: Self.pendingAccountKey)
                defaults.removeObject(forKey: Self.onboardingUidKey)
                withMotion(Motion.smooth) { phase = .home }
            }
            Task { await refreshStatus() }
            if stopped { start() }
        } catch {
            errorMessage = friendly(error) + Self.signInDetail(error)
            if stopped, phase != .welcome { start() }
        }
    }

    /// The error code of a failed sign-in (it carries no health data), so a failure can be told apart from a screenshot.
    private static func signInDetail(_ error: Error) -> String {
        if error is AppleSignInError { return "" }
        let ns = error as NSError
        return "\n\n(sign-in: \(ns.domain) \(ns.code))"
    }

    /// Cancels the running sync and waits for it to stop, but never longer than `seconds`.
    private func stopSync(waitingAtMost seconds: Double) async {
        guard let task = syncTask else { return }
        task.cancel()
        syncTask = nil
        await Self.finishWithin(seconds: seconds) { await task.value }
    }

    /// An existing KROK account was restored during onboarding: what this phone had queued belongs to the account that
    /// was just replaced, so the first sync starts again from scratch against the restored one.
    private func startOverOnRestoredAccount() async throws {
        outbox.reset()
        // If this phone synced this account before (Log out keeps its progress) and the server still holds its data,
        // carry on from there instead of reading and sending the whole history again.
        if let account = try? await backend.signIn(), let held = try? await backend.status(), held.typesWithData > 0, !held.deleting,
           outbox.restoreProgress(account: account) {
            telemetry.event("progress_restored")
        }
        await engine.resetStats()
        estimator = SyncEstimator()
        estimate = SyncEstimate()
        progress = SyncProgress(detailsDone: 0, detailsTotal: 0, isSyncing: false)
        started = false
        try await backend.registerDevice(timeZone: TimeZone.current.identifier)
        try await backend.setCategories(consent.enabled.sorted())
        telemetry.event("account_restored")
    }

    /// Turns an error into something a person can act on.
    static func message(for error: Error) -> String {
        if let e = error as? LocalizedError, let d = e.errorDescription { return d }
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain { return "You appear to be offline. Try again when you're connected." }
        // HealthKit error 3 at the permission step ("Failed to look up source with bundle identifier") comes
        // from the phone's Health database losing track of the app, e.g. after reinstalling; a restart fixes it.
        if ns.domain == "com.apple.healthkit" && ns.code == 3 {
            return "Apple Health couldn't set up KROK (this can happen after reinstalling). Restart your iPhone, then open KROK and try again."
        }
        if ns.domain == "com.firebase.functions" {
            switch ns.code {
            case 8: return "Too many attempts. Please wait a while and try again."
            case 9: return ns.localizedDescription  // e.g. "This account is being deleted."
            case 14: return "KROK's servers can't be reached right now. Try again in a moment."
            default: break
            }
        }
        return "Something went wrong. Please try again."
    }

    private func friendly(_ error: Error) -> String { Self.message(for: error) }
}



extension AppModel {
    func reloadDiagnosticReports() { let store = DiagnosticReportStore(); if !suiteRunning { store.recoverInterrupted() }; store.prune(); suiteReports = store.reports() }
    func deleteDiagnosticReport(_ report: DiagnosticRunReport) {
        let store = DiagnosticReportStore()
        for file in store.files(report.id) { try? FileManager.default.removeItem(at: file) }
        try? FileManager.default.removeItem(at: store.root.appendingPathComponent(report.id + "-private"))
        if suiteReport?.id == report.id { suiteReport = nil }; reloadDiagnosticReports()
    }
    func stopDiagnosticSuite() { suiteTask?.cancel() }
    func recordNextSync() {
        let previous = syncTask; previous?.cancel()
        syncTask = Task { await previous?.value; guard !Task.isCancelled else { return }; captureNextSync = true; await syncNow() }
    }
    func runDiagnosticSuite(deep: Bool, real: Bool, retain: Bool, resume: DiagnosticRunReport? = nil, variants: [DiagnosticVariant]? = nil) {
        guard !benchmarkRunning, Theme.isInternalBuild else { return }
        benchmarkRunning = true; suiteRunning = true; showDiagnostics = true; suiteReport = resume
        UIApplication.shared.isIdleTimerDisabled = true
        let scope = self.scope, categories = self.enabledCategories
        suiteTask = Task {
            syncTask?.cancel(); await syncTask?.value; syncTask = nil
            do {
                try await engine.pauseForDiagnostic()
                var options = DiagnosticSuite.Options(); options.deep = deep; options.resume = resume; options.keepCaptures = retain; options.variants = variants
                let upload: (any Uploader)?
                if real || resume?.configuration["realTransfer"] == "requested" || resume?.configuration["realTransfer"] == "running" {
                    guard let firebase = backend as? FirebaseBackend, let expected = defaults.string(forKey: Self.syncedUidKey) else { throw BackendError.notSignedIn }
                    upload = FirebaseDiagnosticUploader(backend: firebase, expectedUID: expected)
                } else { upload = nil }
                let completed = try await DiagnosticSuite.run(scope: scope, categories: categories, options: options, sourceFactory: { HealthKitSource(scope: $0) }, realUploader: upload) { report in
                    Task { @MainActor in if self.suiteRunning { self.suiteReport = report } }
                }
                self.suiteReport = completed
            } catch {
                if let current = suiteReport?.id, let saved = DiagnosticReportStore().reports().first(where: { $0.id == current }) { suiteReport = saved }
                if suiteReport == nil { var r = DiagnosticRunReport(); r.text = "Could not start: " + ((error as? DiagnosticSuite.DiagnosticFailure)?.description ?? "\((error as NSError).domain) \((error as NSError).code)"); r.status = "paused"; suiteReport = r } }
            await engine.resumeAfterDiagnostic()
            suiteRunning = false; benchmarkRunning = false; suiteTask = nil
            UIApplication.shared.isIdleTimerDisabled = false; reloadDiagnosticReports()
        }
    }
}
