import SwiftUI

/// Strava: what is sent and to whom (before connecting); once connected, "Automatically sync" (all or some workout types),
/// questions waiting for the person, the KROK line switch, "Recent workouts" (with a Sync button per workout) and disconnect.
/// Plain text sits outside the white boxes, so only things you can tap look tappable.
struct StravaSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    /// Strava's own orange, for the connect button (to be replaced by Strava's official button artwork before release).
    private static let stravaOrange = Color(red: 252 / 255, green: 82 / 255, blue: 0)

    private var sv: StravaStatus { model.strava ?? .notConnected }
    private var settings: StravaStatus.Settings { model.stravaSettings }

    var body: some View {
        NavigationStack {
            Form {
                if !sv.connected || sv.needsReconnect {
                    Section {
                        Text(Copy.Strava.intro).font(.subheadline).foregroundStyle(.secondary).plainFormRow()
                        if sv.needsReconnect {
                            Label(Copy.Strava.reconnectNeeded, systemImage: "exclamationmark.triangle.fill")
                                .font(.subheadline)
                                .foregroundStyle(.orange)
                                .plainFormRow()
                                .accessibilityIdentifier("stravaReconnect")
                        }
                        errorRow
                    }
                    consentSection
                } else {
                    Section {
                        connectedRow
                        errorRow
                    }
                    if !model.stravaPendingTypes.isEmpty { waitingSection }
                    sendSection
                    if settings.mode == "types" { typesSection }
                    krokLineSection
                    Section {
                        NavigationLink(Copy.Strava.recentRow) { StravaRecentView().environmentObject(model) }
                            .accessibilityIdentifier("stravaRecent")
                    }
                }
                if sv.connected {
                    Section {
                        Button(Copy.Strava.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("stravaDisconnect")
                    } footer: {
                        Text(Copy.Strava.compatible)
                    }
                }
            }
            .navigationTitle(Copy.Strava.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { Button(Copy.Strava.done) { dismiss() } }
            }
            .confirmationDialog(Copy.Strava.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.Strava.disconnectConfirm, role: .destructive) { Task { await model.disconnectStrava() } }
            } message: {
                Text(Copy.Strava.disconnectMessage)
            }
        }
        // Errors show inside this sheet (the app-wide alert sits underneath it).
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .task {
            model.reportScreen("strava")
            await model.refreshStatus()
            await model.loadStravaTypes()
        }
    }

    @ViewBuilder private var errorRow: some View {
        if let error {
            Text(error)
                .font(.footnote)
                .foregroundStyle(.red)
                .plainFormRow()
                .accessibilityIdentifier("stravaError")
        }
    }

    // MARK: Not connected

    @ViewBuilder private var consentSection: some View {
        Section {
            // What is sent and to whom: plain lines above the button, not in boxes (they are not buttons).
            VStack(alignment: .leading, spacing: 10) {
                ForEach(Array([Copy.Strava.consentWhat, Copy.Strava.consentVisibility, Copy.Strava.consentStop].enumerated()), id: \.offset) { i, line in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("•").accessibilityHidden(true)
                        Text(line).accessibilityIdentifier("stravaConsent\(i)")
                    }
                    .font(.subheadline)
                }
            }
            .plainFormRow()
        } header: {
            Text(Copy.Strava.consentTitle)
        }
        Section {
            Button {
                error = nil
                Task { await model.connectStrava() }
            } label: {
                HStack {
                    Spacer()
                    Text(model.busy ? Copy.Strava.connecting : Copy.Strava.connect).bold()
                    if model.busy { ProgressView().tint(.white) }
                    Spacer()
                }
                .foregroundStyle(.white)
                .padding(.vertical, 6)
            }
            .listRowBackground(Self.stravaOrange)
            .disabled(model.busy)
            .accessibilityIdentifier("stravaConnect")
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                Text(Copy.Strava.consentFooter)
                Text(Copy.Strava.compatible)
            }
        }
    }

    // MARK: Connected

    /// "Connected" and what that means, as plain text (not a box).
    private var connectedRow: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(Copy.Strava.connected, systemImage: "checkmark.circle.fill")
                .font(.headline)
                .labelStyle(GreenIconLabel())
            Text(Copy.Strava.connectedIntro).font(.subheadline).foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("stravaStatus")
        .plainFormRow()
    }

    private var waitingSection: some View {
        Section {
            ForEach(model.stravaPendingTypes, id: \.self) { type in
                VStack(alignment: .leading, spacing: 8) {
                    Text(Copy.Strava.askType(type)).font(.subheadline.weight(.semibold))
                    HStack {
                        Button(Copy.Strava.yes) { Task { await model.answerStravaType(type, send: true) } }
                            .buttonStyle(.borderedProminent)
                            .accessibilityIdentifier("stravaYes.\(type)")
                        Button(Copy.Strava.no) { Task { await model.answerStravaType(type, send: false) } }
                            .buttonStyle(.bordered)
                            .accessibilityIdentifier("stravaNo.\(type)")
                    }
                }
                .padding(.vertical, 4)
            }
        } header: {
            Text(Copy.Strava.waitingTitle)
        } footer: {
            Text(Copy.Strava.askFooter)
        }
    }

    private var sendSection: some View {
        Section {
            Picker(Copy.Strava.sendTitle, selection: Binding(get: { settings.mode }, set: { mode in
                var next = settings
                next.mode = mode
                Task { await model.setStravaSettings(next) }
            })) {
                Text(Copy.Strava.allWorkouts).tag("all")
                Text(Copy.Strava.chooseTypes).tag("types")
            }
            .pickerStyle(.inline)
            .labelsHidden()
            .accessibilityIdentifier("stravaMode")
        } header: {
            Text(Copy.Strava.sendTitle)
        }
    }

    /// Under "Some workouts": its own box with its own heading, so it reads as part of that choice.
    private var typesSection: some View {
        Section {
            if model.stravaUserTypes.isEmpty {
                if model.stravaTypesLoading {
                    HStack(spacing: 10) {
                        ProgressView()
                        Text(Copy.Strava.loadingTypes).font(.footnote).foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("stravaTypesLoading")
                } else {
                    Text(Copy.Strava.noTypes).font(.footnote).foregroundStyle(.secondary)
                }
            }
            ForEach(model.stravaUserTypes, id: \.self) { type in
                Toggle(type, isOn: Binding(get: { settings.types.contains(type) }, set: { on in
                    var next = settings
                    next.types = on ? Array(Set(next.types).union([type])).sorted() : next.types.filter { $0 != type }
                    Task { await model.setStravaSettings(next) }
                }))
                .accessibilityIdentifier("stravaType.\(type)")
            }
        } header: {
            Text(Copy.Strava.typesTitle)
        } footer: {
            Text(Copy.Strava.typesFooter)
        }
    }

    private var krokLineSection: some View {
        Section {
            Toggle(Copy.Strava.krokLine, isOn: Binding(get: { settings.addsKrokLine }, set: { on in
                var next = settings
                next.krokLine = on
                Task { await model.setStravaSettings(next) }
            }))
            .accessibilityIdentifier("stravaKrokLine")
        } footer: {
            Text(Copy.Strava.krokLineFooter)
        }
    }
}

/// A label whose icon is green (the "Connected" line).
struct GreenIconLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 8) {
            configuration.icon.foregroundStyle(.green).accessibilityHidden(true)
            configuration.title
        }
    }
}

/// "Recent workouts": every workout of the last 30 days (at most 50), newest first. A row shows Sync (a button), Syncing…,
/// Synced, Failed, Check Strava, or Can't sync with a short reason. Automatic syncs show the same words.
struct StravaRecentView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        Form {
            Section {
                if model.stravaRecent.isEmpty {
                    if model.stravaRecentLoading {
                        HStack(spacing: 10) {
                            ProgressView()
                            Text(Copy.Strava.recentLoading).font(.footnote).foregroundStyle(.secondary)
                        }
                        .accessibilityIdentifier("stravaRecentLoading")
                    } else {
                        Text(Copy.Strava.recentEmpty).font(.footnote).foregroundStyle(.secondary)
                            .accessibilityIdentifier("stravaRecentEmpty")
                    }
                }
                ForEach(model.stravaRecent) { row in
                    StravaRecentRowView(row: row, status: model.stravaRowStatus(row)) {
                        Task { await model.syncStravaWorkout(row.workout) }
                    }
                }
            } footer: {
                Text(Copy.Strava.recentFooter)
            }
        }
        .navigationTitle(Copy.Strava.recentTitle)
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.loadStravaRecent() }
        .refreshable { await model.loadStravaRecent() }
    }
}

struct StravaRecentRowView: View {
    let row: StravaRecentRow
    let status: StravaRowStatus
    let sync: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.workout.actName).font(.subheadline.weight(.semibold))
                Text(Date(timeIntervalSince1970: Double(row.workout.startMs) / 1000), format: .dateTime.weekday(.abbreviated).day().month().hour().minute())
                    .font(.footnote).foregroundStyle(.secondary)
                if case .cantSync(let reason) = status {
                    Text(Copy.Strava.cantSyncReason(reason)).font(.footnote).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 8)
            trailing
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("stravaRow.\(row.id)")
    }

    @ViewBuilder private var trailing: some View {
        switch status {
        case .sync:
            Button(Copy.Strava.sync, action: sync)
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .accessibilityIdentifier("stravaSync.\(row.id)")
        case .syncing:
            HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text(Copy.Strava.syncingNow)
            }
            .font(.footnote).foregroundStyle(.secondary)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("stravaSyncing.\(row.id)")
        case .synced:
            Label(Copy.Strava.synced, systemImage: "checkmark.circle.fill")
                .labelStyle(GreenIconLabel())
                .font(.footnote.weight(.semibold))
                .accessibilityIdentifier("stravaSynced.\(row.id)")
        case .failed:
            Text(Copy.Strava.failed).font(.footnote.weight(.semibold)).foregroundStyle(.red)
        case .check:
            Text(Copy.Strava.check).font(.footnote.weight(.semibold)).foregroundStyle(.orange)
        case .cantSync:
            Text(Copy.Strava.cantSync).font(.footnote).foregroundStyle(.secondary)
                .accessibilityIdentifier("stravaCantSync.\(row.id)")
        }
    }
}
