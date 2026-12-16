import SwiftUI

/// Ride with GPS workout push sheet (docs/integrations/plans/ride-with-gps.md): connect via Ride with GPS's official OAuth 2.0
/// sign-in, choose all workouts or selected sports, and disconnect immediately.
struct RideWithGPSSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var confirmDisconnect = false
    @State private var error: String?

    private static let ok = Color(red: 0.16, green: 0.56, blue: 0.30)
    private var rg: RideWithGPSStatus { model.rwgps ?? .notConnected }

    var body: some View {
        NavigationStack {
            let showConnect = !rg.connected || rg.needsReconnect
            Form {
                if rg.connected {
                    Section { statusRow }
                } else {
                    Section {
                        Text(Copy.RideWithGPS.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                    }
                }
                if showConnect { connectSection }
                if rg.connected && !rg.needsReconnect {
                    Section {
                        Picker(Copy.RideWithGPS.whatToSend, selection: Binding(
                            get: { rg.send.mode },
                            set: { mode in
                                var next = rg.send
                                next.mode = mode
                                if mode == "types" && next.types.isEmpty { next.types = ["Cycling"] }
                                Task { await model.setRideWithGPSSettings(next) }
                            }
                        )) {
                            Text(Copy.RideWithGPS.allWorkouts).tag("all")
                            Text(Copy.RideWithGPS.someWorkouts).tag("types")
                        }
                        .accessibilityIdentifier("rwgpsSendMode")
                        if rg.send.mode == "types" {
                            ForEach(["Cycling", "Running", "Walking", "Hiking", "Swimming", "Rowing", "Strength Training"], id: \.self) { sport in
                                Toggle(sport, isOn: Binding(
                                    get: { rg.send.types.contains(sport) },
                                    set: { on in
                                        var next = rg.send
                                        if on {
                                            if !next.types.contains(sport) { next.types.append(sport) }
                                        } else {
                                            next.types.removeAll { $0 == sport }
                                        }
                                        Task { await model.setRideWithGPSSettings(next) }
                                    }
                                ))
                                .tint(Self.ok)
                            }
                        }
                    } footer: {
                        Text(Copy.RideWithGPS.selectTypesFooter)
                    }
                }
                if rg.connected {
                    Section {
                        Button(Copy.RideWithGPS.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("rwgpsDisconnect")
                    } footer: {
                        VStack(alignment: .leading, spacing: 6) {
                            if !showConnect, let error {
                                Text(error)
                                    .captionText()
                                    .foregroundStyle(.red)
                                    .accessibilityIdentifier("rwgpsError")
                            }
                            Text(Copy.RideWithGPS.official)
                        }
                    }
                }
            }
            .navigationTitle(Copy.RideWithGPS.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.RideWithGPS.done) { dismiss() }.accessibilityIdentifier("rwgpsDone")
                }
            }
            .confirmationDialog(Copy.RideWithGPS.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.RideWithGPS.disconnectConfirm, role: .destructive) { Task { await model.disconnectRideWithGPS() } }
            } message: {
                Text(Copy.RideWithGPS.disconnectMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("ride_with_gps")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: rg.needsReconnect ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .foregroundStyle(rg.needsReconnect ? Color.orange : Self.ok)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(rg.needsReconnect ? Copy.RideWithGPS.name : Copy.RideWithGPS.connected).bodyText(.semibold)
                Text(rg.needsReconnect ? Copy.RideWithGPS.reconnectNeeded : Copy.RideWithGPS.connectedLine)
                    .smallText()
                    .foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("rwgpsStatus")
        .plainFormRow()
    }

    @ViewBuilder private var connectSection: some View {
        if !rg.connected {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    point(Copy.RideWithGPS.pointSignIn)
                    point(Copy.RideWithGPS.pointSend)
                    point(Copy.RideWithGPS.pointPushOnly)
                }
                .plainFormRow()
            }
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.RideWithGPS.connecting : rg.needsReconnect ? Copy.RideWithGPS.reconnect : Copy.RideWithGPS.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("rwgpsConnect")
        } footer: {
            if let error {
                Text(error)
                    .captionText()
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("rwgpsError")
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
        Task { await model.connectRideWithGPS() }
    }
}
