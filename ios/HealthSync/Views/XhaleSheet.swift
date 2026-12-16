import SwiftUI

/// Train xHale workout push sheet (docs/integrations/plans/xhale.md): connect via Train xHale's official
/// OAuth 2.0 sign-in, choose all workouts or selected sports, and disconnect immediately.
struct XhaleSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var confirmDisconnect = false
    @State private var error: String?

    private static let ok = Color(red: 0.16, green: 0.56, blue: 0.30)
    private var xh: TrainXhaleStatus { model.xhale ?? .notConnected }

    var body: some View {
        NavigationStack {
            let showConnect = !xh.connected || xh.needsReconnect
            Form {
                if xh.connected {
                    Section { statusRow }
                } else {
                    Section {
                        Text(Copy.TrainXhale.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                    }
                }
                if showConnect { connectSection }
                if xh.connected && !xh.needsReconnect {
                    Section {
                        Picker(Copy.TrainXhale.whatToSend, selection: Binding(
                            get: { xh.send.mode },
                            set: { mode in
                                var next = xh.send
                                next.mode = mode
                                if mode == "types" && next.types.isEmpty { next.types = ["Running", "Cycling"] }
                                Task { await model.setXhaleSettings(next) }
                            }
                        )) {
                            Text(Copy.TrainXhale.allWorkouts).tag("all")
                            Text(Copy.TrainXhale.someWorkouts).tag("types")
                        }
                        .accessibilityIdentifier("xhaleSendMode")
                        if xh.send.mode == "types" {
                            ForEach(["Running", "Cycling", "Walking", "Hiking", "Swimming", "Rowing", "Traditional Strength Training", "Functional Strength Training", "HIIT", "Yoga"], id: \.self) { sport in
                                Toggle(sport, isOn: Binding(
                                    get: { xh.send.types.contains(sport) },
                                    set: { on in
                                        var next = xh.send
                                        if on {
                                            if !next.types.contains(sport) { next.types.append(sport) }
                                        } else {
                                            next.types.removeAll { $0 == sport }
                                        }
                                        Task { await model.setXhaleSettings(next) }
                                    }
                                ))
                                .tint(Self.ok)
                            }
                        }
                    } footer: {
                        Text(Copy.TrainXhale.selectTypesFooter)
                    }
                }
                if xh.connected {
                    Section {
                        Button(Copy.TrainXhale.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("xhaleDisconnect")
                    } footer: {
                        if !showConnect {
                            VStack(alignment: .leading, spacing: 6) {
                                if let error {
                                    Text(error)
                                        .captionText()
                                        .foregroundStyle(.red)
                                        .accessibilityIdentifier("xhaleError")
                                }
                                Text(Copy.TrainXhale.official)
                            }
                        }
                    }
                }
            }
            .navigationTitle(Copy.TrainXhale.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.TrainXhale.done) { dismiss() }.accessibilityIdentifier("xhaleDone")
                }
            }
            .confirmationDialog(Copy.TrainXhale.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.TrainXhale.disconnectConfirm, role: .destructive) { Task { await model.disconnectXhale() } }
            } message: {
                Text(Copy.TrainXhale.disconnectMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("train_xhale")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: xh.needsReconnect ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .foregroundStyle(xh.needsReconnect ? Color.orange : Self.ok)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(xh.needsReconnect ? Copy.TrainXhale.name : Copy.TrainXhale.connected).bodyText(.semibold)
                Text(xh.needsReconnect ? Copy.TrainXhale.reconnectNeeded : Copy.TrainXhale.connectedLine)
                    .smallText()
                    .foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("xhaleStatus")
        .plainFormRow()
    }

    @ViewBuilder private var connectSection: some View {
        if !xh.connected {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    point(Copy.TrainXhale.pointSignIn)
                    point(Copy.TrainXhale.pointSend)
                    point(Copy.TrainXhale.pointPushOnly)
                }
                .plainFormRow()
            }
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.TrainXhale.connecting : xh.needsReconnect ? Copy.TrainXhale.reconnect : Copy.TrainXhale.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("xhaleConnect")
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                if let error {
                    Text(error)
                        .captionText()
                        .foregroundStyle(.red)
                        .accessibilityIdentifier("xhaleError")
                }
                Text(Copy.TrainXhale.official)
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
        Task { await model.connectXhale() }
    }
}
