import SwiftUI

/// Google Health (Fitbit, Pixel Watch) workouts, sleep and daily values (docs/integrations/plans/google-health.md): connect
/// through Google's own consent page (official OAuth, three read-only Google Health scopes), see sync
/// status, or disconnect. Tokens stay on KROK's server; the phone never sees them or the user's password.
struct GoogleHealthSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    private static let ok = Color.green

    private var gh: GoogleHealthStatus { model.googleHealth ?? .notConnected }
    private var showConnect: Bool { !gh.connected || gh.needsReconnect || gh.partial }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if gh.connected {
                        statusRow
                    } else {
                        Text(Copy.GoogleHealth.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                    }
                }
                if showConnect { connectSection }
                if gh.connected {
                    Section {
                        Button(Copy.GoogleHealth.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("googleHealthDisconnect")
                    } footer: {
                        Text(Copy.GoogleHealth.official)
                    }
                }
            }
            .navigationTitle(Copy.GoogleHealth.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.GoogleHealth.done) { dismiss() }.accessibilityIdentifier("googleHealthDone")
                }
            }
            .confirmationDialog(Copy.GoogleHealth.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.GoogleHealth.disconnectConfirm, role: .destructive) { Task { await model.disconnectGoogleHealth() } }
            } message: {
                Text(Copy.GoogleHealth.disconnectMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("google_health")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: gh.needsReconnect ? "exclamationmark.triangle.fill" : gh.status == "error" ? "arrow.clockwise" : "checkmark.circle.fill")
                .foregroundStyle(gh.needsReconnect ? Color.orange : (gh.status == "error" ? Color.secondary : Self.ok))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(gh.needsReconnect ? Copy.GoogleHealth.name : Copy.GoogleHealth.connected).bodyText(.semibold)
                Text(statusLine).smallText().foregroundStyle(Theme.muted)
                if gh.partial && !gh.needsReconnect {
                    Text(Copy.GoogleHealth.partial).smallText().foregroundStyle(Theme.muted).accessibilityIdentifier("googleHealthPartial")
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("googleHealthStatus")
        .plainFormRow()
    }

    private var statusLine: String {
        if gh.needsReconnect { return Copy.GoogleHealth.reconnectNeeded }
        if gh.status == "error" { return Copy.GoogleHealth.problem }
        if gh.status == "syncing" || gh.lastSyncDate == nil { return Copy.GoogleHealth.syncing }
        let ago = gh.lastSyncDate.map { SyncStatus.ago($0, now: Date()) } ?? ""
        return Copy.GoogleHealth.summary(days: gh.days, workouts: gh.workouts) + " · " + Copy.GoogleHealth.updated(ago)
    }

    @ViewBuilder private var connectSection: some View {
        if !gh.connected {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    point(Copy.GoogleHealth.pointSignIn)
                    point(Copy.GoogleHealth.pointRead)
                    point(Copy.GoogleHealth.pointBoxes)
                }
                .plainFormRow()
            }
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.GoogleHealth.connecting : gh.connected ? Copy.GoogleHealth.reconnect : Copy.GoogleHealth.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("googleHealthConnect")
        } footer: {
            if let error {
                Text(error)
                    .captionText()
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("googleHealthError")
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
        Task { await model.connectGoogleHealth() }
    }
}
