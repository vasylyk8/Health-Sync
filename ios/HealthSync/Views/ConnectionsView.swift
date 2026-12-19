import SwiftUI
import UIKit

/// The Connections screen (docs/integrations/connections-hub.md): every service KROK connects to or plans to, in three
/// groups: AI assistants, Data in, Data out. In each group what is on comes first (green dot), then what can be connected
/// now, then "Request" (counted, no promise). Built services open their own sheet, unchanged.
struct ConnectionsView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var open: Destination?

    enum Destination: Identifiable {
        case assistant(AIProvider)
        case service(Service.Sheet)
        /// On-device tools (not services): Export workouts and Add to Calendar.
        case export(ExportSheet.Mode)
        var id: String {
            switch self {
            case .assistant(let p): return "ai.\(p.id)"
            case .service(let s): return "service.\(s)"
            case .export(let m): return "export.\(m)"
            }
        }
    }

    /// "Data in & out" (owner, 19 Dec 2026): one row per app, however many ways it goes. On first (green dot), then connectable
    /// now, then the on-device tools, then "Request"; catalog order within each.
    private var dataRows: (top: [Service], rest: [Service]) {
        let all = ServiceCatalog.ordered(ServiceCatalog.all.filter { !ServiceCatalog.isFolded($0) }, state: model.displayState)
        func notBuilt(_ s: Service) -> Bool { model.displayState(s) == .notYet || model.displayState(s) == .requested }
        return (all.filter { !notBuilt($0) }, all.filter(notBuilt))
    }

    /// Assistants set up first (including connected-only ones), then the rest, in the app's usual order.
    private var assistants: [AIProvider] { AIProvider.known.filter(model.isSetUp) + model.providers.filter { !model.isSetUp($0) } }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    header(Copy.Connections.assistants, first: true)
                    assistantRows
                    header(Copy.Connections.dataInOut)
                    ConnectionRow(tile: .health, name: Copy.Connections.appleHealth, line: nil,
                                  control: .text(Copy.Connections.on, dot: true), spoken: Copy.Connections.on)
                        .accessibilityIdentifier("connection.apple_health")
                    ForEach(dataRows.top) { serviceRow($0) }
                    if model.exportOffered {
                        toolRow(.files)
                        toolRow(.calendar)
                    }
                    ForEach(dataRows.rest) { serviceRow($0) }
                    Text(Copy.Connections.requestFoot)
                        .captionText()
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 8)
                        .padding(.top, 4)
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 32)
            }
            .background(ConnectionsBackground().ignoresSafeArea())
            .navigationTitle(Copy.Connections.title)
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
            case .export(let mode): ExportSheet(mode: mode).environmentObject(model)
            case .service(.appleWatch): WatchSheet().environmentObject(model)
            case .service(.strava): StravaSheet().environmentObject(model)
            case .service(.finalSurge): FinalSurgeSheet().environmentObject(model)
            case .service(.intervals): IntervalsSheet().environmentObject(model)
            case .service(.polar): PolarSheet().environmentObject(model)
            case .service(.concept2): Concept2Sheet().environmentObject(model)
            case .service(.lyfta): LyftaSheet().environmentObject(model)
            case .service(.withings): WithingsSheet().environmentObject(model)
            case .service(.googleHealth): GoogleHealthSheet().environmentObject(model)
            case .service(.airthings): AirthingsSheet().environmentObject(model)
            case .service(.wahoo): WahooSheet().environmentObject(model)
            case .service(.suunto): SuuntoSheet().environmentObject(model)
            case .service(.garmin): GarminSheet().environmentObject(model)
            case .service(.xert): XertSheet().environmentObject(model)
            case .service(.rideWithGPS): RideWithGPSSheet().environmentObject(model)
            case .service(.nolio): NolioSheet().environmentObject(model)
            case .service(.trainXhale): XhaleSheet().environmentObject(model)
            case .service(.mapMyTracks): MapMyTracksSheet().environmentObject(model)
            case .service(.mapMyFitness): MapMyFitnessSheet().environmentObject(model)
            }
        }
        .task {
            model.reportScreen("connections")
            await model.refreshStatus()
        }
    }

    private func header(_ title: String, first: Bool = false) -> some View {
        Text(title)
            .sectionLabel()
            .padding(.horizontal, 8)
            .padding(.top, first ? 8 : 18)
    }

    private var assistantRows: some View {
        ForEach(assistants) { provider in
            let setUp = model.isSetUp(provider)
            Button {
                model.reportAction("assistant_\(provider.id)")
                open = .assistant(provider)
            } label: {
                ConnectionRow(tile: provider.tile, name: provider.name, line: setUp ? Copy.Connections.assistantRole : nil,
                              control: setUp ? .text(Copy.Connections.on, dot: true) : .button(Copy.Connections.connect),
                              spoken: setUp ? "\(Copy.Connections.on), \(Copy.Connections.assistantRole)" : "\(Copy.Connections.spokenNotConnected), \(Copy.Connections.connect)")
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("connection.\(provider.id)")
        }
    }

    private func toolRow(_ mode: ExportSheet.Mode) -> some View {
        Button {
            model.reportAction(mode == .files ? "open_export" : "open_calendar")
            open = .export(mode)
        } label: {
            ConnectionRow(tile: .symbol(mode == .files ? "square.and.arrow.up" : "calendar"),
                          name: mode == .files ? Copy.Connections.exportName : Copy.Connections.calendarName,
                          line: mode == .files ? Copy.Connections.exportRole : Copy.Connections.calendarRole,
                          control: .open(Copy.Connections.open),
                          spoken: mode == .files ? Copy.Connections.exportRole : Copy.Connections.calendarRole)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(mode == .files ? "connection.export" : "connection.calendar")
    }

    @ViewBuilder private func serviceRow(_ service: Service) -> some View {
        let state = model.displayState(service)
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
            ConnectionRow(tile: service.tile, name: service.name, line: reason, control: .none, spoken: reason)
                .accessibilityIdentifier("connection.\(service.id)")
        default:
            Button {
                model.reportAction(service.openAction)
                if service.sheet == .intervals { model.intervalsOpenedFrom = service.id }
                if let sheet = service.sheet { open = .service(sheet) }
            } label: {
                ConnectionRow(tile: service.tile, name: service.name, line: line(service, state), control: control(service, state),
                              spoken: spoken(service, state))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("connection.\(service.id)")
        }
    }

    private func line(_ service: Service, _ state: ConnectionState) -> String? {
        switch state {
        case .connected: return service.role
        case .syncing:
            if service.section == .dataOut { return Copy.Connections.sending }
            if service.sheet == .concept2 || service.sheet == .wahoo { return Copy.Connections.syncingWorkouts }
            if service.sheet == .polar || service.sheet == .suunto || service.sheet == .withings || service.sheet == .googleHealth || service.sheet == .airthings || service.sheet == .garmin { return Copy.Connections.syncingData }
            return Copy.Connections.syncing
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

    private func control(_ service: Service, _ state: ConnectionState) -> ConnectionRow.Control {
        switch state {
        case .connected: return .text(Copy.Connections.on, dot: true)
        case .syncing: return .spinner
        case .needsYou: return .attention
        default: return .button(service.sheet == .appleWatch ? Copy.Connections.setUp : Copy.Connections.connect)
        }
    }
}

/// One row: tile, name, an optional one-line grey note, and one control on the right (under the name with the largest text).
struct ConnectionRow: View {
    /// Apple Health's heart; a company's logo (AIs and services KROK connects to today); the first letter (not yet built).
    enum Tile { case health, logo(String), letter(String), symbol(String) }
    enum Control {
        /// The dark "Connect" capsule: the main action (the whole row is the button).
        case button(String)
        /// A glass capsule for a lesser action ("Open"); the whole row is the button.
        case open(String)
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
            Text(name).bodyText().foregroundStyle(Theme.ink).lineLimit(1)
            if let line {
                Text(line).captionText().foregroundStyle(Theme.muted).lineLimit(1)
            }
        }
    }

    private var tileView: some View {
        ServiceTile(tile: tile, size: 36)
    }

    @ViewBuilder private var controlView: some View {
        switch control {
        case .button(let title):
            Text(title).darkCapsule()
        case .open(let title):
            Text(title).glassCapsule()
        case .action(let title, let action):
            Button(title, action: action).buttonStyle(.plain).glassCapsule()
        case .done(let title):
            Label(title, systemImage: "checkmark").smallText(.semibold).foregroundStyle(Theme.muted)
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
            case .logo(let asset):
                Image(asset).resizable().scaledToFit().frame(width: size * 0.62, height: size * 0.62)
            case .symbol(let name):
                Image(systemName: name).font(.system(size: size * 0.46)).foregroundStyle(Theme.ink)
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

extension AIProvider {
    var tile: ConnectionRow.Tile {
        let asset = "Logo-\(id)"
        return UIImage(named: asset) == nil ? .letter(name) : .logo(asset)
    }
}

extension Service {
    /// Built services show their logo (owner, 15 Dec 2026); the ones not built yet keep the letter, so nothing suggests a
    /// connection that doesn't exist.
    /// A service's two rows (data in and out) share its logo.
    /// A built service without a logo in the app yet (Google Health) keeps its letter.
    var tile: ConnectionRow.Tile {
        // Apple's logo is not ours to use; the Watch gets Apple's own symbol.
        if sheet == .appleWatch { return .symbol("applewatch") }
        let logo = "Logo-\(id.hasSuffix("_out") ? String(id.dropLast(4)) : id)"
        return sheet == nil || UIImage(named: logo) == nil ? .letter(name) : .logo(logo)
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

    /// The small dark capsule for the main action on a row ("Connect", "Set up").
    func darkCapsule() -> some View {
        smallText(.semibold).foregroundStyle(Theme.buttonText).padding(.horizontal, 14).frame(minHeight: 34)
            .background(Theme.buttonFill, in: Capsule())
    }

    /// A small glass capsule button label ("Request", "Open", "Open Claude").
    @ViewBuilder func glassCapsule() -> some View {
        let styled = smallText(.semibold).foregroundStyle(Theme.ink).padding(.horizontal, 14).frame(minHeight: 34)
        if #available(iOS 26, *) {
            styled.glassEffect(.regular.interactive(), in: Capsule())
        } else {
            styled.background(.thinMaterial, in: Capsule()).overlay(Capsule().strokeBorder(Color.white.opacity(0.95), lineWidth: 1))
                .shadow(color: Color.black.opacity(0.08), radius: 2, y: 1)
        }
    }
}

extension AIProvider {
    /// A new chat with the assistant; iOS hands the address to the assistant's app when it is installed.
    var chatURL: URL {
        switch id {
        case "claude": return URL(string: "https://claude.ai/new")!
        case "chatgpt": return URL(string: "https://chatgpt.com/")!
        case "antigravity": return URL(string: "https://antigravity.google/")!
        case "muse": return URL(string: "https://muse.ai/")!
        case "perplexity": return URL(string: "https://www.perplexity.ai/")!
        case "grok": return URL(string: "https://grok.com/")!
        case "manus": return URL(string: "https://manus.im/")!
        case "notion": return URL(string: "https://www.notion.so/")!
        case "codex": return URL(string: "https://developers.openai.com/codex/mcp")!
        case "claudecode": return URL(string: "https://code.claude.com/docs/en/mcp")!
        case "cursor": return URL(string: "https://cursor.com/")!
        case "geminicli": return URL(string: "https://geminicli.com/")!
        case "openclaw": return URL(string: "https://docs.openclaw.ai/tools/mcp")!
        case "hermes": return URL(string: "https://hermes-agent.nousresearch.com/")!
        case "devagent": return URL(string: "https://krok-1d60a.firebaseapp.com/setup")!
        default: return URL(string: "https://gemini.google.com/app")!
        }
    }
}
