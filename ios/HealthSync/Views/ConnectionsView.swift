import SwiftUI
import UIKit

/// The Connections screen (docs/integrations/connections-hub.md): every service KROK connects to or plans to, in sections
/// Connected, AI assistants, Data in, Data out. Each row: a tile, the name, one optional grey line, one control. Built
/// services open their own sheet, unchanged; the rest offer "Request" (counted, no promise). `aiOnly` shows just the
/// assistants ("Your AI" on Home).
struct ConnectionsView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    var aiOnly = false
    @State private var open: Destination?

    enum Destination: Identifiable {
        case assistant(AIProvider)
        case service(Service.Sheet)
        var id: String {
            switch self {
            case .assistant(let p): return "ai.\(p.id)"
            case .service(let s): return "service.\(s)"
            }
        }
    }

    private var on: [Service] { ServiceCatalog.all.filter { model.connectionState($0).isOn } }
    private func notOn(_ section: Service.Section) -> [Service] {
        ServiceCatalog.all.filter { $0.section == section && !model.connectionState($0).isOn }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if aiOnly {
                        assistantRows
                    } else {
                        header(Copy.Connections.connected, first: true)
                        ConnectionRow(tile: .health, name: Copy.Connections.appleHealth, line: nil,
                                      control: .text(Copy.Connections.alwaysOn, dot: true), spoken: Copy.Connections.alwaysOn)
                            .accessibilityIdentifier("connection.apple_health")
                        ForEach(on) { serviceRow($0) }
                        header(Copy.Connections.assistants)
                        assistantRows
                        header(Copy.Connections.dataIn)
                        ForEach(notOn(.dataIn)) { serviceRow($0) }
                        header(Copy.Connections.dataOut)
                        ForEach(notOn(.dataOut)) { serviceRow($0) }
                        Text(Copy.Connections.requestFoot)
                            .font(.footnote)
                            .foregroundStyle(Theme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, 8)
                            .padding(.top, 4)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 32)
            }
            .background(ConnectionsBackground().ignoresSafeArea())
            .navigationTitle(aiOnly ? Copy.Connections.yourAITitle : Copy.Connections.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Connections.done) { dismiss() }.accessibilityIdentifier("connectionsDone")
                }
            }
        }
        .sheet(item: $open, onDismiss: { Task { await model.refreshStatus() } }) { destination in
            switch destination {
            case .assistant(let provider): SetupSheet(provider: provider).environmentObject(model)
            case .service(.strava): StravaSheet().environmentObject(model)
            case .service(.finalSurge): FinalSurgeSheet().environmentObject(model)
            case .service(.intervals): IntervalsSheet().environmentObject(model)
            }
        }
        .task {
            model.reportScreen(aiOnly ? "your_ai" : "connections")
            await model.refreshStatus()
        }
    }

    private func header(_ title: String, first: Bool = false) -> some View {
        Text(title)
            .smallText(.semibold)
            .foregroundStyle(Theme.muted)
            .padding(.horizontal, 8)
            .padding(.top, first ? 8 : 18)
            .accessibilityAddTraits(.isHeader)
    }

    private var assistantRows: some View {
        ForEach(model.providers) { provider in
            let setUp = model.isSetUp(provider)
            Button {
                model.reportAction("assistant_\(provider.id)")
                open = .assistant(provider)
            } label: {
                ConnectionRow(tile: .letter(provider.name), name: provider.name, line: setUp ? Copy.Connections.assistantRole : nil,
                              control: setUp ? .text(Copy.Connections.on, dot: true) : .button(Copy.Connections.connect),
                              spoken: setUp ? "\(Copy.Connections.on), \(Copy.Connections.assistantRole)" : "\(Copy.Connections.spokenNotConnected), \(Copy.Connections.connect)")
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("connection.\(provider.id)")
        }
    }

    @ViewBuilder private func serviceRow(_ service: Service) -> some View {
        let state = model.connectionState(service)
        switch state {
        case .notYet, .requested:
            let requested = state == .requested
            let control: ConnectionRow.Control = requested
                ? .done(Copy.Connections.requested)
                : .action(Copy.Connections.request, { model.requestService(service) })
            ConnectionRow(tile: .letter(service.name), name: service.name, line: nil, control: control,
                          spoken: requested ? Copy.Connections.spokenRequested : Copy.Connections.spokenNotYet)
                .accessibilityIdentifier("connection.\(service.id)")
        case .notAvailable(let reason):
            ConnectionRow(tile: .letter(service.name), name: service.name, line: reason, control: .none, spoken: reason)
                .accessibilityIdentifier("connection.\(service.id)")
        default:
            Button {
                model.reportAction(service.openAction)
                if let sheet = service.sheet { open = .service(sheet) }
            } label: {
                ConnectionRow(tile: .letter(service.name), name: service.name, line: line(service, state), control: control(state),
                              spoken: spoken(service, state))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("connection.\(service.id)")
        }
    }

    private func line(_ service: Service, _ state: ConnectionState) -> String? {
        switch state {
        case .connected: return service.role
        case .syncing: return service.section == .dataOut ? Copy.Connections.sending : Copy.Connections.syncing
        case .needsYou(let why): return why
        case .notConnected: return service.limitation
        default: return nil
        }
    }

    /// VoiceOver: the state first ("on", "not connected, Connect"), then the grey line, so rows that share a line still differ.
    private func spoken(_ service: Service, _ state: ConnectionState) -> String {
        let head: String
        switch state {
        case .connected: head = Copy.Connections.on
        case .notConnected: head = "\(Copy.Connections.spokenNotConnected), \(Copy.Connections.connect)"
        default: head = ""
        }
        return [head, line(service, state) ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")
    }

    private func control(_ state: ConnectionState) -> ConnectionRow.Control {
        switch state {
        case .connected: return .text(Copy.Connections.on, dot: true)
        case .syncing: return .spinner
        case .needsYou: return .attention
        default: return .button(Copy.Connections.connect)
        }
    }
}

/// One row: tile, name, an optional one-line grey note, and one control on the right (under the name with the largest text).
struct ConnectionRow: View {
    enum Tile { case health, letter(String) }
    enum Control {
        /// A glass "Connect" capsule (the whole row is the button).
        case button(String)
        /// A capsule with its own action ("Request").
        case action(String, () -> Void)
        /// "Requested ✓".
        case done(String)
        /// "On" with a green dot, "Always on".
        case text(String, dot: Bool)
        case spinner
        /// Orange mark: the person has to do something.
        case attention
        case none
    }

    let tile: Tile
    let name: String
    let line: String?
    let control: Control
    /// What VoiceOver says after the name.
    let spoken: String

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 12) { tileView; texts }
                    controlView
                }
            } else {
                // The name and its line shorten (…) before the control ever moves.
                HStack(spacing: 12) {
                    tileView
                    texts.layoutPriority(-1)
                    Spacer(minLength: 4)
                    controlView.fixedSize()
                }
            }
        }
        .padding(.vertical, 12)
        .padding(.horizontal, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        .glassSurface(cornerRadius: 24)
        .modifier(RowAccessibility(label: Copy.Connections.spokenRow(name, spoken), ownButton: hasOwnButton))
    }

    /// A row with its own button ("Request") keeps that button reachable on its own; every other row reads as one element.
    private var hasOwnButton: Bool { if case .action = control { return true } else { return false } }

    private struct RowAccessibility: ViewModifier {
        let label: String
        let ownButton: Bool
        func body(content: Content) -> some View {
            if ownButton {
                content.accessibilityElement(children: .contain).accessibilityLabel(label)
            } else {
                content.accessibilityElement(children: .combine).accessibilityLabel(label)
            }
        }
    }

    private var texts: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(name).bodyText().foregroundStyle(Color.black).lineLimit(1)
            if let line {
                Text(line).font(.footnote).foregroundStyle(Theme.muted).lineLimit(1)
            }
        }
    }

    private var tileView: some View {
        ServiceTile(tile: tile, size: 36)
    }

    @ViewBuilder private var controlView: some View {
        switch control {
        case .button(let title):
            Text(title).glassCapsule()
        case .action(let title, let action):
            Button(title, action: action).buttonStyle(.plain).glassCapsule()
        case .done(let title):
            Label(title, systemImage: "checkmark").smallText(.medium).foregroundStyle(Theme.muted)
        case .text(let title, let dot):
            HStack(spacing: 6) {
                if dot { ConnectedDot() }
                Text(title).smallText().foregroundStyle(Theme.ink)
            }
        case .spinner:
            ProgressView().tint(Theme.muted)
        case .attention:
            Image(systemName: "exclamationmark.circle.fill").font(.system(size: 20)).foregroundStyle(.orange)
        case .none:
            EmptyView()
        }
    }
}

/// The square before a service's name: Apple Health's heart, or the service's first letter on white. Real logos go in
/// only once a service is built and its brand rules are checked (plan, decision 2).
struct ServiceTile: View {
    let tile: ConnectionRow.Tile
    var size: CGFloat = 36

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.28, style: .continuous).fill(Color.white)
            RoundedRectangle(cornerRadius: size * 0.28, style: .continuous).strokeBorder(Color.black.opacity(0.1), lineWidth: 0.5)
            switch tile {
            case .health:
                Image(systemName: "heart.fill").font(.system(size: size * 0.5)).foregroundStyle(Color(red: 1, green: 0.22, blue: 0.37))
            case .letter(let name):
                Text(String(name.prefix(1)).uppercased())
                    .font(.system(size: size * 0.42, weight: .semibold))
                    .foregroundStyle(Theme.ink)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// A faint tint behind the glass cards, so the glass reads as glass on a light screen.
struct ConnectionsBackground: View {
    var body: some View {
        ZStack {
            Color(red: 0.949, green: 0.949, blue: 0.969)
            RadialGradient(colors: [Color(red: 0.90, green: 0.925, blue: 0.969), .clear], center: .topLeading, startRadius: 0, endRadius: 420)
            RadialGradient(colors: [Color(red: 0.945, green: 0.918, blue: 0.961), .clear], center: UnitPoint(x: 1, y: 0.35), startRadius: 0, endRadius: 360)
        }
    }
}

extension View {
    /// Liquid Glass on iOS 26 and later; the closest system material before.
    @ViewBuilder func glassSurface(cornerRadius: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        if #available(iOS 26, *) {
            glassEffect(.regular, in: shape)
        } else {
            background(.regularMaterial, in: shape)
                .overlay(shape.strokeBorder(Color.white.opacity(0.9), lineWidth: 1))
                .shadow(color: Color.black.opacity(0.06), radius: 10, y: 4)
        }
    }

    /// A small glass capsule button label ("Connect", "Request", "Open Claude").
    @ViewBuilder func glassCapsule() -> some View {
        let styled = smallText(.semibold).foregroundStyle(Color.black).padding(.horizontal, 14).frame(minHeight: 34)
        if #available(iOS 26, *) {
            styled.glassEffect(.regular.interactive(), in: Capsule())
        } else {
            styled.background(.thinMaterial, in: Capsule()).overlay(Capsule().strokeBorder(Color.white.opacity(0.95), lineWidth: 1))
                .shadow(color: Color.black.opacity(0.08), radius: 2, y: 1)
        }
    }
}

/// Ready questions to copy into the person's AI, grouped. Each one is answered by a KROK tool that exists today.
struct TryAskingView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var copied: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    Text(Copy.TryAsking.intro)
                        .smallText()
                        .foregroundStyle(Theme.muted)
                        .padding(.horizontal, 8)
                        .padding(.top, 8)
                    ForEach(model.tryAskingGroups, id: \.title) { group in
                        Text(group.title)
                            .smallText(.semibold)
                            .foregroundStyle(Theme.muted)
                            .padding(.horizontal, 8)
                            .padding(.top, 14)
                            .accessibilityAddTraits(.isHeader)
                        ForEach(group.questions, id: \.self) { question in
                            HStack(alignment: .center, spacing: 12) {
                                Text("“\(question)”").bodyText().foregroundStyle(Color.black).fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: 4)
                                Button(copied == question ? Copy.TryAsking.copied : Copy.TryAsking.copy) { copy(question) }
                                    .buttonStyle(.plain)
                                    .glassCapsule()
                                    .fixedSize()
                            }
                            .padding(.vertical, 12)
                            .padding(.horizontal, 14)
                            .glassSurface(cornerRadius: 24)
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 32)
            }
            .background(ConnectionsBackground().ignoresSafeArea())
            .navigationTitle(Copy.TryAsking.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Connections.done) { dismiss() }.accessibilityIdentifier("tryAskingDone")
                }
            }
        }
        .task { model.reportScreen("try_asking") }
    }

    private func copy(_ question: String) {
        UIPasteboard.general.string = question
        model.reportAction("try_asking_copy")
        Haptics.success()
        copied = question
        Task {
            try? await Task.sleep(for: .seconds(2))
            if copied == question { copied = nil }
        }
    }
}

extension AIProvider {
    /// A new chat with the assistant; iOS hands the address to the assistant's app when it is installed.
    var chatURL: URL {
        switch id {
        case "claude": return URL(string: "https://claude.ai/new")!
        case "chatgpt": return URL(string: "https://chatgpt.com/")!
        default: return URL(string: "https://gemini.google.com/app")!
        }
    }
}
