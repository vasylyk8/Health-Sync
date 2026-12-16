import SwiftUI

struct SuuntoSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var confirmDisconnect = false
    @State private var error: String?

    private var status: SuuntoStatus? { model.suunto }
    private var connected: Bool { status?.connected == true }

    var body: some View {
        NavigationStack {
            Form {
                if let s = status, s.connected {
                    statusSection(s)
                    if s.needsReconnect { reconnectSection }
                    disconnectSection
                } else {
                    connectSection
                }
            }
            .navigationTitle(Copy.Suunto.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Suunto.done) { dismiss() }.accessibilityIdentifier("suuntoDone")
                }
            }
            .alert(Copy.Errors.title, isPresented: .init(get: { error != nil }, set: { if !$0 { error = nil } })) {
                Button(Copy.Common.ok, role: .cancel) { error = nil }
            } message: {
                Text(error ?? "")
            }
            .onChange(of: model.errorMessage) { _, msg in
                if let msg { error = msg; model.errorMessage = nil }
            }
            .task {
                model.reportScreen("suunto")
                await model.refreshStatus()
            }
        }
    }

    private func statusSection(_ s: SuuntoStatus) -> some View {
        Section {
            HStack(spacing: 12) {
                if s.needsReconnect {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                } else if s.status == "syncing" {
                    ProgressView().controlSize(.small)
                } else if s.status == "error" {
                    Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange)
                } else {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(statusTitle(s)).font(.body.weight(.semibold))
                    if let line = statusSubtitle(s) {
                        Text(line).font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
            .padding(.vertical, 4)
        }
    }

    private func statusTitle(_ s: SuuntoStatus) -> String {
        if s.needsReconnect { return Copy.Suunto.reconnect }
        switch s.status {
        case "syncing": return Copy.Suunto.syncing
        case "error": return Copy.Suunto.problem
        default: return Copy.Suunto.connected
        }
    }

    private func statusSubtitle(_ s: SuuntoStatus) -> String? {
        if s.needsReconnect { return Copy.Suunto.reconnectNeeded }
        if s.status == "error" { return Copy.Suunto.problem }
        var parts = [Copy.Suunto.summary(workouts: s.workouts, days: s.days)]
        if let date = s.lastSyncDate {
            let rel = RelativeDateTimeFormatter()
            rel.unitsStyle = .abbreviated
            parts.append(Copy.Suunto.updated(rel.localizedString(for: date, relativeTo: Date())))
        }
        return parts.joined(separator: " · ")
    }

    private var reconnectSection: some View {
        Section {
            Button {
                Task { await model.connectSuunto() }
            } label: {
                if model.busy { ProgressView().tint(.white) } else { Text(Copy.Suunto.reconnect) }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .listRowInsets(EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16))
            .listRowBackground(Color.clear)
            .accessibilityIdentifier("suuntoConnect")
        }
    }

    private var connectSection: some View {
        Group {
            Section {
                Text(Copy.Suunto.intro).font(.subheadline).foregroundStyle(.secondary)
            }
            Section {
                pointRow(Copy.Suunto.pointSignIn)
                pointRow(Copy.Suunto.pointRead)
                pointRow(Copy.Suunto.pointCloudOnly)
            }
            Section {
                Button {
                    Task { await model.connectSuunto() }
                } label: {
                    if model.busy { ProgressView().tint(.white) } else { Text(Copy.Suunto.connect) }
                }
                .buttonStyle(PillButtonStyle())
                .disabled(model.busy)
                .listRowInsets(EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16))
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("suuntoConnect")
            } footer: {
                Text(Copy.Suunto.official)
            }
        }
    }

    private func pointRow(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text("•").foregroundStyle(.secondary)
            Text(text).font(.subheadline)
        }
        .padding(.vertical, 2)
    }

    private var disconnectSection: some View {
        Section {
            Button(Copy.Suunto.disconnect, role: .destructive) { confirmDisconnect = true }
                .disabled(model.busy)
                .accessibilityIdentifier("suuntoDisconnect")
                .confirmationDialog(Copy.Suunto.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                    Button(Copy.Suunto.disconnectConfirm, role: .destructive) {
                        Task { await model.disconnectSuunto() }
                    }
                    Button(Copy.Common.cancel, role: .cancel) {}
                } message: {
                    Text(Copy.Suunto.disconnectMessage)
                }
        } footer: {
            Text(Copy.Suunto.official)
        }
    }
}
