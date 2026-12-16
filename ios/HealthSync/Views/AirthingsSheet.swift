import SwiftUI

/// Indoor air: connect Airthings with the person's own API client (Client ID and Secret), see how many rooms and days
/// are imported, disconnect. The secret is sent once to KROK's server and never kept on the phone.
struct AirthingsSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var clientId = ""
    @State private var clientSecret = ""
    @State private var error: String?
    @State private var confirmDisconnect = false
    @FocusState private var focused: Field?
    private enum Field { case id, secret }

    private var at: AirthingsStatus { model.airthings ?? .notConnected }
    private var showLogin: Bool { !at.connected || at.needsReconnect }
    private var canConnect: Bool { !model.busy && clientId.trimmingCharacters(in: .whitespacesAndNewlines).count >= 8 && clientSecret.trimmingCharacters(in: .whitespacesAndNewlines).count >= 8 }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if at.connected { statusRow } else { Text(Copy.Airthings.intro).smallText().foregroundStyle(Theme.muted).plainFormRow() }
                }
                if showLogin { loginSection }
                if at.connected {
                    Section {
                        Button(Copy.Airthings.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("airthingsDisconnect")
                    } footer: {
                        Text(Copy.Airthings.official)
                    }
                }
            }
            .navigationTitle(Copy.Airthings.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { Button(Copy.Airthings.done) { dismiss() } }
            }
            .confirmationDialog(Copy.Airthings.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.Airthings.disconnectConfirm, role: .destructive) { Task { await model.disconnectAirthings() } }
            } message: {
                Text(Copy.Airthings.disconnectMessage)
            }
        }
        // Errors show inside this sheet (the app-wide alert sits underneath it).
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("airthings")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: at.needsReconnect ? "exclamationmark.triangle.fill" : at.status == "error" ? "arrow.clockwise" : "checkmark.circle.fill")
                .foregroundStyle(at.needsReconnect ? Color.orange : (at.status == "error" ? Color.secondary : Color.green))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(at.needsReconnect ? Copy.Airthings.name : Copy.Airthings.connected).bodyText(.semibold)
                Text(statusLine).smallText().foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("airthingsStatus")
        .plainFormRow()
    }

    private var statusLine: String {
        if at.needsReconnect { return Copy.Airthings.reconnectNeeded }
        if at.status == "syncing" || at.lastSyncDate == nil { return Copy.Airthings.syncing }
        if at.status == "error" { return Copy.Airthings.problem }
        let ago = at.lastSyncDate.map { SyncStatus.ago($0, now: Date()) } ?? ""
        return Copy.Airthings.summary(rooms: at.rooms, days: at.days) + " · " + Copy.Airthings.updated(ago)
    }

    @ViewBuilder private var loginSection: some View {
        Section {
            Text(Copy.Airthings.stepsTitle).bodyText(.semibold).plainFormRow()
            Text(Copy.Airthings.step1).smallText().foregroundStyle(Theme.muted).plainFormRow()
            Text(Copy.Airthings.step2).smallText().foregroundStyle(Theme.muted).plainFormRow()
            Text(Copy.Airthings.step3).smallText().foregroundStyle(Theme.muted).plainFormRow()
        }
        Section {
            TextField(Copy.Airthings.clientId, text: $clientId)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($focused, equals: .id)
                .submitLabel(.next)
                .onSubmit { focused = .secret }
                .accessibilityIdentifier("airthingsClientId")
            SecureField(Copy.Airthings.clientSecret, text: $clientSecret)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($focused, equals: .secret)
                .submitLabel(.go)
                .onSubmit { if canConnect { connect() } }
                .accessibilityIdentifier("airthingsClientSecret")
            if let error {
                Text(error)
                    .captionText()
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("airthingsError")
            }
        } footer: {
            Text(Copy.Airthings.loginFooter)
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.Airthings.connecting : Copy.Airthings.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(!canConnect)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("airthingsConnect")
        }
    }

    private func connect() {
        error = nil
        focused = nil
        Task {
            if await model.connectAirthings(clientId: clientId.trimmingCharacters(in: .whitespacesAndNewlines), clientSecret: clientSecret.trimmingCharacters(in: .whitespacesAndNewlines)) {
                clientSecret = ""
            }
        }
    }
}
