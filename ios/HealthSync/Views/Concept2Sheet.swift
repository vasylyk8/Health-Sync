import SwiftUI

/// Concept2 Logbook workouts (docs/integrations/plans/concept2.md): connect through Concept2's own sign-in page
/// (official OAuth, read-only results:read), see sync status and workout count, or disconnect.
/// Tokens stay on KROK's server; the phone never sees them or the user's password.
struct Concept2Sheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    private static let ok = Color.green

    private var c2: Concept2Status { model.concept2 ?? .notConnected }
    private var showConnect: Bool { !c2.connected || c2.needsReconnect }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if c2.connected {
                        statusRow
                    } else {
                        Text(Copy.Concept2.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                    }
                }
                if showConnect { connectSection }
                if c2.connected {
                    Section {
                        Button(Copy.Concept2.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("concept2Disconnect")
                    } footer: {
                        Text(Copy.Concept2.official)
                    }
                }
            }
            .navigationTitle(Copy.Concept2.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Concept2.done) { dismiss() }.accessibilityIdentifier("concept2Done")
                }
            }
            .confirmationDialog(Copy.Concept2.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.Concept2.disconnectConfirm, role: .destructive) { Task { await model.disconnectConcept2() } }
            } message: {
                Text(Copy.Concept2.disconnectMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("concept2")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: c2.needsReconnect ? "exclamationmark.triangle.fill" : c2.status == "error" ? "arrow.clockwise" : "checkmark.circle.fill")
                .foregroundStyle(c2.needsReconnect ? Color.orange : (c2.status == "error" ? Color.secondary : Self.ok))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(c2.needsReconnect ? Copy.Concept2.name : Copy.Concept2.connected).bodyText(.semibold)
                Text(statusLine).smallText().foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("concept2Status")
        .plainFormRow()
    }

    private var statusLine: String {
        if c2.needsReconnect { return Copy.Concept2.reconnectNeeded }
        if c2.status == "error" { return Copy.Concept2.problem }
        if c2.status == "syncing" || c2.lastSyncDate == nil { return Copy.Concept2.syncing }
        let ago = c2.lastSyncDate.map { SyncStatus.ago($0, now: Date()) } ?? ""
        return Copy.Concept2.workouts(c2.workouts) + " · " + Copy.Concept2.updated(ago)
    }

    @ViewBuilder private var connectSection: some View {
        if !c2.connected {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    point(Copy.Concept2.pointSignIn)
                    point(Copy.Concept2.pointRead)
                    point(Copy.Concept2.pointSync)
                }
                .plainFormRow()
            }
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.Concept2.connecting : c2.needsReconnect ? Copy.Concept2.reconnect : Copy.Concept2.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("concept2Connect")
        } footer: {
            if let error {
                Text(error)
                    .captionText()
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("concept2Error")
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
        Task { await model.connectConcept2() }
    }
}
