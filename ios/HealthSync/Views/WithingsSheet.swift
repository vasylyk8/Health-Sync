import SwiftUI

/// Withings body composition, sleep, activity and workouts (docs/integrations/plans/withings.md): connect through
/// Withings' own sign-in page (official OAuth, read-only user.metrics,user.activity,user.sleepevents), see sync
/// status, or disconnect. Tokens stay on KROK's server; the phone never sees them or the user's password.
struct WithingsSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    private static let ok = Color.green

    private var wt: WithingsStatus { model.withings ?? .notConnected }
    private var showConnect: Bool { !wt.connected || wt.needsReconnect }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if wt.connected {
                        statusRow
                    } else {
                        Text(Copy.Withings.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                    }
                }
                if showConnect { connectSection }
                if wt.connected {
                    Section {
                        Button(Copy.Withings.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("withingsDisconnect")
                    } footer: {
                        Text(Copy.Withings.official)
                    }
                }
            }
            .navigationTitle(Copy.Withings.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Withings.done) { dismiss() }.accessibilityIdentifier("withingsDone")
                }
            }
            .confirmationDialog(Copy.Withings.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.Withings.disconnectConfirm, role: .destructive) { Task { await model.disconnectWithings() } }
            } message: {
                Text(Copy.Withings.disconnectMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("withings")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: wt.needsReconnect ? "exclamationmark.triangle.fill" : wt.status == "error" ? "arrow.clockwise" : "checkmark.circle.fill")
                .foregroundStyle(wt.needsReconnect ? Color.orange : (wt.status == "error" ? Color.secondary : Self.ok))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(wt.needsReconnect ? Copy.Withings.name : Copy.Withings.connected).bodyText(.semibold)
                Text(statusLine).smallText().foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("withingsStatus")
        .plainFormRow()
    }

    private var statusLine: String {
        if wt.needsReconnect { return Copy.Withings.reconnectNeeded }
        if wt.status == "error" { return Copy.Withings.problem }
        if wt.status == "syncing" || wt.lastSyncDate == nil { return Copy.Withings.syncing }
        let ago = wt.lastSyncDate.map { SyncStatus.ago($0, now: Date()) } ?? ""
        return Copy.Withings.summary(days: wt.days, workouts: wt.workouts) + " · " + Copy.Withings.updated(ago)
    }

    @ViewBuilder private var connectSection: some View {
        if !wt.connected {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    point(Copy.Withings.pointSignIn)
                    point(Copy.Withings.pointRead)
                    point(Copy.Withings.pointSharedScale)
                }
                .plainFormRow()
            }
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.Withings.connecting : wt.needsReconnect ? Copy.Withings.reconnect : Copy.Withings.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("withingsConnect")
        } footer: {
            if let error {
                Text(error)
                    .captionText()
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("withingsError")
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
        Task { await model.connectWithings() }
    }
}
