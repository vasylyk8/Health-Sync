import BackgroundTasks
import FirebaseCore
import FirebaseMessaging
import SwiftUI
import UIKit
import UserNotifications

@main
struct HealthSyncApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    private let benchMode = ProcessInfo.processInfo.arguments.contains("-healthBench")

    init() {
        let args = ProcessInfo.processInfo.arguments
        let uiTesting = args.contains("-uiTesting")
        let scope = HealthTypes.scope(HealthTypes.loadCoverage())
        let backend: Backend
        let source: HealthSource
        let telemetry: Telemetry
        let stravaHealth: StravaHealth
        let stravaStore: StravaPushStore
        let intervalsStore: StravaPushStore
        let xertStore: StravaPushStore
        let rwgpsStore: StravaPushStore
        let nolioStore: StravaPushStore
        let xhaleStore: StravaPushStore
        let mmtStore: StravaPushStore
        let mmfStore: StravaPushStore
        if uiTesting || args.contains("-healthBench") || !FirebaseBackend.configure() {
            let fake = FakeBackend(appleLinked: uiTesting && args.contains("-appleLinked"), autoSetUp: !(uiTesting && args.contains("-noAutoSetUp")))
            // UI-test screenshots of Settings with "Help us build a better KROK" offered.
            if uiTesting && args.contains("-insightsOffered") { fake.insights = InsightsStatus(on: false, offered: true, askAgain: false) }
            if uiTesting && args.contains("-finalSurge") { fake.finalSurge = .notConnected }
            if uiTesting && args.contains("-strava") { fake.strava = .notConnected }
            if uiTesting && args.contains("-intervals") { fake.intervals = .notConnected }
            if uiTesting && args.contains("-intervalsConnected") { fake.intervals = FakeBackend.intervalsConnected }
            if uiTesting && args.contains("-intervalsWellness") {
                var s = FakeBackend.intervalsConnected
                s.wellnessOffered = true
                s.canSendWellness = true
                s.wellness = .defaults
                fake.intervals = s
            }
            if uiTesting && args.contains("-lyfta") { fake.lyfta = .notConnected }
            if uiTesting && args.contains("-lyftaConnected") { fake.lyfta = FakeBackend.lyftaConnected }
            if uiTesting && args.contains("-intervalsSendOff") {
                var s = FakeBackend.intervalsConnected
                s.canSend = false
                fake.intervals = s
            }
            if uiTesting && args.contains("-intervalsPlanOff") {
                var s = FakeBackend.intervalsConnected
                s.canReadPlan = false
                fake.intervals = s
            }
            if uiTesting && args.contains("-intervalsReconnect") {
                fake.intervals = IntervalsStatus(offered: true, connected: true, status: "reconnect", errorCode: nil, lastSyncAt: nil, planned: 0)
            }
            if uiTesting && args.contains("-polar") { fake.polar = .notConnected }
            if uiTesting && args.contains("-polarConnected") { fake.polar = FakeBackend.polarConnected }
            if uiTesting && args.contains("-polarPartial") { fake.polar = FakeBackend.polarPartial }
            if uiTesting && args.contains("-polarReconnect") { fake.polar = FakeBackend.polarReconnect }
            if uiTesting && args.contains("-concept2") { fake.concept2 = .notConnected }
            if uiTesting && args.contains("-concept2Connected") { fake.concept2 = FakeBackend.concept2Connected }
            if uiTesting && args.contains("-concept2Reconnect") {
                fake.concept2 = Concept2Status(offered: true, connected: true, status: "reconnect", errorCode: nil, lastSyncAt: nil, workouts: 0)
            }
            if uiTesting && args.contains("-withings") { fake.withings = .notConnected }
            if uiTesting && args.contains("-withingsConnected") { fake.withings = FakeBackend.withingsConnected }
            if uiTesting && args.contains("-withingsReconnect") {
                fake.withings = WithingsStatus(offered: true, connected: true, status: "reconnect", errorCode: nil, lastSyncAt: nil, workouts: 0, days: 0)
            }
            if uiTesting && args.contains("-googleHealth") { fake.googleHealth = .notConnected }
            if uiTesting && args.contains("-googleHealthConnected") { fake.googleHealth = FakeBackend.googleHealthConnected }
            if uiTesting && args.contains("-airthings") { fake.airthings = .notConnected }
            if uiTesting && args.contains("-airthingsConnected") { fake.airthings = FakeBackend.airthingsConnected }
            if uiTesting && args.contains("-wahoo") { fake.wahoo = .notConnected }
            if uiTesting && args.contains("-wahooConnected") { fake.wahoo = FakeBackend.wahooConnected }
            if uiTesting && args.contains("-wahooReconnect") {
                fake.wahoo = WahooStatus(offered: true, connected: true, status: "reconnect", errorCode: nil, lastSyncAt: nil, workouts: 0, days: 0)
            }
            if uiTesting && args.contains("-suunto") { fake.suunto = .notConnected }
            if uiTesting && args.contains("-suuntoConnected") { fake.suunto = FakeBackend.suuntoConnected }
            if uiTesting && args.contains("-suuntoReconnect") {
                fake.suunto = SuuntoStatus(offered: true, connected: true, status: "reconnect", errorCode: nil, lastSyncAt: nil, workouts: 0, days: 0)
            }
            if uiTesting && args.contains("-garmin") { fake.garmin = .notConnected }
            if uiTesting && args.contains("-garminConnected") { fake.garmin = FakeBackend.garminConnected }
            if uiTesting && args.contains("-xert") { fake.xert = .notConnected }
            if uiTesting && args.contains("-xertConnected") { fake.xert = FakeBackend.xertConnected }
            if uiTesting && args.contains("-xertReconnect") {
                fake.xert = XertStatus(offered: true, connected: true, status: "reconnect", errorCode: "forbidden", connectedAt: Date().timeIntervalSince1970 * 1000, connVersion: 1, send: .defaults, recent: [], recentDays: 365, recentMax: 200)
            }
            if uiTesting && args.contains("-rwgps") { fake.rwgps = .notConnected }
            if uiTesting && args.contains("-rwgpsConnected") { fake.rwgps = FakeBackend.rwgpsConnected }
            if uiTesting && args.contains("-rwgpsReconnect") {
                fake.rwgps = RideWithGPSStatus(offered: true, connected: true, status: "reconnect", errorCode: "forbidden", connectedAt: Date().timeIntervalSince1970 * 1000, connVersion: 1, send: .defaults, recent: [], recentDays: 365, recentMax: 200)
            }
            if uiTesting && args.contains("-nolio") { fake.nolio = .notConnected }
            if uiTesting && args.contains("-nolioConnected") { fake.nolio = FakeBackend.nolioConnected }
            if uiTesting && args.contains("-nolioReconnect") {
                fake.nolio = NolioStatus(offered: true, connected: true, status: "reconnect", errorCode: "forbidden", connectedAt: Date().timeIntervalSince1970 * 1000, connVersion: 1, send: .defaults, recent: [], recentDays: 365, recentMax: 200)
            }
            if uiTesting && args.contains("-xhale") { fake.xhale = .notConnected }
            if uiTesting && args.contains("-xhaleConnected") { fake.xhale = FakeBackend.xhaleConnected }
            if uiTesting && args.contains("-xhaleReconnect") {
                fake.xhale = TrainXhaleStatus(offered: true, connected: true, status: "reconnect", errorCode: "forbidden", connectedAt: Date().timeIntervalSince1970 * 1000, connVersion: 1, send: .defaults, recent: [], recentDays: 365, recentMax: 200)
            }
            if uiTesting && args.contains("-mmt") { fake.mmt = .notConnected }
            if uiTesting && args.contains("-mmtConnected") { fake.mmt = FakeBackend.mmtConnected }
            if uiTesting && args.contains("-mmtReconnect") {
                fake.mmt = MapMyTracksStatus(offered: true, connected: true, status: "reconnect", errorCode: "forbidden", connectedAt: Date().timeIntervalSince1970 * 1000, connVersion: 1, send: .defaults, recent: [], recentDays: 365, recentMax: 200)
            }
            if uiTesting && args.contains("-mmf") { fake.mmf = .notConnected }
            if uiTesting && args.contains("-mmfConnected") { fake.mmf = FakeBackend.mmfConnected }
            if uiTesting && args.contains("-mmfReconnect") {
                fake.mmf = MapMyFitnessStatus(offered: true, connected: true, status: "reconnect", errorCode: "forbidden", connectedAt: Date().timeIntervalSince1970 * 1000, connVersion: 1, send: .defaults, recent: [], recentDays: 365, recentMax: 200)
            }
            if uiTesting && args.contains("-finalSurgeSyncing") {
                fake.finalSurge = FinalSurgeStatus(offered: true, connected: true, status: "syncing", errorCode: nil, lastSyncAt: nil, planned: 0, shareWithAI: true)
            }
            if uiTesting && args.contains("-connections") { fake.connections = ConnectionsStatus(offered: true) }
            if uiTesting && args.contains("-exportOffered") { fake.export = ExportStatus(offered: true) }
            if uiTesting && args.contains("-watchOffered") { fake.watch = WatchQueueStatus(offered: true, pending: args.contains("-watchWaiting") ? 1 : 0) }
            if uiTesting && args.contains("-stravaConnected") {
                fake.strava = StravaStatus(offered: true, connected: true, status: "ok", connectedAt: Date().timeIntervalSince1970 * 1000, connGen: 1,
                                           settings: .defaults, recent: [])
            }
            if uiTesting && args.contains("-claudeSetUp") { fake.presetSetUp("claude") }
            if uiTesting && args.contains("-geminiSetUp") { fake.presetSetUp("gemini") }
            if uiTesting && args.contains("-chatgptSetUp") { fake.presetSetUp("chatgpt") }
            if uiTesting && args.contains("-antigravitySetUp") { fake.presetSetUp("antigravity") }
            if uiTesting && args.contains("-museSetUp") { fake.presetSetUp("muse") }
            if uiTesting && args.contains("-perplexitySetUp") { fake.presetSetUp("perplexity") }
            if uiTesting && args.contains("-grokSetUp") { fake.presetSetUp("grok") }
            if uiTesting && args.contains("-manusSetUp") { fake.presetSetUp("manus") }
            if uiTesting && args.contains("-notionSetUp") { fake.presetSetUp("notion") }
            if uiTesting && args.contains("-codexSetUp") { fake.presetSetUp("codex") }
            if uiTesting && args.contains("-claudecodeSetUp") { fake.presetSetUp("claudecode") }
            if uiTesting && args.contains("-cursorSetUp") { fake.presetSetUp("cursor") }
            if uiTesting && args.contains("-geminicliSetUp") { fake.presetSetUp("geminicli") }
            if uiTesting && args.contains("-openclawSetUp") { fake.presetSetUp("openclaw") }
            if uiTesting && args.contains("-hermesSetUp") { fake.presetSetUp("hermes") }
            if uiTesting && args.contains("-devagentSetUp") { fake.presetSetUp("devagent") }
            if uiTesting && args.contains("-stravaFull") { fake.strava = .notConnected; fake.stravaFull = true }
            backend = fake
            source = FakeHealthSource()
            telemetry = NoTelemetry()
            stravaHealth = FakeStravaHealth()
            stravaStore = MemoryStravaPushStore()
            intervalsStore = MemoryStravaPushStore()
            xertStore = MemoryStravaPushStore()
            rwgpsStore = MemoryStravaPushStore()
            nolioStore = MemoryStravaPushStore()
            xhaleStore = MemoryStravaPushStore()
            mmtStore = MemoryStravaPushStore()
            mmfStore = MemoryStravaPushStore()
        } else {
            backend = FirebaseBackend()
            source = HealthKitSource(scope: scope)
            telemetry = FirebaseTelemetry()
            stravaHealth = HealthKitStravaHealth()
            stravaStore = FileStravaPushStore()
            intervalsStore = FileStravaPushStore(folder: "intervals")
            xertStore = FileStravaPushStore(folder: "xert")
            rwgpsStore = FileStravaPushStore(folder: "rwgps")
            nolioStore = FileStravaPushStore(folder: "nolio")
            xhaleStore = FileStravaPushStore(folder: "xhale")
            mmtStore = FileStravaPushStore(folder: "mmt")
            mmfStore = FileStravaPushStore(folder: "mmf")
        }
        let defaults = uiTesting ? UserDefaults(suiteName: "uitest-\(UUID().uuidString)")! : .standard
        #if DEBUG
        if uiTesting && args.contains("-seedDiagnosticReports") { DiagnosticReportStore.seedSamples() }
        #endif
        if uiTesting && args.contains("-onboarded") { defaults.set(true, forKey: AppModel.healthConnectedKey) }
        if uiTesting && args.contains("-accountPending") {
            defaults.set(true, forKey: AppModel.healthConnectedKey)
            defaults.set(true, forKey: AppModel.pendingAccountKey)
        }
        let outboxRoot = uiTesting ? FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString) : Outbox.defaultRoot()
        let model = AppModel(backend: backend, source: source, outbox: Outbox(root: outboxRoot), scope: scope, telemetry: telemetry, defaults: defaults,
                             stravaHealth: stravaHealth, stravaStore: stravaStore, intervalsStore: intervalsStore, xertStore: xertStore, rwgpsStore: rwgpsStore, nolioStore: nolioStore, xhaleStore: xhaleStore, mmtStore: mmtStore, mmfStore: mmfStore)
        model.workoutRemindersEnabled = backend is FirebaseBackend
        // UI tests: a runner, with a run that ended two hours ago when asked (Home's "right now" question).
        if uiTesting {
            // One fixed run two hours before launch: the same workout on every check, as on a real phone.
            let recentRun = args.contains("-recentRun") ? TryAskingSignals.LastWorkout(kind: .run, end: Date().addingTimeInterval(-7200)) : nil
            model.askWorkoutsReader = { ([.run], recentRun) }
            if args.contains("-slowPull") { model.pullMinWait = 5 }
            if args.contains("-watchNotAsked") { model.watchPermissionForTesting = .notAsked }
            if args.contains("-watchAllowed") { model.watchPermissionForTesting = .allowed }
        }
        AppDelegate.onPushToken = { [weak model] token in model?.pushTokenReceived(token) }
        AppDelegate.onNotificationOpened = { [weak model] type in model?.notificationOpened(type) }
        AppDelegate.onWatchWake = { [weak model] in await model?.watchWake() }
        // HealthKit background delivery can relaunch the app without ever showing a scene.
        model.startObservers()
        // Lets iOS give the app time to finish uploading workout details in the background.
        if !uiTesting {
            BGTaskScheduler.shared.register(forTaskWithIdentifier: AppModel.backgroundTaskId, using: nil) { task in
                let work = Task { @MainActor in
                    await model.syncNow(trigger: "background")
                    task.setTaskCompleted(success: true)
                }
                task.expirationHandler = {
                    work.cancel()
                    task.setTaskCompleted(success: false)
                }
            }
        }
        if !uiTesting {
            BackgroundTaskRegistry.shared.refreshRegistered = true
            BGTaskScheduler.shared.register(forTaskWithIdentifier: AppModel.refreshTaskId, using: nil) { task in
                let work = Task { @MainActor in
                    await model.runBackgroundRefresh()
                    task.setTaskCompleted(success: true)
                }
                task.expirationHandler = {
                    work.cancel()
                    task.setTaskCompleted(success: false)
                }
            }
        }
        _model = StateObject(wrappedValue: model)
    }

    var body: some Scene {
        WindowGroup {
            #if DEBUG
            if benchMode {
                BenchView()
            } else {
                RootView()
                    .environmentObject(model)
                    .tint(Theme.accent)
            }
            #else
            RootView()
                .environmentObject(model)
                .tint(Theme.accent)
            #endif
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { model.stopDiagnosticSuite(); model.stopSyncComparison(reason: "KROK left the foreground or the phone locked") }
            if phase == .active, !benchMode { model.start() }
            if phase == .background { model.flushStats(); model.appBackgrounded() }
        }
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        Group {
            // One onboarding view for both pages, so the questions keep scrolling when the page changes.
            if model.phase == .home {
                ConnectView()
                    .transition(.opacity.combined(with: .scale(scale: 0.985)))
            } else {
                OnboardingView(startOnAccount: model.phase == .account)
                    .transition(.opacity)
            }
        }
        .background(Theme.background.ignoresSafeArea())
        // "Help us build a better KROK" on Home (right after sign-up, and for existing users), when the server asks.
        .sheet(isPresented: $model.showInsightsAsk) {
            InsightsConsentView()
                .environmentObject(model)
                .interactiveDismissDisabled()
        }
        // The one-question card for top users ("What should we build next?"), when the server asks.
        .sheet(isPresented: $model.showTopUserAsk) {
            TopUserAskView()
                .environmentObject(model)
                .interactiveDismissDisabled()
        }
        // iOS 27 "Past 30 Days": what it means and the taps to share everything (Home, once by itself, then from its line).
        .sheet(isPresented: $model.showHistoryAccess, onDismiss: { model.historyAccessClosed() }) {
            HistoryAccessView().environmentObject(model)
        }
        // "Message us" (the speech-bubble button on Home).
        .sheet(isPresented: $model.showMessageUs) {
            MessageUsView().environmentObject(model)
        }
        .alert("Something went wrong", isPresented: Binding(get: { model.errorMessage != nil }, set: { if !$0 { model.errorMessage = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.errorMessage ?? "")
        }
    }
}

/// Push notifications: hands Apple's device token to Firebase Messaging (the app-delegate proxy is off), passes the
/// resulting token to the app, shows notifications while KROK is open and reports which kind was tapped.
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate, MessagingDelegate {
    @MainActor static var onPushToken: ((String) -> Void)?
    @MainActor static var onNotificationOpened: ((String) -> Void)?
    /// A silent push asking the phone to pick up planned workouts for the Apple Watch.
    @MainActor static var onWatchWake: (() async -> Void)?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        if FirebaseApp.app() != nil { Messaging.messaging().delegate = self }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        guard FirebaseApp.app() != nil else { return }
        let messaging = Messaging.messaging()
        if messaging.delegate == nil { messaging.delegate = self }
        messaging.apnsToken = deviceToken
        // Also ask directly, in case the delegate was set after Firebase already had the token.
        messaging.token { token, _ in
            guard let token else { return }
            Task { @MainActor in AppDelegate.onPushToken?(token) }
        }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

    /// Silent pushes (no text, no sound). Only "watch" is acted on: queued planned workouts for the Apple Watch.
    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any],
                     fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        guard userInfo["type"] as? String == "watch" else { completionHandler(.noData); return }
        Task { @MainActor in
            await AppDelegate.onWatchWake?()
            completionHandler(.newData)
        }
    }

    /// Called with the Firebase token once it exists and whenever it changes.
    nonisolated func messaging(_ messaging: Messaging, didReceiveRegistrationToken fcmToken: String?) {
        guard let fcmToken else { return }
        Task { @MainActor in AppDelegate.onPushToken?(fcmToken) }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        let type = response.notification.request.content.userInfo["type"] as? String ?? ""
        Task { @MainActor in AppDelegate.onNotificationOpened?(type) }
        completionHandler()
    }
}
