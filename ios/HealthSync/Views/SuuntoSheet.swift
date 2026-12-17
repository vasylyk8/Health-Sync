import SwiftUI

/// Suunto Cloud workouts, FIT laps, and 24/7 sleep/recovery (docs/integrations/plans/suunto.md):
/// connect through Suunto's own sign-in page (official OAuth 2.0), see sync status, or disconnect.
/// Tokens stay on KROK's server; the phone never sees them or the user's password.
struct SuuntoSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    private static let ok = Color.green

    private var su: SuuntoStatus { model.suunto ?? .notConnected }
    private var showConnect: Bool { !su.connected || su.needsReconnect }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if su.connected {
                        statusRow
                    } else {
                        Text(Copy.Suunto.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                    }
                }
                if showConnect { connectSection }
                if su.connected {
                    Section {
                        Button(Copy.Suunto.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("suuntoDisconnect")
                    } footer: {
                        Text(Copy.Suunto.official)
                    }
                }
            }
            .navigationTitle(Copy.Suunto.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Suunto.done) { dismiss() }.accessibilityIdentifier("suuntoDone")
                }
            }
            .confirmationDialog(Copy.Suunto.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.Suunto.disconnectConfirm, role: .destructive) { Task { await model.disconnectSuunto() } }
            } message: {
                Text(Copy.Suunto.disconnectMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("suunto")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: su.needsReconnect ? "exclamationmark.triangle.fill" : su.status == "error" ? "arrow.clockwise" : "checkmark.circle.fill")
                .foregroundStyle(su.needsReconnect ? Color.orange : (su.status == "error" ? Color.secondary : Self.ok))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(su.needsReconnect ? Copy.Suunto.name : Copy.Suunto.connected).bodyText(.semibold)
                Text(statusLine).smallText().foregroundStyle(Theme.muted)
                if !showConnect, let error {
                    Text(error)
                        .captionText()
                        .foregroundStyle(.red)
                        .accessibilityIdentifier("suuntoError")
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("suuntoStatus")
        .plainFormRow()
    }

    private var statusLine: String {
        if su.needsReconnect { return Copy.Suunto.reconnectNeeded }
        if su.status == "error" { return Copy.Suunto.problem }
        if su.status == "syncing" || su.lastSyncDate == nil { return Copy.Suunto.syncing }
        let ago = su.lastSyncDate.map { SyncStatus.ago($0, now: Date()) } ?? ""
        return Copy.Suunto.summary(workouts: su.workouts, days: su.days) + " · " + Copy.Suunto.updated(ago)
    }

    @ViewBuilder private var connectSection: some View {
        if !su.connected {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    point(Copy.Suunto.pointSignIn)
                    point(Copy.Suunto.pointRead)
                    point(Copy.Suunto.pointCloudOnly)
                }
                .plainFormRow()
            }
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.Suunto.connecting : su.needsReconnect ? Copy.Suunto.reconnect : Copy.Suunto.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("suuntoConnect")
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                if let error {
                    Text(error)
                        .captionText()
                        .foregroundStyle(.red)
                        .accessibilityIdentifier("suuntoError")
                }
                Text(Copy.Suunto.official)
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
        Task { await model.connectSuunto() }
    }
}
