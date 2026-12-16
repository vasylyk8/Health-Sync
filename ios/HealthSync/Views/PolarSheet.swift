import SwiftUI

/// Polar data-in connection (docs/integrations/plans/polar.md): connects both Full history (AccessLink v4)
/// and Live sync (AccessLink v3) on one screen, shows each state independently (including partial and
/// reconnect states), and disconnects/purges all Polar data. Tokens stay on KROK's server.
struct PolarSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    private static let ok = Color.green

    private var polar: PolarStatus { model.polar ?? .notConnected }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if polar.connected {
                        statusRow
                    } else {
                        Text(Copy.Polar.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                    }
                }
                if !polar.connected {
                    introSection
                } else {
                    connectionsSection
                }
                if polar.connected {
                    Section {
                        Button(Copy.Polar.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("polarDisconnect")
                    } footer: {
                        Text(Copy.Polar.official)
                    }
                }
            }
            .navigationTitle(Copy.Polar.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Polar.done) { dismiss() }.accessibilityIdentifier("polarDone")
                }
            }
            .confirmationDialog(Copy.Polar.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.Polar.disconnectConfirm, role: .destructive) { Task { await model.disconnectPolar() } }
            } message: {
                Text(Copy.Polar.disconnectMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("polar")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: polar.needsReconnect || polar.isPartial ? "exclamationmark.triangle.fill" : (polar.status == "error" ? "arrow.clockwise" : "checkmark.circle.fill"))
                .foregroundStyle(polar.needsReconnect || polar.isPartial ? Color.orange : (polar.status == "error" ? Color.secondary : Self.ok))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(polar.needsReconnect ? Copy.Polar.name : (polar.isPartial ? Copy.Polar.partiallyConnected : Copy.Polar.connected))
                    .bodyText(.semibold)
                Text(statusLine).smallText().foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("polarStatus")
        .plainFormRow()
    }

    private var statusLine: String {
        if polar.needsReconnect { return Copy.Polar.reconnectNeeded }
        if polar.status == "syncing" || polar.lastSyncDate == nil { return Copy.Polar.syncing }
        if polar.status == "error" { return Copy.Polar.problem }
        let ago = polar.lastSyncDate.map { SyncStatus.ago($0, now: Date()) } ?? ""
        return Copy.Polar.workouts(polar.workouts) + " · " + Copy.Polar.updated(ago)
    }

    @ViewBuilder private var introSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 12) {
                point(Copy.Polar.pointSignIn)
                point(Copy.Polar.pointRead)
                point(Copy.Polar.pointStored)
            }
            .plainFormRow()
        }
        Section {
            Button(action: connectBoth) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.Polar.connecting : Copy.Polar.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("polarConnect")
        } footer: {
            if let error {
                Text(error)
                    .captionText()
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("polarError")
            }
        }
    }

    @ViewBuilder private var connectionsSection: some View {
        Section {
            subRow(
                title: Copy.Polar.historyTitle,
                subtitle: Copy.Polar.historySubtitle,
                sub: polar.history,
                api: .v4,
                id: "polarHistoryRow"
            )
            subRow(
                title: Copy.Polar.liveTitle,
                subtitle: Copy.Polar.liveSubtitle,
                sub: polar.live,
                api: .v3,
                id: "polarLiveRow"
            )
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if polar.isPartial { Text(Copy.Polar.partialHint) }
                if let error {
                    Text(error).foregroundStyle(.red).accessibilityIdentifier("polarError")
                }
            }
        }
    }

    private func subRow(title: String, subtitle: String, sub: PolarStatus.Sub, api: PolarAPI, id: String) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).bodyText(.semibold)
                Text(subtitle).captionText().foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 8)
            if sub.connected && !sub.needsReconnect {
                HStack(spacing: 5) {
                    Circle().fill(Self.ok).frame(width: 7, height: 7)
                    Text(Copy.Polar.on).smallText().foregroundStyle(Theme.muted)
                }
            } else {
                Button(sub.needsReconnect ? Copy.Polar.reconnect : Copy.Polar.connectStep) {
                    error = nil
                    Task { await model.connectPolar(api: api) }
                }
                .buttonStyle(.bordered)
                .tint(sub.needsReconnect ? .orange : Theme.ink)
                .disabled(model.busy)
                .accessibilityIdentifier("\(id)Action")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }

    private func point(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("•").accessibilityHidden(true)
            Text(text).fixedSize(horizontal: false, vertical: true)
        }
        .smallText()
    }

    private func connectBoth() {
        error = nil
        Task { await model.connectPolarBoth() }
    }
}
