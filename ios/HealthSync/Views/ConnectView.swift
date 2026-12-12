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
        .background(Theme.background.ignoresSafeArea())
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
                    Button { model.showSettings = true } label: { Label(Copy.Menu.settings, systemImage: "gearshape") }
                        .accessibilityIdentifier("settingsMenu")
                }
                Link(destination: Theme.supportURL) { Label(Copy.Menu.help, systemImage: "questionmark.circle") }
                Link(destination: Theme.privacyURL) { Label(Copy.Menu.privacy, systemImage: "hand.raised") }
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
                        Button { confirmLogOut = true } label: { Label(Copy.Menu.logOut, systemImage: "rectangle.portrait.and.arrow.right") }
                    }
                    Button { confirmDelete = true } label: { Label(Copy.Menu.deleteAll, systemImage: "trash") }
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

    private var footer: some View {
        VStack(alignment: .leading, spacing: 0) {
            progress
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
            HStack(spacing: 12) {
                ForEach(model.providers) { provider in
                    ProviderPill(provider: provider, setUp: model.isSetUp(provider)) { selected = provider }
                }
            }
            .padding(.top, showRecentReady ? 16 : 24)
            .padding(.bottom, model.finalSurgeOffered || model.stravaOffered ? 4 : 24)
            // Training plan and Strava: quiet text links under the assistant buttons (each under one pill).
            if model.finalSurgeOffered || model.stravaOffered {
                HStack(spacing: 12) {
                    if model.finalSurgeOffered {
                        FinalSurgePill(status: model.finalSurge ?? .notConnected) { model.showFinalSurge = true }
                    }
                    if model.stravaOffered {
                        StravaPill(status: model.strava ?? .notConnected, waiting: !model.stravaPendingTypes.isEmpty) { model.showStrava = true }
                    }
                }
                .padding(.bottom, 16)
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
    @ViewBuilder private var progress: some View {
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

/// Final Surge as a quiet link under the assistants: "Final Surge ›", "Final Surge ✓", or an orange mark to sign in again.
struct FinalSurgePill: View {
    let status: FinalSurgeStatus
    let action: () -> Void

    private var ok: Bool { status.connected && !status.needsReconnect }

    var body: some View {
        Button(action: action) {
            LinkLabel(name: Copy.FinalSurge.name, mark: ok ? .done : status.needsReconnect ? .attention : .open)
        }
        // A quiet text link: a lesser action than the assistant buttons above it.
        .buttonStyle(QuietLinkStyle())
        .accessibilityLabel(ok ? "\(Copy.FinalSurge.name), \(Copy.Home.connected)" : status.needsReconnect ? Copy.FinalSurge.reconnectRow : Copy.FinalSurge.connectRow)
        .accessibilityHint("Opens your training plan settings")
        .accessibilityIdentifier("finalSurge")
    }
}

/// The name of a lesser link on Home, then a check mark (connected), an orange mark (needs the person) or a chevron (not set up).
struct LinkLabel: View {
    enum Mark { case done, attention, open }
    let name: String
    let mark: Mark

    var body: some View {
        HStack(spacing: 6) {
            Text(name).lineLimit(1).minimumScaleFactor(0.8)
            switch mark {
            case .done:
                Image(systemName: "checkmark.circle.fill").font(.system(size: 15)).foregroundStyle(Theme.ink)
            case .attention:
                Image(systemName: "exclamationmark.circle.fill").font(.system(size: 15)).foregroundStyle(.orange)
            case .open:
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold))
            }
        }
        .accessibilityHidden(true)
    }
}

/// Strava as a quiet link that just says "Strava": with a check mark once connected, an orange mark when it needs the person
/// (connect again, a question waiting). VoiceOver reads the full sentence.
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
            LinkLabel(name: Copy.Strava.name, mark: ok ? .done : needsAttention ? .attention : .open)
        }
        .buttonStyle(QuietLinkStyle())
        .accessibilityLabel(ok ? "\(Copy.Strava.name), \(Copy.Home.connected)" : label)
        .accessibilityHint("Opens your Strava settings")
        .accessibilityIdentifier("strava")
    }
}

/// One assistant as a half-width pill: "Connect Claude" until it is set up, then its name and a check mark.
struct ProviderPill: View {
    let provider: AIProvider
    let setUp: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            if setUp {
                HStack(spacing: 8) {
                    Text(provider.name)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                    CheckBadge(size: 22)
                        .transition(.scale(scale: 0.4).combined(with: .opacity))
                }
            } else {
                Text(Copy.Home.connect(provider.name))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
        }
        .buttonStyle(PillButtonStyle(kind: setUp ? .secondary : .primary, horizontalPadding: 12))
        .motion(Motion.bouncy, value: setUp)
        .accessibilityLabel(setUp ? "\(provider.name), \(Copy.Home.connected)" : Copy.Home.connect(provider.name))
        .accessibilityHint(setUp ? "Shows connection details" : "Opens setup steps")
        .accessibilityValue(setUp ? "Set up" : "Not set up")
        .accessibilityIdentifier("provider.\(provider.id)")
    }
}

