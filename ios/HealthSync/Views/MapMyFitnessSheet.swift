import SwiftUI

/// MapMyFitness workout push sheet (docs/integrations/plans/mapmyfitness.md): connect via official
/// OAuth 2.0 sign-in, choose all workouts or selected sports, or disconnect.
struct MapMyFitnessSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    private static let ok = Color.green

    private var mmf: MapMyFitnessStatus { model.mmf ?? .notConnected }
    private var showConnect: Bool { !mmf.connected || mmf.needsReconnect }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if mmf.connected {
                        statusRow
                    } else {
                        Text(Copy.MapMyFitness.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                    }
                }
                if showConnect { connectSection }
                if mmf.connected && !mmf.needsReconnect {
                    Section {
                        Picker(Copy.MapMyFitness.whatToSend, selection: Binding(
                            get: { mmf.send.mode },
                            set: { mode in
                                var next = mmf.send
                                next.mode = mode
                                if mode == "types" && next.types.isEmpty { next.types = ["Running"] }
                                error = nil
                                Task { await model.setMmfSettings(next) }
                            }
                        )) {
                            Text(Copy.MapMyFitness.allWorkouts).tag("all")
                            Text(Copy.MapMyFitness.someWorkouts).tag("types")
                        }
                        .accessibilityIdentifier("mmfSendMode")
                        if mmf.send.mode == "types" {
                            ForEach(["Cycling", "Running", "Walking", "Hiking", "Swimming", "Rowing", "Traditional Strength Training", "Functional Strength Training"], id: \.self) { sport in
                                Toggle(sport, isOn: Binding(
                                    get: { mmf.send.types.contains(sport) },
                                    set: { on in
                                        var next = mmf.send
                                        if on {
                                            if !next.types.contains(sport) { next.types.append(sport) }
                                        } else {
                                            let kept = next.types.filter { $0 != sport }
                                            guard !kept.isEmpty else { return }
                                            next.types = kept
                                        }
                                        error = nil
                                        Task { await model.setMmfSettings(next) }
                                    }
                                ))
                                .tint(Self.ok)
                                .disabled(mmf.send.mode == "types" && mmf.send.types.count <= 1 && mmf.send.types.contains(sport))
                            }
                        }
                    } footer: {
                        Text(Copy.MapMyFitness.selectTypesFooter)
                    }
                }
                if mmf.connected {
                    Section {
                        Button(Copy.MapMyFitness.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("mmfDisconnect")
                    } footer: {
                        VStack(alignment: .leading, spacing: 6) {
                            if let error, !showConnect {
                                Text(error)
                                    .captionText()
                                    .foregroundStyle(.red)
                                    .accessibilityIdentifier("mmfError")
                            }
                            Text(Copy.MapMyFitness.official)
                        }
                    }
                }
            }
            .navigationTitle(Copy.MapMyFitness.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.MapMyFitness.done) { dismiss() }.accessibilityIdentifier("mmfDone")
                }
            }
            .confirmationDialog(Copy.MapMyFitness.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.MapMyFitness.disconnectConfirm, role: .destructive) {
                    error = nil
                    Task { await model.disconnectMmf() }
                }
            } message: {
                Text(Copy.MapMyFitness.disconnectMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, _ in syncError() }
        .task {
            syncError()
            model.reportScreen("mapmyfitness")
            await model.refreshStatus()
        }
    }

    private func syncError() {
        guard let message = model.errorMessage else { return }
        error = message
        model.errorMessage = nil
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: mmf.needsReconnect ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .foregroundStyle(mmf.needsReconnect ? Color.orange : Self.ok)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(mmf.needsReconnect ? Copy.MapMyFitness.name : Copy.MapMyFitness.connected).bodyText(.semibold)
                Text(mmf.needsReconnect ? Copy.MapMyFitness.reconnectNeeded : Copy.MapMyFitness.connectedLine)
                    .smallText()
                    .foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("mmfStatus")
        .plainFormRow()
    }

    @ViewBuilder private var connectSection: some View {
        if !mmf.connected {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    point(Copy.MapMyFitness.pointSignIn)
                    point(Copy.MapMyFitness.pointSend)
                    point(Copy.MapMyFitness.pointPushOnly)
                }
                .plainFormRow()
            }
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.MapMyFitness.connecting : mmf.needsReconnect ? Copy.MapMyFitness.reconnect : Copy.MapMyFitness.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier(mmf.needsReconnect ? "mmfReconnect" : "mmfConnect")
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                if let error {
                    Text(error)
                        .captionText()
                        .foregroundStyle(.red)
                        .accessibilityIdentifier("mmfError")
                }
                if !mmf.connected {
                    Text(Copy.MapMyFitness.official)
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
        Task { await model.connectMmf() }
    }
}
