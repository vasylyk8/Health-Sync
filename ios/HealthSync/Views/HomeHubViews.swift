import SwiftUI
import UIKit

/// The new Home's pieces (docs/integrations/plans/connections-hub.md, "Home"), shown only when the server switches them on.

/// One line under the KROK logo. Rotates through the sync state and a few facts every few seconds; anything that needs the
/// person stops the rotation and stays, in orange, until it is fixed (HomeStatus). A tap shows the full status, opens the
/// history-access steps, or opens Connections.
struct HomeStatusLine: View {
    @EnvironmentObject var model: AppModel
    let facts: [String]
    @State private var detail: (title: String, text: String)?
    @State private var showDetail = false
    @State private var rotationStart = Date(timeIntervalSinceReferenceDate: 0)

    static let interval: TimeInterval = 4

    var body: some View {
        TimelineView(.periodic(from: .now, by: Self.interval)) { context in
            let status = model.pulling ? HomeStatus(tone: .neutral, texts: [Copy.StatusLine.checking], tap: nil) : HomeStatus.make(inputs(now: context.date))
            // Counted from the last pull, so a finished check shows its result ("Up to date · checked just now") first.
            let index = Int(context.date.timeIntervalSince(rotationStart) / Self.interval) % max(1, status.texts.count)
            let text = status.texts.isEmpty ? "" : status.texts[index]
            Button { tap(status.tap) } label: {
                HStack(spacing: 7) {
                    // Pull to refresh: the dot turns into the spinner, on the line it will update.
                    if model.pulling {
                        ProgressView().controlSize(.mini).tint(Theme.muted).frame(width: 8, height: 8)
                            .accessibilityIdentifier("homeStatusSpinner")
                    } else {
                        Circle().fill(color(status.tone)).frame(width: 8, height: 8)
                    }
                    ZStack(alignment: .leading) {
                        Text(text)
                            .captionText()
                            .foregroundStyle(status.tone == .problem ? Color(red: 0.76, green: 0.25, blue: 0.05) : Theme.muted)
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                            .id(text)
                            .transition(.opacity)
                    }
                    .animation(.easeInOut(duration: 0.35), value: text)
                    Spacer(minLength: 0)
                }
                .frame(minHeight: 32)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(status.tap == nil)
            // VoiceOver reads everything at once instead of a line that changes under it.
            .accessibilityLabel(status.texts.joined(separator: ". "))
            .accessibilityIdentifier("homeStatus")
        }
        .onChange(of: model.pulling) { _, pulling in if !pulling { rotationStart = Date() } }
        .popover(isPresented: $showDetail) {
            VStack(alignment: .leading, spacing: 2) {
                Text(detail?.title ?? "").bodyText(.semibold)
                Text(detail?.text ?? "").smallText().foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("syncStatus")
            }
            .padding(16)
            .frame(maxWidth: 320, alignment: .leading)
            .presentationCompactAdaptation(.popover)
        }
    }

    private func inputs(now: Date) -> HomeStatus.Inputs {
        let p = model.progress
        let firstSync = p.stepsTotal > 0 && !p.historyComplete
        return HomeStatus.Inputs(
            firstSync: firstSync ? .init(headline: p.headline, estimate: model.estimate.text) : nil,
            recentReady: p.recentReady,
            notStarted: !firstSync && !model.uploadFinished && !p.historyComplete,
            noData: p.historyComplete && model.status.typesWithData == 0 && model.status.registered,
            syncIssue: model.syncIssue,
            limitedFrom: p.limitedFrom.map { Copy.History.date($0) },
            needsYou: ServiceCatalog.all.first { model.connectionState($0).needsYou }?.name,
            lines: SyncStatus.lines(lastChecked: p.lastCheckedAt, checking: model.isChecking, failed: model.syncIssue != nil, now: now),
            facts: facts)
    }

    private func tap(_ tap: HomeStatus.Tap?) {
        guard let tap else { return }
        model.reportAction("sync_state")
        switch tap {
        case .detail(let title, let text):
            detail = (title, text)
            showDetail = true
        case .history:
            model.openHistoryAccess()
        case .connections:
            model.showConnections = true
        }
    }

    private func color(_ tone: HomeStatus.Tone) -> Color {
        switch tone {
        case .ok: return .green
        case .neutral: return Theme.track
        case .problem: return .orange
        }
    }
}

/// The hero: a question picked for this person (TryAsking.pick), big and bold, with a copy icon. Swipe sideways for the
/// next one; the dots show which. Before an AI is connected it is a preview: no copy icon.
struct AskHero: View {
    @EnvironmentObject var model: AppModel
    let assistants: [AIProvider]
    @State private var current: String?
    @State private var copied = false

    var body: some View {
        let questions = model.askQuestions()
        let shown = questions.first { $0.id == current } ?? questions[0]
        VStack(alignment: .leading, spacing: 0) {
            Text(label).sectionLabel()
            HStack(alignment: .top, spacing: 8) {
                ScrollView(.horizontal) {
                    HStack(alignment: .top, spacing: 0) {
                        ForEach(questions) { q in
                            Text("“\(q.text)”")
                                .titleText()
                                .tracking(-0.4)
                                .foregroundStyle(Theme.ink)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .topLeading)
                                .containerRelativeFrame(.horizontal)
                                .id(q.id)
                        }
                    }
                    .scrollTargetLayout()
                }
                .scrollTargetBehavior(.paging)
                .scrollPosition(id: $current)
                .scrollIndicators(.never)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(shown.text)
                .accessibilityHint(questions.count > 1 ? Copy.TryAsking.swipeHint : "")
                .accessibilityAdjustableAction { direction in step(direction == .increment ? 1 : -1, in: questions) }
                .accessibilityIdentifier("askQuestion")
                if !assistants.isEmpty {
                    Button {
                        model.copyQuestion(shown)
                        Haptics.success()
                        copied = true
                        Task { try? await Task.sleep(for: .seconds(Self.copiedSeconds)); copied = false }
                    } label: {
                        Image(systemName: copied ? "checkmark" : "doc.on.doc")
                            .font(.system(size: 18, weight: .regular))
                            .foregroundStyle(Theme.ink)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(copied ? Copy.TryAsking.copied : Copy.TryAsking.copy)
                    .accessibilityIdentifier("askCopy")
                }
            }
            .padding(.top, 8)
            if copied && !assistants.isEmpty {
                // After copying, the way to the AI (owner, 14 Dec 2026): a small link for a few seconds, nothing else on screen.
                openLinks.padding(.top, 14).transition(.opacity)
            } else if questions.count > 1 {
                HStack(spacing: 5) {
                    ForEach(questions) { q in
                        Circle().fill(q.id == shown.id ? Theme.ink : Theme.track).frame(width: 5, height: 5)
                    }
                }
                .padding(.top, 14)
                .accessibilityHidden(true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(.easeInOut(duration: 0.25), value: copied)
        .onChange(of: current) { _, _ in copied = false }
    }

    /// How long "Copied · Open Claude ↗" stays after a copy.
    static let copiedSeconds: Double = 6

    /// "Copied · Open Claude ↗"; with two or three AIs "Copied · Open in Claude ↗ ChatGPT ↗".
    private var openLinks: some View {
        HStack(spacing: 10) {
            Text(assistants.count == 1 ? Copy.TryAsking.copiedDot : Copy.TryAsking.copiedOpenIn)
                .smallText().foregroundStyle(Theme.muted)
            ForEach(assistants) { ai in
                Button { model.openAssistant(ai) } label: {
                    Text("\(assistants.count == 1 ? Copy.TryAsking.open(ai.name) : ai.name) ↗")
                        .smallText(.semibold).foregroundStyle(Theme.ink)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Copy.TryAsking.open(ai.name))
                .accessibilityIdentifier("openAI.\(ai.id)")
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
    }

    private var label: String {
        switch assistants.count {
        case 0: return Copy.TryAsking.headerNone
        case 1: return Copy.TryAsking.header(assistants[0].name)
        default: return Copy.TryAsking.headerMany
        }
    }

    private func step(_ by: Int, in questions: [AskQuestion]) {
        guard let i = questions.firstIndex(where: { $0.id == (current ?? questions[0].id) }) else { return }
        let next = min(max(i + by, 0), questions.count - 1)
        withAnimation { current = questions[next].id }
    }
}

/// Home's one button before any AI is set up: "Connect your AI" opens Connections (AI assistants are its first group).
/// Once the first AI is set up, Home shows ConnectionsButton instead, for good (owner, 14 Dec 2026).
struct ConnectYourAIButton: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        Button {
            model.reportAction("connect_your_ai")
            model.showConnections = true
        } label: {
            Text(Copy.Connections.connectYourAI).blackButtonLabel()
        }
        .buttonStyle(PressStyle())
        .accessibilityIdentifier("connectYourAI")
    }
}

private extension View {
    func blackButtonLabel() -> some View {
        font(.system(size: 17, weight: .semibold))
            .foregroundStyle(Theme.buttonText)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: Theme.pillHeight)
            .background(Theme.buttonFill, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
}

/// Home's button once an AI is set up: "Connections" with small logos of what is on (Apple Health, the AIs, the services)
/// and "N on"; something needs the person: an orange dot and "1 needs you".
struct ConnectionsButton: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        let needs = model.connectionsNeedYou
        let right = model.connectionsSummary
        Button {
            model.reportAction("connections_open")
            model.showConnections = true
        } label: {
            HStack(spacing: 8) {
                Text(Copy.Connections.title).bodyText().foregroundStyle(Theme.ink)
                Spacer(minLength: 8)
                if needs {
                    Circle().fill(Color.orange).frame(width: 8, height: 8)
                } else {
                    HStack(spacing: 4) {
                        ServiceTile(tile: .health, size: 22)
                        ForEach(Array(tiles.prefix(3).enumerated()), id: \.offset) { ServiceTile(tile: .letter($0.element), size: 22) }
                    }
                }
                Text("\(right) ›").smallText().foregroundStyle(Theme.muted).lineLimit(1).fixedSize()
            }
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, minHeight: Theme.pillHeight)
            .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .glassSurface(cornerRadius: 18)
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel("\(Copy.Connections.title), \(right)")
        .accessibilityIdentifier("connectionsButton")
    }

    /// The AIs set up, then the services on (names; each tile shows the first letter until real logos go in).
    private var tiles: [String] { model.assistantsSetUp.map(\.name) + model.servicesOn.map(\.name) }
}

/// A slight press for the big Home buttons, like the pills.
private struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .brightness(configuration.isPressed ? -0.04 : 0)
            .motion(Motion.press, value: configuration.isPressed)
            .onChange(of: configuration.isPressed) { _, pressed in if pressed { Haptics.soft() } }
    }
}

/// Pull to refresh on Home. The classic Home keeps the system spinner. The new Home shows no spinner under the status line
/// (owner, 14 Dec 2026): pulling past a short distance starts the check, and the status line's dot turns into the spinner
/// ("Checking for new data…") until it finishes.
struct HomePullToRefresh: ViewModifier {
    @EnvironmentObject var model: AppModel
    let statusLineSpinner: Bool
    @State private var armed = true
    @State private var maxPulled: CGFloat = -999
    @State private var lastPulled: CGFloat = -999

    /// How far the page has to be pulled down to start a check.
    static let threshold: CGFloat = 70

    func body(content: Content) -> some View {
        if statusLineSpinner {
            content
                .coordinateSpace(name: "homePull")
                .overlay(alignment: .bottomLeading) {
                    if ProcessInfo.processInfo.arguments.contains("-pullDebug") {
                        Text("pull \(Int(maxPulled)) \(Int(lastPulled))").font(.caption).accessibilityIdentifier("pullDebug")
                    }
                }
                .onPreferenceChange(PullOffsetKey.self) { pulled in
                    lastPulled = pulled
                    maxPulled = max(maxPulled, pulled)
                    if armed, pulled > Self.threshold, !model.pulling {
                        armed = false
                        Haptics.soft()
                        Task { await model.pullToRefresh() }
                    } else if pulled < 4 {
                        armed = true
                    }
                }
        } else {
            content.refreshable { await model.pullToRefresh() }
        }
    }
}

/// Put behind the scrolling content: reports how far it has been pulled down (HomePullToRefresh).
struct PullProbe: View {
    var body: some View {
        GeometryReader { geo in
            Color.clear.preference(key: PullOffsetKey.self, value: geo.frame(in: .named("homePull")).minY)
        }
    }
}

private struct PullOffsetKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}
