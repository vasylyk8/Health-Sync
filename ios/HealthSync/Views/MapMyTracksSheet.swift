import SwiftUI

/// Map My Tracks workout push sheet (docs/integrations/plans/map-my-tracks.md): connect via official
/// OAuth 2.0 sign-in, choose all workouts or selected sports, or disconnect.
struct MapMyTracksSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    private static let ok = Color.green

    private var mmt: MapMyTracksStatus { model.mmt ?? .notConnected }
    private var showConnect: Bool { !mmt.connected || mmt.needsReconnect }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if mmt.connected {
                        statusRow
                    } else {
                        Text(Copy.MapMyTracks.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                    }
                }
                if showConnect { connectSection }
                if mmt.connected && !mmt.needsReconnect {
                    Section {
                        Picker(Copy.MapMyTracks.whatToSend, selection: Binding(
                            get: { mmt.send.mode },
                            set: { mode in
                                var next = mmt.send
                                next.mode = mode
                                if mode == "types" && next.types.isEmpty { next.types = ["Cycling"] }
                                Task { await model.setMmtSettings(next) }
                            }
                        )) {
                            Text(Copy.MapMyTracks.allWorkouts).tag("all")
                            Text(Copy.MapMyTracks.someWorkouts).tag("types")
                        }
                        .accessibilityIdentifier("mmtSendMode")
                        if mmt.send.mode == "types" {
                            ForEach(["Cycling", "Running", "Walking", "Hiking", "Swimming", "Rowing", "Traditional Strength Training", "Functional Strength Training"], id: \.self) { sport in
                                Toggle(sport, isOn: Binding(
                                    get: { mmt.send.types.contains(sport) },
                                    set: { on in
                                        var next = mmt.send
                                        if on {
                                            if !next.types.contains(sport) { next.types.append(sport) }
                                        } else {
                                            next.types.removeAll { $0 == sport }
                                        }
                                        Task { await model.setMmtSettings(next) }
                                    }
                                ))
                                .tint(Self.ok)
                            }
                        }
                    } footer: {
                        Text(Copy.MapMyTracks.selectTypesFooter)
                    }
                }
                if mmt.connected {
                    Section {
                        Button(Copy.MapMyTracks.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("mmtDisconnect")
                    } footer: {
                        VStack(alignment: .leading, spacing: 6) {
                            if let error, !showConnect {
                                Text(error)
                                    .captionText()
                                    .foregroundStyle(.red)
                                    .accessibilityIdentifier("mmtError")
                            }
                            Text(Copy.MapMyTracks.official)
                        }
                    }
                }
            }
            .navigationTitle(Copy.MapMyTracks.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.MapMyTracks.done) { dismiss() }.accessibilityIdentifier("mmtDone")
                }
            }
            .confirmationDialog(Copy.MapMyTracks.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.MapMyTracks.disconnectConfirm, role: .destructive) { Task { await model.disconnectMmt() } }
            } message: {
                Text(Copy.MapMyTracks.disconnectMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("map_my_tracks")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: mmt.needsReconnect ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .foregroundStyle(mmt.needsReconnect ? Color.orange : Self.ok)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(mmt.needsReconnect ? Copy.MapMyTracks.name : Copy.MapMyTracks.connected).bodyText(.semibold)
                Text(mmt.needsReconnect ? Copy.MapMyTracks.reconnectNeeded : Copy.MapMyTracks.connectedLine)
                    .smallText()
                    .foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("mmtStatus")
        .plainFormRow()
    }

    @ViewBuilder private var connectSection: some View {
        if !mmt.connected {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    point(Copy.MapMyTracks.pointSignIn)
                    point(Copy.MapMyTracks.pointSend)
                    point(Copy.MapMyTracks.pointPushOnly)
                }
                .plainFormRow()
            }
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.MapMyTracks.connecting : mmt.needsReconnect ? Copy.MapMyTracks.reconnect : Copy.MapMyTracks.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier(mmt.needsReconnect ? "mmtReconnect" : "mmtConnect")
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                if let error {
                    Text(error)
                        .captionText()
                        .foregroundStyle(.red)
                        .accessibilityIdentifier("mmtError")
                }
                if !mmt.connected {
                    Text(Copy.MapMyTracks.official)
                }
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
        Task { await model.connectMmt() }
    }
}
