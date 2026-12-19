import SwiftUI
import UniformTypeIdentifiers

/// Garmin Connect GDPR export-ZIP history importer (docs/integrations/plans/garmin-export-zip.md):
/// parses the ZIP locally on-device, strips excluded clinical/PII categories and GPS routes, and uploads batches.
struct GarminSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var pickingFile = false
    @State private var progress: Double?
    @State private var error: String?
    @State private var confirmRemove = false
    private static let ok = Color.green

    private var gm: GarminStatus { model.garmin ?? .notConnected }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if gm.connected {
                        statusRow
                    } else {
                        notice
                    }
                }
                importSection
                if gm.connected {
                    Section {
                        Button(Copy.Garmin.remove, role: .destructive) { confirmRemove = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("garminRemove")
                    } footer: {
                        Text(Copy.Garmin.official)
                    }
                }
            }
            .navigationTitle(Copy.Garmin.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Garmin.done) { dismiss() }.accessibilityIdentifier("garminDone")
                }
            }
            .fileImporter(isPresented: $pickingFile, allowedContentTypes: [.zip], allowsMultipleSelection: false) { result in
                switch result {
                case .success(let urls):
                    guard let url = urls.first else { return }
                    startImport(url: url)
                case .failure(let err):
                    error = err.localizedDescription
                }
            }
            .confirmationDialog(Copy.Garmin.remove, isPresented: $confirmRemove, titleVisibility: .visible) {
                Button(Copy.Garmin.removeConfirm, role: .destructive) { Task { await model.disconnectGarmin() } }
            } message: {
                Text(Copy.Garmin.removeMessage)
            }
        }
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("garmin")
            await model.refreshStatus()
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: gm.status == "error" ? "arrow.clockwise" : "checkmark.circle.fill")
                .foregroundStyle(gm.status == "error" ? Color.secondary : Self.ok)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(Copy.Garmin.connected).bodyText(.semibold)
                Text(statusLine).smallText().foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("garminStatus")
        .plainFormRow()
    }

    private var statusLine: String {
        if gm.status == "error" { return Copy.Garmin.problem }
        if gm.status == "syncing" || gm.lastSyncDate == nil { return Copy.Garmin.syncing }
        let ago = gm.lastSyncDate.map { SyncStatus.ago($0, now: Date()) } ?? ""
        return Copy.Garmin.summary(workouts: gm.workouts, days: gm.days, skippedFiles: gm.skippedFiles) + " · " + Copy.Garmin.updated(ago)
    }

    /// The one thing worth a card: automatic syncing is on its way, and the ZIP is the temporary route (owner, 19 Dec 2026).
    private var notice: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(Copy.Garmin.noticeTitle).bodyText(.semibold)
            Text(Copy.Garmin.noticeBody).smallText().foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("garminNotice")
        .plainFormRow()
    }

    @ViewBuilder private var importSection: some View {
        if !gm.connected {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text(Copy.Garmin.intro).bodyText().fixedSize(horizontal: false, vertical: true)
                    Text(Copy.Garmin.pointHow).smallText().foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                }
                .plainFormRow()
            }
        }
        Section {
            if let progress {
                VStack(alignment: .leading, spacing: 8) {
                    Text(Copy.Garmin.importing).smallText().foregroundStyle(Theme.muted)
                    ProgressView(value: progress)
                }
                .plainFormRow()
            }
            Button(action: pickFile) {
                HStack(spacing: 10) {
                    Text(model.busy ? Copy.Garmin.importing : gm.connected ? Copy.Garmin.importNewer : Copy.Garmin.importZip)
                    if model.busy { ProgressView().tint(Theme.buttonText) }
                }
            }
            .buttonStyle(PillButtonStyle())
            .disabled(model.busy)
            .plainFormRow()
            .listRowInsets(EdgeInsets())
            .accessibilityIdentifier("garminImport")
        } footer: {
            if let error {
                Text(error)
                    .captionText()
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("garminError")
            }
        }
    }

    private func pickFile() {
        error = nil
        pickingFile = true
    }

    private func startImport(url: URL) {
        error = nil
        progress = 0.05
        Task {
            await model.importGarminExport(url: url) { p in
                progress = p
            }
            progress = nil
        }
    }
}
