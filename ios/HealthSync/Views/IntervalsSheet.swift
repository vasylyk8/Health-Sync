import SwiftUI

/// Training plan from Intervals.icu: connect through Intervals.icu's own sign-in page (official OAuth), see whether the plan
/// is up to date, disconnect. The token stays on KROK's server; the phone never sees it or the password.
struct IntervalsSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    private static let ok = Color.green

    private var icu: IntervalsStatus { model.intervals ?? .notConnected }
    private var showConnect: Bool { !icu.connected || icu.needsReconnect }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if icu.connected { statusRow } else { Text(Copy.Intervals.intro).font(.subheadline).foregroundStyle(.secondary).plainFormRow() }
                }
                if showConnect { connectSection }
                if icu.connected {
                    Section {
                        Button(Copy.Intervals.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("intervalsDisconnect")
                    } footer: {
                        Text(Copy.Intervals.official)
                    }
                }
            }
            .navigationTitle(Copy.Intervals.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Intervals.done) { dismiss() }.accessibilityIdentifier("intervalsDone")
                }
            }
            .confirmationDialog(Copy.Intervals.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.Intervals.disconnectConfirm, role: .destructive) { Task { await model.disconnectIntervals() } }
            } message: {
                Text(Copy.Intervals.disconnectMessage)
            }
        }
        // Errors show inside this sheet (the app-wide alert sits underneath it).
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("training_plan")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: icu.needsReconnect ? "exclamationmark.triangle.fill" : icu.status == "error" ? "arrow.clockwise" : "checkmark.circle.fill")
                .foregroundStyle(icu.needsReconnect ? Color.orange : (icu.status == "error" ? Color.secondary : Self.ok))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(icu.needsReconnect ? Copy.Intervals.name : Copy.Intervals.connected).font(.headline)
                Text(statusLine).font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("intervalsStatus")
        .plainFormRow()
    }

    private var statusLine: String {
        if icu.needsReconnect { return Copy.Intervals.reconnectNeeded }
        if icu.status == "syncing" || icu.lastSyncDate == nil { return Copy.Intervals.syncing }
        if icu.status == "error" { return Copy.Intervals.problem }
        let ago = icu.lastSyncDate.map { SyncStatus.ago($0, now: Date()) } ?? ""
        return Copy.Intervals.planned(icu.planned) + " · " + Copy.Intervals.updated(ago)
    }

    @ViewBuilder private var connectSection: some View {
        if !icu.connected {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    point(Copy.Intervals.pointSignIn)
                    point(Copy.Intervals.pointRead)
                    point(Copy.Intervals.pointStored)
                }
                .plainFormRow()
            }
        }
        Section {
            Button(action: connect) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.Intervals.connecting : icu.needsReconnect ? Copy.Intervals.reconnect : Copy.Intervals.connect)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("intervalsConnect")
        } footer: {
            if let error {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("intervalsError")
            }
        }
    }

    private func point(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("•").accessibilityHidden(true)
            Text(text).fixedSize(horizontal: false, vertical: true)
        }
        .font(.subheadline)
    }

    private func connect() {
        error = nil
        Task { await model.connectIntervals() }
    }
}
