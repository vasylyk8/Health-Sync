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

    static let interval: TimeInterval = 4

    var body: some View {
        TimelineView(.periodic(from: .now, by: Self.interval)) { context in
            let status = HomeStatus.make(inputs(now: context.date))
            let index = Int(context.date.timeIntervalSinceReferenceDate / Self.interval) % max(1, status.texts.count)
            let text = status.texts.isEmpty ? "" : status.texts[index]
            Button { tap(status.tap) } label: {
                HStack(spacing: 7) {
                    Circle().fill(color(status.tone)).frame(width: 8, height: 8)
                    ZStack(alignment: .leading) {
                        Text(text)
                            .font(.footnote.weight(.medium))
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
            Text(label)
                .font(.footnote.weight(.semibold))
                .tracking(0.3)
                .foregroundStyle(Theme.muted)
                .accessibilityAddTraits(.isHeader)
            HStack(alignment: .top, spacing: 8) {
                ScrollView(.horizontal) {
                    HStack(alignment: .top, spacing: 0) {
                        ForEach(questions) { q in
                            Text("“\(q.text)”")
                                .font(.title.weight(.semibold))
                                .tracking(-0.4)
                                .foregroundStyle(assistants.isEmpty ? Theme.ink : Color.black)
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
                        Task { try? await Task.sleep(for: .seconds(2)); copied = false }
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
            if questions.count > 1 {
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
        .onChange(of: current) { _, _ in copied = false }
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

/// The main button. No AI: "Connect your AI". One: "Open Claude ↗". Two or three: one button each, side by side, in the
/// AI list's fixed order; each opens that AI in one tap. Adding or removing an AI lives in Connections.
struct AIButtons: View {
    @EnvironmentObject var model: AppModel
    let assistants: [AIProvider]

    var body: some View {
        if assistants.isEmpty {
            Button {
                model.reportAction("your_ai_open")
                model.showYourAI = true
            } label: {
                Text(Copy.Connections.connectYourAI).blackButtonLabel()
            }
            .buttonStyle(PressStyle())
            .accessibilityIdentifier("connectYourAI")
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { buttons }
                VStack(spacing: 10) { buttons }
            }
        }
    }

    @ViewBuilder private var buttons: some View {
        ForEach(assistants) { ai in
            Button { model.openAssistant(ai) } label: {
                HStack(spacing: 6) {
                    Text(assistants.count == 1 ? Copy.TryAsking.open(ai.name) : ai.name).lineLimit(1)
                    Image(systemName: "arrow.up.right").font(.system(size: 13, weight: .semibold)).accessibilityHidden(true)
                }
                .blackButtonLabel()
            }
            .buttonStyle(PressStyle())
            .accessibilityLabel(Copy.TryAsking.open(ai.name))
            .accessibilityIdentifier("openAI.\(ai.id)")
        }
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

/// The secondary button under the AI: "Connections" with small logos. What is on and "N on"; nothing connected yet: faded
/// logos of what can be added and "Add"; something needs the person: an orange dot and "1 needs you".
struct ConnectionsButton: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        let needs = model.connectionsNeedYou
        let on = model.servicesOn
        let addable = ServiceCatalog.all.filter { $0.sheet != nil && model.connectionState($0) == .notConnected }
        let right = needs || !on.isEmpty || addable.isEmpty ? model.connectionsSummary : Copy.Connections.add
        Button {
            model.reportAction("connections_open")
            model.showConnections = true
        } label: {
            HStack(spacing: 8) {
                Text(Copy.Connections.title).bodyText(.medium).foregroundStyle(Color.black)
                Spacer(minLength: 8)
                if needs {
                    Circle().fill(Color.orange).frame(width: 8, height: 8)
                } else if on.isEmpty {
                    HStack(spacing: 4) { ForEach(addable.prefix(3)) { ServiceTile(tile: .letter($0.name), size: 22) } }.opacity(0.45)
                } else {
                    HStack(spacing: 4) {
                        ServiceTile(tile: .health, size: 22)
                        ForEach(on.prefix(3)) { ServiceTile(tile: .letter($0.name), size: 22) }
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
