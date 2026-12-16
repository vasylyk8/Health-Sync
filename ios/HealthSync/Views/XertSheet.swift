import SwiftUI

/// Xert workout push sheet (docs/integrations/plans/xert.md): connect via Xert's official OAuth 2.0
/// sign-in (`activities:write`), choose all workouts or selected sports, or disconnect.
struct XertSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    private static let ok = Color.green

    private var xt: XertStatus { model.xert ?? .notConnected }
    private var showConnect: Bool { !xt.connected || xt.needsReconnect }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if xt.connected {
                        statusRow
                    } else {
                        Text(Copy.Xert.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                    }
                }
                if showConnect { connectSection }
                if xt.connected && !xt.needsReconnect {
                    Section {
                        Picker(Copy.Xert.whatToSend, selection: Binding(
                            get: { xt.send.mode },
                            set: { mode in
                                var next = xt.send
                                next.mode = mode
                                if mode == "types" && next.types.isEmpty { next.types = ["Cycling"] }
                                Task { await model.setXertSettings(next) }
                            }
                        )) {
                            Text(Copy.Xert.allWorkouts).tag("all")
                            Text(Copy.Xert.someWorkouts).tag("types")
                        }
                        .accessibilityIdentifier("xertSendMode")
                        if xt.send.mode == "types" {
                            ForEach(["Cycling", "Running", "Walking", "Hiking", "Swimming", "Rowing", "Strength Training"], id: \.self) { sport in
                                Toggle(sport, isOn: Binding(
                                    get: { xt.send.types.contains(sport) },
                                    set: { on in
                                        var next = xt.send
                                        if on {
                                            if !next.types.contains(sport) { next.types.append(sport) }
                                        } else {
                                            next.types.removeAll { $0 == sport }
                                        }
                                        Task { await model.setXertSettings(next) }
                                    }
                                ))
                                .tint(Self.ok)
                            }
                        }
                    } footer: {
                        Text(Copy.Xert.selectTypesFooter)
                    }
                }
                if xt.connected {
                    Section {
                        Button(Copy.Xert.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("xertDisconnect")
                    } footer: {
                        Text(Copy.Xert.official)
                    }
                }
            }
            .navigationTitle(Copy.Xert.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Xert.done) { dismiss() }.accessibilityIdentifier("xertDone")
                }
            }
            .confirmationDialog(Copy.Xert.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.Xert.disconnectConfirm, role: .destructive) { Task { await model.disconnectXert() } }
            } message: {
                Text(Copy.Xert.disconnectMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("xert")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: xt.needsReconnect ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .foregroundStyle(xt.needsReconnect ? Color.orange : Self.ok)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(xt.needsReconnect ? Copy.Xert.name : Copy.Xert.connected).bodyText(.semibold)
                Text(xt.needsReconnect ? Copy.Xert.reconnectNeeded : Copy.Xert.connectedLine)
                    .smallText()
                    .foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("xertStatus")
        .plainFormRow()
    }

    @ViewBuilder private var connectSection: some View {
        if !xt.connected {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    point(Copy.Xert.pointSignIn)
                    point(Copy.Xert.pointSend)
                    point(Copy.Xert.pointPushOnly)
                }
                .plainFormRow()
            }
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.Xert.connecting : xt.needsReconnect ? Copy.Xert.reconnect : Copy.Xert.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("xertConnect")
        } footer: {
            if let error {
                Text(error)
                    .captionText()
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("xertError")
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
        Task { await model.connectXert() }
    }
}
