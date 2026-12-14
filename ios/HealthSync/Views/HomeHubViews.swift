import SwiftUI
import UIKit

/// The new Home's pieces (docs/integrations/connections-hub.md), shown only when the server switches them on.

/// Beside the KROK logo once the first sync is done: green "Up to date", grey "Checking…", orange "Waiting to sync".
/// The same rules as the status lines it replaces (SyncStatus.lines); a tap shows the full lines.
struct SyncStateBadge: View {
    @EnvironmentObject var model: AppModel
    @State private var showDetail = false

    enum Tone: Equatable { case ok, checking, problem }

    /// What the badge shows for the lines Home would otherwise print.
    static func badge(_ lines: SyncStatus.Lines, issue: Bool) -> (tone: Tone, text: String) {
        if issue || lines.title == Copy.Home.waitingToSync { return (.problem, Copy.Home.waitingToSync) }
        if lines.title == Copy.Home.upToDate { return (.ok, Copy.Home.upToDate) }
        return (.checking, Copy.Home.checking)
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 15)) { context in
            let lines = SyncStatus.lines(lastChecked: model.progress.lastCheckedAt, checking: model.isChecking, failed: model.syncIssue != nil, now: context.date)
            let badge = Self.badge(lines, issue: model.syncIssue != nil)
            Button {
                model.reportAction("sync_state")
                showDetail = true
            } label: {
                HStack(spacing: 5) {
                    Circle().fill(color(badge.tone)).frame(width: 8, height: 8)
                    Text(badge.text).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.muted).lineLimit(1)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(badge.text)
            .accessibilityHint(lines.detail)
            .accessibilityIdentifier("syncStateBadge")
            .popover(isPresented: $showDetail) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(lines.title).bodyText(.semibold)
                    Text(lines.detail).smallText().foregroundStyle(Theme.muted).accessibilityIdentifier("syncStatus")
                }
                .padding(16)
                .presentationCompactAdaptation(.popover)
            }
        }
    }

    private func color(_ tone: Tone) -> Color {
        switch tone {
        case .ok: return .green
        case .checking: return Theme.track
        case .problem: return .orange
        }
    }
}

/// One ready question for the connected assistant, with Copy and Open. "1 of 6 ›" opens the full list.
struct TryAskingCard: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.openURL) private var openURL
    let assistant: AIProvider
    @State private var copied = false

    private var questions: [String] { model.tryAskingGroups.flatMap(\.questions) }
    /// A different question each day, so Home doesn't look the same every time.
    private var index: Int {
        let day = Calendar.current.ordinality(of: .day, in: .era, for: Date()) ?? 0
        return questions.isEmpty ? 0 : day % questions.count
    }

    var body: some View {
        let question = questions.isEmpty ? "" : questions[index]
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(Copy.TryAsking.header(assistant.name)).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.muted)
                Spacer()
                Button {
                    model.reportAction("try_asking_open")
                    model.showTryAsking = true
                } label: {
                    Text("\(Copy.TryAsking.position(index + 1, questions.count)) ›").font(.system(size: 13)).foregroundStyle(Theme.muted)
                        .frame(minHeight: 32).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Copy.TryAsking.title)
                .accessibilityIdentifier("tryAskingMore")
            }
            Text("“\(question)”")
                .bodyText()
                .foregroundStyle(Color.black)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 4)
                .padding(.bottom, 12)
            HStack(spacing: 8) {
                Button {
                    UIPasteboard.general.string = question
                    model.reportAction("try_asking_copy")
                    Haptics.success()
                    copied = true
                    Task { try? await Task.sleep(for: .seconds(2)); copied = false }
                } label: {
                    Text(copied ? Copy.TryAsking.copied : Copy.TryAsking.copy)
                        .smallText(.semibold).foregroundStyle(Theme.buttonText)
                        .padding(.horizontal, 16).frame(minHeight: 34)
                        .background(Theme.buttonFill, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("tryAskingCopy")
                Button {
                    model.reportAction("try_asking_open_ai")
                    openURL(assistant.chatURL)
                } label: {
                    Text(Copy.TryAsking.open(assistant.name)).glassCapsule()
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("tryAskingOpen")
            }
        }
        .padding(.vertical, 14)
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassSurface(cornerRadius: 22)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tryAskingCard")
    }
}

/// The main button: the connected assistant(s), or "Connect your AI". Opens the assistants on their own.
struct YourAIButton: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        let setUp = model.assistantsSetUp
        Button {
            model.reportAction("your_ai_open")
            model.showYourAI = true
        } label: {
            VStack(alignment: .leading, spacing: 0) {
                Text(Copy.Connections.yourAI).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.buttonText.opacity(0.6))
                    .padding(.bottom, 14)
                HStack(spacing: 10) {
                    if setUp.isEmpty {
                        Text(Copy.Connections.connectYourAI).font(.system(size: 20, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.8)
                    } else {
                        ForEach(setUp.prefix(3)) { ServiceTile(tile: .letter($0.name), size: 22) }
                        Text(setUp.map(\.name).joined(separator: ", "))
                            .font(.system(size: 20, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.7)
                    }
                    Spacer(minLength: 8)
                    Text(setUp.isEmpty || setUp.count == model.providers.count ? "›" : "\(Copy.Connections.addAnother) ›")
                        .smallText().foregroundStyle(Theme.buttonText.opacity(0.7)).lineLimit(1).fixedSize()
                }
                .foregroundStyle(Theme.buttonText)
            }
            .padding(.vertical, 14)
            .padding(.horizontal, 18)
            .frame(maxWidth: .infinity, minHeight: 96, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .background(Theme.buttonFill, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(setUp.isEmpty ? Copy.Connections.connectYourAI : "\(Copy.Connections.yourAITitle): \(setUp.map(\.name).joined(separator: ", "))")
        .accessibilityIdentifier("yourAI")
    }
}

/// The secondary button: "Connections", small tiles of what is on, and "N on" (or "1 needs you" with an orange mark).
struct ConnectionsButton: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        let needs = model.connectionsNeedYou
        Button {
            model.reportAction("connections_open")
            model.showConnections = true
        } label: {
            HStack(spacing: 8) {
                Text(Copy.Connections.title).bodyText(.medium).foregroundStyle(Theme.ink)
                Spacer(minLength: 8)
                HStack(spacing: 4) {
                    ServiceTile(tile: .health, size: 20)
                    ForEach(model.servicesOn.prefix(2)) { ServiceTile(tile: .letter($0.name), size: 20) }
                }
                if needs {
                    Image(systemName: "exclamationmark.circle.fill").font(.system(size: 15)).foregroundStyle(.orange)
                }
                Text("\(model.connectionsSummary) ›").smallText().foregroundStyle(Theme.muted).lineLimit(1).fixedSize()
            }
            .padding(.horizontal, 18)
            .frame(maxWidth: .infinity, minHeight: Theme.pillHeight)
            .contentShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
            .glassSurface(cornerRadius: 22)
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel("\(Copy.Connections.title), \(model.connectionsSummary)")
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
