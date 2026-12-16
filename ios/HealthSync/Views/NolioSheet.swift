import SwiftUI

/// Nolio workout push sheet (docs/integrations/plans/nolio.md): connect via Nolio's official OAuth 2.0 + PKCE
/// sign-in, choose all workouts or selected sports, and disconnect immediately.
struct NolioSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var confirmDisconnect = false
    @State private var error: String?

    private static let ok = Color(red: 0.16, green: 0.56, blue: 0.30)
    private var nl: NolioStatus { model.nolio ?? .notConnected }

    var body: some View {
        NavigationStack {
            let showConnect = !nl.connected || nl.needsReconnect
            Form {
                if nl.connected {
                    Section { statusRow }
                } else {
                    Section {
                        Text(Copy.Nolio.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                    }
                }
                if showConnect { connectSection }
                if nl.connected && !nl.needsReconnect {
                    Section {
                        Picker(Copy.Nolio.whatToSend, selection: Binding(
                            get: { nl.send.mode },
                            set: { mode in
                                var next = nl.send
                                next.mode = mode
                                if mode == "types" && next.types.isEmpty { next.types = ["Running", "Cycling"] }
                                Task { await model.setNolioSettings(next) }
                            }
                        )) {
                            Text(Copy.Nolio.allWorkouts).tag("all")
                            Text(Copy.Nolio.someWorkouts).tag("types")
                        }
                        .accessibilityIdentifier("nolioSendMode")
                        if nl.send.mode == "types" {
                            ForEach(["Running", "Cycling", "Walking", "Hiking", "Swimming", "Rowing", "Traditional Strength Training", "Functional Strength Training", "HIIT", "Yoga"], id: \.self) { sport in
                                Toggle(sport, isOn: Binding(
                                    get: { nl.send.types.contains(sport) },
                                    set: { on in
                                        var next = nl.send
                                        if on {
                                            if !next.types.contains(sport) { next.types.append(sport) }
                                        } else {
                                            next.types.removeAll { $0 == sport }
                                        }
                                        Task { await model.setNolioSettings(next) }
                                    }
                                ))
                                .tint(Self.ok)
                            }
                        }
                    } footer: {
                        Text(Copy.Nolio.selectTypesFooter)
                    }
                }
                if nl.connected {
                    Section {
                        Button(Copy.Nolio.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("nolioDisconnect")
                    } footer: {
                        if !showConnect {
                            VStack(alignment: .leading, spacing: 6) {
                                if let error {
                                    Text(error)
                                        .captionText()
                                        .foregroundStyle(.red)
                                        .accessibilityIdentifier("nolioError")
                                }
                                Text(Copy.Nolio.official)
                            }
                        }
                    }
                }
            }
            .navigationTitle(Copy.Nolio.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Nolio.done) { dismiss() }.accessibilityIdentifier("nolioDone")
                }
            }
            .confirmationDialog(Copy.Nolio.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.Nolio.disconnectConfirm, role: .destructive) { Task { await model.disconnectNolio() } }
            } message: {
                Text(Copy.Nolio.disconnectMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("nolio")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: nl.needsReconnect ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .foregroundStyle(nl.needsReconnect ? Color.orange : Self.ok)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(nl.needsReconnect ? Copy.Nolio.name : Copy.Nolio.connected).bodyText(.semibold)
                Text(nl.needsReconnect ? Copy.Nolio.reconnectNeeded : Copy.Nolio.connectedLine)
                    .smallText()
                    .foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("nolioStatus")
        .plainFormRow()
    }

    @ViewBuilder private var connectSection: some View {
        if !nl.connected {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    point(Copy.Nolio.pointSignIn)
                    point(Copy.Nolio.pointSend)
                    point(Copy.Nolio.pointPushOnly)
                }
                .plainFormRow()
            }
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.Nolio.connecting : nl.needsReconnect ? Copy.Nolio.reconnect : Copy.Nolio.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("nolioConnect")
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                if let error {
                    Text(error)
                        .captionText()
                        .foregroundStyle(.red)
                        .accessibilityIdentifier("nolioError")
                }
                Text(Copy.Nolio.official)
            }
        }
    }

    private func point(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("•").accessibilityHidden(true)
            Text(text).fixedSize(horizontal: false, vertical: true)
        }
        .smallText()
    }

    private func connect() {
        error = nil
        Task { await model.connectNolio() }
    }
}
