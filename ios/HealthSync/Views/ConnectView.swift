import SwiftUI

/// Home: the big rotating number, how far the sync is, and the two assistants to connect.
struct ConnectView: View {
    @EnvironmentObject var model: AppModel
    @State private var selected: AIProvider?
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
                .refreshable { await model.pullToRefresh() }
            }
            if pinFooter {
                footer.padding(.horizontal, Theme.margin)
            }
        }
        .background(homeBackground.ignoresSafeArea())
        .sheet(isPresented: $model.showConnections, onDismiss: { model.considerNotificationsAsk() }) {
            ConnectionsView().environmentObject(model)
        }
        .sheet(isPresented: $model.showYourAI, onDismiss: { model.considerNotificationsAsk() }) {
            ConnectionsView(aiOnly: true).environmentObject(model)
        }
        .sheet(isPresented: $model.showTryAsking) {
            TryAskingView().environmentObject(model)
        }
        .sheet(isPresented: $model.showDiagnostics, onDismiss: { if !model.suiteRunning { model.start() } }) { DiagnosticsView().environmentObject(model) }
        .sheet(item: $selected, onDismiss: { model.considerNotificationsAsk() }) { provider in
            SetupSheet(provider: provider)
        }
        .sheet(isPresented: $model.showNotificationsAsk) {
            NotificationsPromptView()
                .environmentObject(model)
                .interactiveDismissDisabled()
        }
        .sheet(isPresented: $model.showSettings) {
            SettingsView().environmentObject(model)
        }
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
        }
    }

    // MARK: Pieces

    private var topBar: some View {
        HStack {
            Wordmark()
            if model.connectionsOffered && syncPhaseDone {
                SyncStateBadge().padding(.leading, 10)
            }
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
            // Kept in place (just hidden) while the picker is open, so it does not count up from 0 again afterwards.
            HeroMetricView(metrics: heroMetrics, compact: activeEdition != nil)
                .opacity(editingGoal ? 0 : 1)
                .frame(maxHeight: editingGoal ? 0 : nil)
                .clipped()
                .accessibilityHidden(editingGoal)
            Spacer(minLength: activeEdition == nil ? 40 : 32)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .motion(Motion.smooth, value: activeEdition != nil)
    }

    /// Three assistants share one row with names only ("ChatGPT", "Claude", "Gemini"). When the names don't fit
    /// (large text sizes), they stack as full-width "Connect …" pills instead of being cut off.
    @ViewBuilder private var providerButtons: some View {
        if model.providers.count > 2 {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    ForEach(model.providers) { provider in
                        ProviderPill(provider: provider, setUp: model.isSetUp(provider), compact: true) { model.reportAction("assistant_\(provider.id)"); selected = provider }
                    }
                }
                VStack(spacing: 12) {
                    ForEach(model.providers) { provider in
                        ProviderPill(provider: provider, setUp: model.isSetUp(provider)) { model.reportAction("assistant_\(provider.id)"); selected = provider }
                    }
                }
            }
        } else {
            HStack(spacing: 12) {
                ForEach(model.providers) { provider in
                    ProviderPill(provider: provider, setUp: model.isSetUp(provider)) { model.reportAction("assistant_\(provider.id)"); selected = provider }
                }
            }
        }
    }

    /// The new Home (flag on): a faint tint so the glass buttons read as glass; otherwise plain white as before.
    @ViewBuilder private var homeBackground: some View {
        if model.connectionsOffered {
            ZStack {
                Theme.background
                RadialGradient(colors: [Color(red: 0.933, green: 0.945, blue: 0.973), .clear], center: .bottomTrailing, startRadius: 0, endRadius: 520)
            }
        } else {
            Theme.background
        }
    }

    /// The first sync is over and there is data: the sync state can move beside the logo (new Home only).
    private var syncPhaseDone: Bool {
        let p = model.progress
        if p.stepsTotal > 0 && !p.historyComplete { return false }
        if p.historyComplete && model.status.typesWithData == 0 && model.status.registered { return false }
        return model.uploadFinished || p.historyComplete
    }

    @ViewBuilder private var footer: some View {
        if model.connectionsOffered { hubFooter } else { classicFooter }
    }

    /// The new Home (docs/integrations/connections-hub.md): Try asking, Your AI (the main button), Connections (secondary).
    /// Warnings that need the person (sync issue, limited history, no data, the first sync) stay here as before.
    private var hubFooter: some View {
        VStack(alignment: .leading, spacing: 0) {
            progressView(compact: true)
                .opacity(editingGoal ? 0 : 1)
                .frame(maxHeight: editingGoal ? 0 : nil)
                .clipped()
                .accessibilityHidden(editingGoal)
            if showRecentReady {
                Text(Copy.Home.recentReady)
                    .smallText()
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 24)
            }
            if let ai = model.assistantsSetUp.first, !model.tryAskingGroups.isEmpty {
                TryAskingCard(assistant: ai).padding(.top, 16)
            }
            YourAIButton().padding(.top, 12)
            ConnectionsButton().padding(.top, 10).padding(.bottom, 16)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var classicFooter: some View {
        VStack(alignment: .leading, spacing: 0) {
            progressView(compact: false)
                .opacity(editingGoal ? 0 : 1)
                .frame(maxHeight: editingGoal ? 0 : nil)
                .clipped()
                .accessibilityHidden(editingGoal)
            if showRecentReady {
                Text(Copy.Home.recentReady)
                    .smallText()
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 24)
            }
            providerButtons
            .padding(.top, showRecentReady ? 16 : 24)
            .padding(.bottom, showServices ? 0 : 24)
            // Strava, Final Surge and Intervals.icu: small outlined chips under the assistant buttons, a lesser action.
            // One row; with large text it scrolls sideways and the last chip is cut off at the edge, so it reads as swipeable.
            if showServices {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        if model.stravaOffered {
                            StravaPill(status: model.strava ?? .notConnected, waiting: !model.stravaPendingTypes.isEmpty) { model.showStrava = true }
                        }
                        if model.finalSurgeOffered {
                            FinalSurgePill(status: model.finalSurge ?? .notConnected) { model.reportAction("final_surge_chip"); model.showFinalSurge = true }
                        }
                        if model.intervalsOffered {
                            IntervalsPill(status: model.intervals ?? .notConnected) { model.reportAction("intervals_chip"); model.showIntervals = true }
                        }
                    }
                }
                .scrollIndicators(.never)
                .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                // Runs to the screen edges, starting in line with the buttons above.
                .contentMargins(.horizontal, Theme.margin, for: .scrollContent)
                .padding(.horizontal, -Theme.margin)
                .padding(.top, 12)
                .padding(.bottom, 16)
                .accessibilityIdentifier("servicesRow")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// While the first sync runs and recent workouts are already readable: the nudge above the connect buttons.
    private var showRecentReady: Bool {
        let p = model.progress
        return p.stepsTotal > 0 && !p.historyComplete && p.recentReady
    }

    private var heroMetrics: [HeroMetric] {
        HeroMetrics.make(stats: model.progress.stats, workoutsUploaded: model.progress.detailsTotal, historyStart: model.status.historyStart)
    }

    /// Sync state under the number: the four lines, what is being read and the time left while syncing, otherwise how things stand.
    /// `compact` (new Home): once synced, "Up to date" sits beside the logo instead, so only the warnings stay here.
    @ViewBuilder private func progressView(compact: Bool) -> some View {
        let p = model.progress
        VStack(alignment: .leading, spacing: 0) {
            if p.stepsTotal > 0 && !p.historyComplete {
                StepBar(lines: p.lines)
                Text(p.headline)
                    .bodyText(.semibold)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 16)
                Text("\(model.estimate.text) · \(Copy.Home.keepOpen)")
                    .smallText()
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 2)
                    .accessibilityIdentifier("syncEstimate")
            } else if p.historyComplete && model.status.typesWithData == 0 && model.status.registered {
                Text(Copy.Home.noData).bodyText(.semibold)
                Text(Copy.Home.noDataDetail)
                    .smallText()
                    .foregroundStyle(Theme.muted)
                    .padding(.top, 2)
            } else if (model.uploadFinished || p.historyComplete) && compact {
                EmptyView()
            } else if model.uploadFinished || p.historyComplete {
                // "Up to date" means the last check found everything on the phone already visible to the AI; the time re-renders as it ages.
                TimelineView(.periodic(from: .now, by: 15)) { context in
                    let status = SyncStatus.lines(lastChecked: p.lastCheckedAt, checking: model.isChecking, failed: model.syncIssue != nil, now: context.date)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(status.title)
                            .bodyText(.semibold)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(status.detail)
                            .smallText()
                            .foregroundStyle(Theme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 2)
                            .accessibilityIdentifier("syncStatus")
                    }
                }
            } else {
                // Upload hasn't begun: the first line is already loading.
                StepBar(lines: p.lines)
                Text(Copy.Home.gettingReady).bodyText(.semibold)
                    .padding(.top, 16)
            }
            if let issue = model.syncIssue {
                Label(issue, systemImage: "exclamationmark.triangle.fill")
                    .smallText()
                    .foregroundStyle(Theme.ink)
                    .padding(.top, 12)
                    .accessibilityIdentifier("syncIssue")
            }
            // iOS 27 "Past 30 Days": stays until the person shares everything in Settings; opens the steps.
            if let from = p.limitedFrom {
                Button { model.openHistoryAccess() } label: {
                    Label {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(Copy.History.homeLine(Copy.History.date(from)))
                                .fixedSize(horizontal: false, vertical: true)
                            Text("\(Copy.History.homeAction) ›").fontWeight(.semibold)
                        }
                    } icon: {
                        Image(systemName: "exclamationmark.triangle.fill")
                    }
                    .smallText()
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.top, 12)
                .accessibilityHint(Copy.History.title)
                .accessibilityIdentifier("historyLimited")
            }
        }
        .motion(Motion.smooth, value: model.uploadFinished)
        .motion(Motion.smooth, value: p.historyComplete)
        .motion(Motion.snappy, value: model.syncIssue)
        .motion(Motion.snappy, value: p.limitedFrom)
    }

    /// Any of Strava, Final Surge or Intervals.icu offered to this account.
    private var showServices: Bool { model.stravaOffered || model.finalSurgeOffered || model.intervalsOffered }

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

/// Final Surge as a chip under the assistants: a green dot once connected, an orange mark to sign in again, "+" to connect.
struct FinalSurgePill: View {
    let status: FinalSurgeStatus
    let action: () -> Void

    private var ok: Bool { status.connected && !status.needsReconnect }

    var body: some View {
        Button(action: action) {
            ServiceChipLabel(name: Copy.FinalSurge.name, mark: ok ? .connected : status.needsReconnect ? .attention : .add)
        }
        .buttonStyle(ServiceChipStyle())
        .accessibilityLabel(ok ? "\(Copy.FinalSurge.name), \(Copy.Home.connected)" : status.needsReconnect ? Copy.FinalSurge.reconnectRow : Copy.FinalSurge.connectRow)
        .accessibilityHint("Opens your training plan settings")
        .accessibilityIdentifier("finalSurge")
    }
}

/// Intervals.icu as a chip, like Final Surge: green dot, orange mark (connect again) or "+".
struct IntervalsPill: View {
    let status: IntervalsStatus
    let action: () -> Void

    private var ok: Bool { status.connected && !status.needsReconnect }

    var body: some View {
        Button(action: action) {
            ServiceChipLabel(name: Copy.Intervals.name, mark: ok ? .connected : status.needsReconnect ? .attention : .add)
        }
        .buttonStyle(ServiceChipStyle())
        .accessibilityLabel(ok ? "\(Copy.Intervals.name), \(Copy.Home.connected)" : status.needsReconnect ? Copy.Intervals.reconnectRow : Copy.Intervals.connectRow)
        .accessibilityHint("Opens your Intervals.icu settings")
        .accessibilityIdentifier("intervals")
    }
}

/// The small green dot that means "connected" on Home, the same on the assistant buttons and the chips.
struct ConnectedDot: View {
    var body: some View {
        Circle().fill(Color.green).frame(width: 8, height: 8).accessibilityHidden(true)
    }
}

/// Inside a chip: the mark on the left (green dot, orange mark or "+"), then the service's name.
struct ServiceChipLabel: View {
    enum Mark { case connected, attention, add }
    let name: String
    let mark: Mark

    var body: some View {
        HStack(spacing: 7) {
            switch mark {
            case .connected:
                ConnectedDot()
            case .attention:
                Image(systemName: "exclamationmark.circle.fill").font(.system(size: 14)).foregroundStyle(.orange)
            case .add:
                Image(systemName: "plus").font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.muted)
            }
            Text(name).lineLimit(1).fixedSize()
        }
        .accessibilityHidden(true)
    }
}

/// A small outlined chip (40 pt tall, 44 pt to tap): clearly lesser than the filled assistant buttons above it.
struct ServiceChipStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .smallText(.medium)
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 14)
            .frame(minHeight: 40)
            .background(Capsule().fill(configuration.isPressed ? Theme.surface : Theme.background))
            .overlay(Capsule().strokeBorder(Theme.track, lineWidth: 1))
            .padding(.vertical, 2)
            .contentShape(Rectangle())
            .opacity(isEnabled ? 1 : 0.5)
            .motion(Motion.press, value: configuration.isPressed)
    }
}

/// Strava as a chip that just says "Strava": a green dot once connected, an orange mark when it needs the person
/// (connect again, a question waiting), "+" to connect. VoiceOver reads the full sentence.
struct StravaPill: View {
    let status: StravaStatus
    let waiting: Bool
    let action: () -> Void

    private var ok: Bool { status.connected && !status.needsReconnect && !waiting }
    private var label: String {
        if !status.connected { return Copy.Strava.connectRow }
        if status.needsReconnect { return Copy.Strava.reconnectRow }
        if waiting { return Copy.Strava.pendingRow }
        return Copy.Strava.name
    }

    private var needsAttention: Bool { status.connected && (status.needsReconnect || waiting) }

    var body: some View {
        Button(action: action) {
            ServiceChipLabel(name: Copy.Strava.name, mark: ok ? .connected : needsAttention ? .attention : .add)
        }
        .buttonStyle(ServiceChipStyle())
        .accessibilityLabel(ok ? "\(Copy.Strava.name), \(Copy.Home.connected)" : label)
        .accessibilityHint("Opens your Strava settings")
        .accessibilityIdentifier("strava")
    }
}

/// One assistant as a pill: "Connect Claude" (or just "Claude" when three share a row) until it is set up, then a grey
/// pill with a small green dot and its name.
struct ProviderPill: View {
    let provider: AIProvider
    let setUp: Bool
    var compact = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            if setUp {
                HStack(spacing: 8) {
                    ConnectedDot()
                        .transition(.scale(scale: 0.4).combined(with: .opacity))
                    Text(provider.name)
                        .lineLimit(1)
                        .minimumScaleFactor(compact ? 0.7 : 0.8)
                }
            } else {
                Text(compact ? provider.name : Copy.Home.connect(provider.name))
                    .lineLimit(1)
                    .minimumScaleFactor(compact ? 0.7 : 0.8)
            }
        }
        .buttonStyle(PillButtonStyle(kind: setUp ? .secondary : .primary, horizontalPadding: compact ? 8 : 12))
        .motion(Motion.bouncy, value: setUp)
        .accessibilityLabel(setUp ? "\(provider.name), \(Copy.Home.connected)" : Copy.Home.connect(provider.name))
        .accessibilityHint(setUp ? "Shows connection details" : "Opens setup steps")
        .accessibilityValue(setUp ? "Set up" : "Not set up")
        .accessibilityIdentifier("provider.\(provider.id)")
    }
}
