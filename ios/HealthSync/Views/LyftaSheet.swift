import SwiftUI

/// Lyfta strength workouts and sets (docs/integrations/plans/lyfta.md): connect through Lyfta's own sign-in page
/// (official OAuth 2.0 + PKCE, read-only `training:read`), see sync status and workout count, or disconnect.
/// Tokens stay on KROK's server; the phone never sees them or the user's password.
struct LyftaSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    private static let ok = Color.green

    private var ly: LyftaStatus { model.lyfta ?? .notConnected }
    private var showConnect: Bool { !ly.connected || ly.needsReconnect }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if ly.connected {
                        statusRow
                    } else {
                        Text(Copy.Lyfta.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                    }
                }
                if showConnect { connectSection }
                if ly.connected {
                    Section {
                        Button(Copy.Lyfta.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("lyftaDisconnect")
                        if !showConnect, let error {
                            Text(error).smallText().foregroundStyle(.red).plainFormRow()
                        }
                    } footer: {
                        Text(Copy.Lyfta.official)
                    }
                }
            }
            .navigationTitle(Copy.Lyfta.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Lyfta.done) { dismiss() }.accessibilityIdentifier("lyftaDone")
                }
            }
            .confirmationDialog(Copy.Lyfta.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.Lyfta.disconnectConfirm, role: .destructive) { Task { await model.disconnectLyfta() } }
            } message: {
                Text(Copy.Lyfta.disconnectMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("lyfta")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: ly.needsReconnect ? "exclamationmark.triangle.fill" : ly.status == "error" ? "arrow.clockwise" : "checkmark.circle.fill")
                .foregroundStyle(ly.needsReconnect ? Color.orange : (ly.status == "error" ? Color.secondary : Self.ok))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(ly.needsReconnect ? Copy.Lyfta.name : Copy.Lyfta.connected).bodyText(.semibold)
                Text(statusLine).smallText().foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("lyftaStatus")
        .plainFormRow()
    }

    private var statusLine: String {
        if ly.needsReconnect { return Copy.Lyfta.reconnectNeeded }
        if ly.status == "error" { return Copy.Lyfta.problem }
        if ly.status == "syncing" || ly.lastSyncDate == nil { return Copy.Lyfta.syncing }
        let ago = ly.lastSyncDate.map { SyncStatus.ago($0, now: Date()) } ?? ""
        return Copy.Lyfta.workouts(ly.workouts) + " · " + Copy.Lyfta.updated(ago)
    }

    @ViewBuilder private var connectSection: some View {
        if !ly.connected {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    point(Copy.Lyfta.pointSignIn)
                    point(Copy.Lyfta.pointRead)
                    point(Copy.Lyfta.pointSync)
                }
                .plainFormRow()
            }
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.Lyfta.connecting : ly.needsReconnect ? Copy.Lyfta.reconnect : Copy.Lyfta.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("lyftaConnect")
            if let error {
                Text(error).smallText().foregroundStyle(.red).plainFormRow()
            }
        } footer: {
            if !ly.connected { Text(Copy.Lyfta.official) }
        }
    }

    private func point(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("•").bodyText(.semibold).foregroundStyle(Theme.muted).accessibilityHidden(true)
            Text(text).smallText().foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func connect() {
        error = nil
        Task { await model.connectLyfta() }
    }
}
