import SwiftUI

/// Home: the big rotating number, how far the sync is, and the two assistants to connect.
struct ConnectView: View {
    @EnvironmentObject var model: AppModel
    @State private var confirmDelete = false
    @State private var confirmLogOut = false
    @State private var confirmComparison = false
    /// The race medal's finish-time picker is open (the number and sync status step aside).
    @State private var editingGoal = false

    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.openURL) private var openURL

    /// With the largest text sizes everything scrolls together (the fixed bottom part would not fit on screen).
    private var pinFooter: Bool { !typeSize.isAccessibilitySize }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            HomeStatusLine(facts: HomeStatus.facts(heroMetrics)).padding(.horizontal, Theme.margin)
            // Pull to refresh moves only the art at the top; the sync status and the buttons stay put underneath.
            GeometryReader { geo in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        art
                        if !pinFooter { footer }
                    }
                    .padding(.horizontal, Theme.margin)
                    .frame(minHeight: geo.size.height)
                }
                .scrollBounceBehavior(.always, axes: .vertical)
                .scrollIndicators(.never)
                // Scrolling the finish-time picker must not drag the page into a refresh.
                .scrollDisabled(editingGoal)
                .modifier(HomePullToRefresh(statusLineSpinner: true))
            }
            if pinFooter {
                footer.padding(.horizontal, Theme.margin)
            }
        }
        .background(homeBackground.ignoresSafeArea())
        .sheet(isPresented: $model.showConnections, onDismiss: { model.considerNotificationsAsk() }) {
            ConnectionsView().environmentObject(model)
        }
        .sheet(isPresented: $model.showDiagnostics, onDismiss: { if !model.suiteRunning { model.start() } }) { DiagnosticsView().environmentObject(model) }
        .sheet(isPresented: $model.showNotificationsAsk) {
            NotificationsPromptView()
                .environmentObject(model)
                .interactiveDismissDisabled()
        }
        .sheet(isPresented: $model.showSettings) {
            SettingsView().environmentObject(model)
        }
        // Opened from a notification (Strava's question) or from Connections' own flows.
        .sheet(isPresented: $model.showFinalSurge) {
            FinalSurgeSheet().environmentObject(model)
        }
        .sheet(isPresented: $model.showStrava) {
            StravaSheet().environmentObject(model)
        }
        .sheet(isPresented: $model.showIntervals) {
            IntervalsSheet().environmentObject(model)
        }
        .sheet(isPresented: $model.showBenchmark, onDismiss: { model.finishSpeedTest() }) {
            speedTest
        }
        .confirmationDialog(Copy.LogOut.title, isPresented: $confirmLogOut, titleVisibility: .visible) {
            Button(Copy.LogOut.confirm) { Task { await model.logOut() } }
        } message: {
            Text(Copy.LogOut.message)
        }
        .confirmationDialog(Copy.Delete.title, isPresented: $confirmDelete, titleVisibility: .visible) {
            Button(Copy.Delete.confirm, role: .destructive) { Task { await model.deleteAllData() } }
        } message: {
            Text(Copy.Delete.message)
        }
        .alert("Compare initial sync?", isPresented: $confirmComparison) {
            Button("Start comparison") { model.runSyncComparison() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Reads your history with 1, 2 and 4 daily reads, twice each. Allow 20–40 minutes, plus cooling. Keep KROK open and unlocked. Uploads are simulated locally; your synced data is retained.")
        }
        .task {
            model.reportScreen("home")
            await model.refreshStatus()
            model.considerPrompts()
            await model.refreshAskWorkouts()
        }
        // Every finished check (opening the app, pull to refresh, returning to it): a new workout can be the first question.
        .onChange(of: model.progress.lastCheckedAt) { _, _ in
            Task { await model.refreshAskWorkouts() }
        }
    }

    // MARK: Pieces

    private var topBar: some View {
        HStack {
            Wordmark()
            Spacer()
            // "Message us": questions, problems and ideas, to the left of the ••• menu.
            Button { model.openMessageUs() } label: {
                // Drawn a little lighter than the ••• so the KROK wordmark stays the strongest thing in the bar.
                Image(systemName: "bubble.left")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(Theme.ink)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(Copy.Feedback.menu)
            .accessibilityIdentifier("messageUsButton")
            Menu {
                if !model.isReviewDemo {
                    Button { model.reportAction("settings"); model.showSettings = true } label: { Label(Copy.Menu.settings, systemImage: "gearshape") }
                        .accessibilityIdentifier("settingsMenu")
                }
                // Buttons that open the same pages as links did, so the tap can be counted.
                Button { model.reportAction("help"); openURL(Theme.supportURL) } label: { Label(Copy.Menu.help, systemImage: "questionmark.circle") }
                Button { model.reportAction("privacy"); openURL(Theme.privacyURL) } label: { Label(Copy.Menu.privacy, systemImage: "hand.raised") }
                if !model.appleAccountLinked && !model.isReviewDemo {
                    Button { Task { await model.signInWithAppleFromMenu() } } label: { Label(Copy.Menu.signIn, systemImage: "person.crop.circle") }
                }
                if Theme.isInternalBuild {
                    Button { model.showDiagnostics = true } label: { Label("Sync diagnostics", systemImage: "waveform.path.ecg") }
                    Button { model.runSpeedTest() } label: { Label(Copy.Menu.speedTest, systemImage: "speedometer") }
                    Button { confirmComparison = true } label: { Label("Compare initial sync", systemImage: "arrow.left.arrow.right") }
                }
                if model.isReviewDemo {
                    Button { Task { await model.exitReviewDemo() } } label: { Label(Copy.Review.exit, systemImage: "rectangle.portrait.and.arrow.right") }
                        .accessibilityIdentifier("exitReview")
                } else {
                    if model.appleAccountLinked {
                        Button { model.reportAction("log_out_menu"); confirmLogOut = true } label: { Label(Copy.Menu.logOut, systemImage: "rectangle.portrait.and.arrow.right") }
                    }
                    Button { model.reportAction("delete_menu"); confirmDelete = true } label: { Label(Copy.Menu.deleteAll, systemImage: "trash") }
                }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 20, weight: .semibold))
                    .foregroundStyle(Theme.ink)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(Copy.Home.moreLabel)
            .accessibilityIdentifier("moreMenu")
        }
        .padding(.leading, Theme.margin)
        .padding(.trailing, Theme.margin - 10)
        .frame(height: 44)
    }

    /// The race medal (if a special edition is showing and the upload is done) replaces the big number as the
    /// main art; the number then shrinks and moves down above the buttons.
    private var activeEdition: SpecialEdition? { model.uploadFinished ? model.edition : nil }

    /// The main art (the big number, or the medal) floats in the scrolling part; what is happening (sync state) and what to
    /// do about it (the connect buttons) sit together in `footer` at the bottom.
    private var art: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let edition = activeEdition {
                Spacer(minLength: 8)
                EditionMedalView(edition: edition, editing: $editingGoal)
                    .transition(.opacity)
                Spacer(minLength: editingGoal ? 0 : 40)
            } else {
                Spacer(minLength: 24)
            }
            // The question is the hero; the facts the number cycled through are on the status line.
            if activeEdition == nil {
                AskHero(assistants: model.assistantsSetUp)
                Spacer(minLength: 40)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .motion(Motion.smooth, value: activeEdition != nil)
    }

    /// A faint tint so the glass buttons read as glass.
    private var homeBackground: some View {
        ZStack {
            Theme.background
            RadialGradient(colors: [Color(red: 0.933, green: 0.945, blue: 0.973), .clear], center: .bottomTrailing, startRadius: 0, endRadius: 520)
        }
    }

    private var footer: some View { hubFooter }

    /// The new Home (docs/integrations/plans/connections-hub.md, "Home"): the AI button(s), then Connections. The sync state and
    /// every warning that needs the person are on the status line under the logo (HomeStatusLine).
    private var hubFooter: some View {
        // One button (owner, 14 Dec 2026): "Connect your AI" until the first AI is set up, then Connections for good.
        Group {
            if model.assistantsSetUp.isEmpty { ConnectYourAIButton() } else { ConnectionsButton() }
        }
        .padding(.top, 8)
        .padding(.bottom, 16)
        .frame(maxWidth: .infinity)
    }

    private var heroMetrics: [HeroMetric] {
        HeroMetrics.make(stats: model.progress.stats, workoutsUploaded: model.progress.detailsTotal, historyStart: model.status.historyStart)
    }

    private var speedTest: some View {
        NavigationStack {
            ScrollView {
                Text(model.benchmarkText)
                    .font(.caption.monospaced())
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding()
            }
            .navigationTitle(model.benchmarkTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if !model.benchmarkRunning { ShareLink("Share", item: model.benchmarkText) }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if model.comparisonRunning { Button("Stop") { model.stopSyncComparison() } }
                    else if model.benchmarkRunning { ProgressView() } else { Button("Done") { model.showBenchmark = false } }
                }
            }
        }
        .interactiveDismissDisabled(model.benchmarkRunning)
    }
}

/// The small green dot that means "connected" on Home, the same on the assistant buttons and the chips.
struct ConnectedDot: View {
    var body: some View {
        Circle().fill(Color.green).frame(width: 8, height: 8).accessibilityHidden(true)
    }
}
