import SwiftUI

/// Wahoo Cloud API workouts and power zones (docs/integrations/plans/wahoo.md): connect through
/// Wahoo's own sign-in page (official OAuth 2.0, read-only user_read workouts_read power_zones_read offline_data),
/// see sync status, or disconnect. Tokens stay on KROK's server; the phone never sees them or the user's password.
struct WahooSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    private static let ok = Color.green

    private var wh: WahooStatus { model.wahoo ?? .notConnected }
    private var showConnect: Bool { !wh.connected || wh.needsReconnect }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if wh.connected {
                        statusRow
                    } else {
                        Text(Copy.Wahoo.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                    }
                }
                if showConnect { connectSection }
                if wh.connected {
                    Section {
                        Button(Copy.Wahoo.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("wahooDisconnect")
                    } footer: {
                        Text(Copy.Wahoo.official)
                    }
                }
            }
            .navigationTitle(Copy.Wahoo.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Wahoo.done) { dismiss() }.accessibilityIdentifier("wahooDone")
                }
            }
            .confirmationDialog(Copy.Wahoo.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.Wahoo.disconnectConfirm, role: .destructive) { Task { await model.disconnectWahoo() } }
            } message: {
                Text(Copy.Wahoo.disconnectMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("wahoo")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: wh.needsReconnect ? "exclamationmark.triangle.fill" : wh.status == "error" ? "arrow.clockwise" : "checkmark.circle.fill")
                .foregroundStyle(wh.needsReconnect ? Color.orange : (wh.status == "error" ? Color.secondary : Self.ok))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(wh.needsReconnect ? Copy.Wahoo.name : Copy.Wahoo.connected).bodyText(.semibold)
                Text(statusLine).smallText().foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("wahooStatus")
        .plainFormRow()
    }

    private var statusLine: String {
        if wh.needsReconnect { return Copy.Wahoo.reconnectNeeded }
        if wh.status == "error" { return Copy.Wahoo.problem }
        if wh.status == "syncing" || wh.lastSyncDate == nil { return Copy.Wahoo.syncing }
        let ago = wh.lastSyncDate.map { SyncStatus.ago($0, now: Date()) } ?? ""
        return Copy.Wahoo.summary(workouts: wh.workouts, days: wh.days) + " · " + Copy.Wahoo.updated(ago)
    }

    @ViewBuilder private var connectSection: some View {
        if !wh.connected {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    point(Copy.Wahoo.pointSignIn)
                    point(Copy.Wahoo.pointRead)
                    point(Copy.Wahoo.pointCloudOnly)
                }
                .plainFormRow()
            }
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.Wahoo.connecting : wh.needsReconnect ? Copy.Wahoo.reconnect : Copy.Wahoo.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("wahooConnect")
        } footer: {
            if let error {
                Text(error)
                    .captionText()
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("wahooError")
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
        Task { await model.connectWahoo() }
    }
}
