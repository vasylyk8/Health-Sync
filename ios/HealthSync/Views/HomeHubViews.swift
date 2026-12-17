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

/// The hero: a prompt picked for this person (TryAsking.pick), big and bold. Under it, on one line, "Copy prompt" and the
/// dots; swipe sideways for the next one. After copying, the button turns into "Open Claude ↗" (several AIs: one link
/// each) and stays until the person swipes (owner, canvas "Home C", 15 Dec 2026). Before an AI is connected it is a
/// preview: no copy button.
struct AskHero: View {
    @EnvironmentObject var model: AppModel
    let assistants: [AIProvider]
    // Kept on the model, not in the view: Home redraws during a check (pull to refresh, coming back to the app), and the
    // prompt on screen and its Open links must survive that.
    private var current: Binding<String?> { $model.askShown }
    /// Each prompt's height, so the paging row is as tall as the prompt on screen and "Copy prompt" sits right under it.
    @State private var heights: [String: CGFloat] = [:]

    var body: some View {
        let questions = model.askQuestions()
        let shown = questions.first { $0.id == model.askShown } ?? questions[0]
        let copied = model.askCopiedId == shown.id
        VStack(alignment: .leading, spacing: 0) {
            Text(label).sectionLabel()
            ScrollView(.horizontal) {
                HStack(alignment: .top, spacing: 0) {
                    ForEach(questions) { q in
                        Text("“\(q.text)”")
                            .promptText()
                            .tracking(-0.5)
                            .foregroundStyle(Theme.ink)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .topLeading)
                            .background(GeometryReader { g in Color.clear.preference(key: PromptHeights.self, value: [q.id: g.size.height]) })
                            .containerRelativeFrame(.horizontal)
                            .id(q.id)
                    }
                }
                .scrollTargetLayout()
            }
            .frame(height: heights[shown.id], alignment: .top)
            .onPreferenceChange(PromptHeights.self) { heights = $0 }
            .animation(.easeInOut(duration: 0.2), value: shown.id)
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: current)
            .scrollIndicators(.never)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(shown.text)
            .accessibilityHint(questions.count > 1 ? Copy.TryAsking.swipeHint : "")
            .accessibilityAdjustableAction { direction in step(direction == .increment ? 1 : -1, in: questions) }
            .accessibilityIdentifier("askQuestion")
            .padding(.top, 8)
            HStack(spacing: 12) {
                if !assistants.isEmpty {
                    if copied { openLinks.transition(.opacity) } else { copyButton(shown).transition(.opacity) }
                }
                Spacer(minLength: 0)
                if questions.count > 1 && !(copied && assistants.count > 1) {
                    HStack(spacing: 5) {
                        ForEach(questions) { q in
                            Circle().fill(q.id == shown.id ? Theme.ink : Theme.track).frame(width: 5, height: 5)
                        }
                    }
                    .accessibilityHidden(true)
                }
            }
            .frame(minHeight: 44)
            .padding(.top, 16)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(.easeInOut(duration: 0.2), value: copied)
        // A swipe ends the Open links; so does a re-pick (a new day or a new workout), as the links belong to that prompt.
        .onChange(of: model.askShown) { _, _ in model.askCopiedId = nil }
    }

    private func copyButton(_ shown: AskQuestion) -> some View {
        Button {
            model.copyQuestion(shown)
            Haptics.success()
            model.askCopiedId = shown.id
            UIAccessibility.post(notification: .announcement, argument: Copy.TryAsking.copied)
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "doc.on.doc").font(.system(size: 15, weight: .regular))
                Text(Copy.TryAsking.copy).smallText(.semibold)
            }
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 16)
            .frame(height: 40)
            .background(Color.white, in: Capsule())
            .overlay(Capsule().strokeBorder(Color.black.opacity(0.12), lineWidth: 0.5))
            .shadow(color: .black.opacity(0.06), radius: 2, y: 1)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(Copy.TryAsking.copy)
        .accessibilityIdentifier("askCopy")
    }

    /// The order approved on the canvas ("Home C"): Claude, ChatGPT, Gemini.
    private var linkOrder: [AIProvider] {
        let order = ["claude", "chatgpt", "gemini", "antigravity", "muse", "perplexity", "grok", "manus", "notion", "codex", "claudecode", "cursor", "geminicli", "openclaw", "hermes", "devagent"]
        return assistants.sorted { (order.firstIndex(of: $0.id) ?? 99) < (order.firstIndex(of: $1.id) ?? 99) }
    }

    /// "Open Claude ↗"; with two or three AIs "Open Claude ↗ ChatGPT ↗ Gemini ↗", all in the same bold text.
    private var openLinks: some View {
        HStack(spacing: 14) {
            if assistants.count > 1 {
                Text(Copy.TryAsking.openWord).smallText(.semibold).foregroundStyle(Theme.ink).accessibilityHidden(true)
            }
            ForEach(linkOrder) { ai in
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
        assistants.isEmpty ? Copy.TryAsking.headerNone : Copy.TryAsking.header
    }

    private func step(_ by: Int, in questions: [AskQuestion]) {
        guard let i = questions.firstIndex(where: { $0.id == (model.askShown ?? questions[0].id) }) else { return }
        let next = min(max(i + by, 0), questions.count - 1)
        withAnimation { model.askShown = questions[next].id }
    }
}

private struct PromptHeights: PreferenceKey {
    static let defaultValue: [String: CGFloat] = [:]
    static func reduce(value: inout [String: CGFloat], nextValue: () -> [String: CGFloat]) { value.merge(nextValue()) { $1 } }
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
                        ForEach(Array(tiles.prefix(3).enumerated()), id: \.offset) { ServiceTile(tile: $0.element, size: 22) }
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

    /// The AIs set up, then the services on, as logo tiles.
    private var tiles: [ConnectionRow.Tile] { model.assistantsSetUp.map(\.tile) + model.servicesOn.map(\.tile) }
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
/// ("Checking for new data…") until it finishes. The pull is read from the scroll view itself (iOS 18 and later); on
/// iOS 17 the new Home keeps the system spinner too.
struct HomePullToRefresh: ViewModifier {
    @EnvironmentObject var model: AppModel
    let statusLineSpinner: Bool
    @State private var armed = true

    /// How far the page has to be pulled down to start a check.
    static let threshold: CGFloat = 70

    func body(content: Content) -> some View {
        if #available(iOS 18, *), statusLineSpinner {
            content
                .onScrollGeometryChange(for: CGFloat.self) { geo in
                    -(geo.contentOffset.y + geo.contentInsets.top)
                } action: { _, pulled in
                    pulledTo(pulled)
                }
        } else {
            content.refreshable { await model.pullToRefresh() }
        }
    }

    private func pulledTo(_ pulled: CGFloat) {
        if armed, pulled > Self.threshold, !model.pulling {
            armed = false
            Haptics.soft()
            Task { await model.pullToRefresh() }
        } else if pulled < 4 {
            armed = true
        }
    }
}
