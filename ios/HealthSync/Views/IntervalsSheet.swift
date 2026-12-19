import SwiftUI

/// Intervals.icu: the coach's plan in and finished workouts out, through one sign-in on Intervals.icu's own page (official
/// OAuth). Before connecting: what is read, what is sent and to whom. Once connected: the plan's status, "Automatically
/// sync" (as Strava's, with Save/Cancel), "Recent workouts" and disconnect. If the person unticked one half on Intervals.icu's
/// page, that half says so and offers "Connect again". The token stays on KROK's server; the phone never sees it.
struct IntervalsSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    /// Unsaved "Automatically sync" choice (nil: nothing changed yet).
    @State private var draft: IntervalsStatus.SendSettings?
    /// Unsaved "Daily wellness" choice (nil: nothing changed yet).
    @State private var wellnessDraft: IntervalsStatus.WellnessSettings?
    @State private var confirmDiscard = false
    @State private var saving = false
    private static let ok = Color.green

    private var icu: IntervalsStatus { model.intervals ?? .notConnected }
    private var showConnect: Bool { !icu.connected || icu.needsReconnect }
    private var settings: IntervalsStatus.SendSettings { draft ?? model.intervalsSend }
    private var wellnessSettings: IntervalsStatus.WellnessSettings { wellnessDraft ?? model.intervalsWellness }
    private var changed: Bool {
        icu.connected && ((draft != nil && draft != model.intervalsSend) || (wellnessDraft != nil && wellnessDraft != model.intervalsWellness))
    }
    /// The person's own workout types, plus chosen ones Apple Health no longer has.
    private var types: [String] { model.stravaUserTypes + settings.types.filter { !model.stravaUserTypes.contains($0) }.sorted() }

    private func edit(_ change: (inout IntervalsStatus.SendSettings) -> Void) {
        var next = settings
        change(&next)
        draft = next == model.intervalsSend ? nil : next
    }

    private func editWellness(_ change: (inout IntervalsStatus.WellnessSettings) -> Void) {
        var next = wellnessSettings
        change(&next)
        wellnessDraft = next == model.intervalsWellness ? nil : next
    }

    private func save() {
        guard changed else { return dismiss() }
        let nextSend = draft
        let nextWellness = wellnessDraft
        saving = true
        Task {
            var ok = true
            if let nextSend { ok = await model.setIntervalsSend(nextSend) && ok }
            if ok, let nextWellness { ok = await model.setIntervalsWellness(nextWellness) && ok }
            saving = false
            if ok {
                draft = nil
                wellnessDraft = nil
                dismiss()
            }
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                if showConnect {
                    Section {
                        // Signed out by Intervals.icu: only the warning and one "Connect again" button (owner, 19 Dec 2026).
                        if !icu.needsReconnect {
                            Text(Copy.Intervals.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                        }
                        if icu.needsReconnect {
                            Label(Copy.Intervals.reconnectNeeded, systemImage: "exclamationmark.triangle.fill")
                                .smallText()
                                .foregroundStyle(.orange)
                                .plainFormRow()
                                .accessibilityIdentifier("intervalsReconnect")
                        }
                    }
                    connectSection
                } else {
                    Section {
                        statusRow
                        errorRow
                        // The person unticked the calendar on Intervals.icu's page: offer the sign-in again for it.
                        if !icu.readsPlan { connectButton }
                    }
                    if icu.sends {
                        sendSection
                        Section {
                            NavigationLink(Copy.Strava.recentRow) { IntervalsRecentView().environmentObject(model) }
                                .accessibilityIdentifier("intervalsRecent")
                        }
                    } else {
                        sendOffSection
                    }
                    if icu.offersWellness {
                        if icu.sendsWellness {
                            wellnessSection
                        } else {
                            wellnessOffSection
                        }
                    }
                }
                if icu.connected {
                    Section {
                        Button(Copy.Intervals.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("intervalsDisconnect")
                    } footer: {
                        Text(Copy.Intervals.connectedFooter(readsPlan: icu.readsPlan, sends: icu.sends, sendsWellness: icu.offersWellness && icu.sendsWellness))
                    }
                }
            }
            .navigationTitle(Copy.Intervals.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if changed {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(Copy.Strava.cancel) { confirmDiscard = true }
                            .disabled(saving)
                            .accessibilityIdentifier("intervalsCancel")
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(Copy.Strava.save, action: save)
                            .fontWeight(.semibold)
                            .disabled(saving)
                            .accessibilityIdentifier("intervalsSave")
                    }
                } else {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(Copy.Intervals.done) { dismiss() }.accessibilityIdentifier("intervalsDone")
                    }
                }
            }
            .interactiveDismissDisabled(changed)
            .confirmationDialog(Copy.Intervals.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.Intervals.disconnectConfirm, role: .destructive) { Task { await model.disconnectIntervals() } }
            } message: {
                Text(Copy.Intervals.disconnectMessage)
            }
        }
        .confirmationDialog(Copy.Strava.discardTitle, isPresented: $confirmDiscard, titleVisibility: .visible) {
            Button(Copy.Strava.discard, role: .destructive) { draft = nil; wellnessDraft = nil; dismiss() }
            Button(Copy.Strava.keepEditing, role: .cancel) {}
        }
        // Errors show inside this sheet (the app-wide alert sits underneath it).
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            error = message
            model.errorMessage = nil
        }
        .onDisappear { model.intervalsOpenedFrom = "intervals" }
        .task {
            model.reportScreen("training_plan")
            await model.refreshStatus()
            await model.loadStravaTypes()
        }
    }

    @ViewBuilder private var errorRow: some View {
        if let error {
            Text(error)
                .captionText()
                .foregroundStyle(.red)
                .plainFormRow()
                .accessibilityIdentifier("intervalsError")
        }
    }

    private var statusRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: icu.status == "error" ? "arrow.clockwise" : "checkmark.circle.fill")
                .foregroundStyle(icu.status == "error" ? Color.secondary : Self.ok)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(Copy.Intervals.connected).bodyText(.semibold)
                Text(statusLine).smallText().foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("intervalsStatus")
        .plainFormRow()
    }

    private var statusLine: String {
        if !icu.readsPlan { return Copy.Intervals.planOff }
        if icu.status == "syncing" || icu.lastSyncDate == nil { return Copy.Intervals.syncing }
        if icu.status == "error" { return Copy.Intervals.problem }
        let ago = icu.lastSyncDate.map { SyncStatus.ago($0, now: Date()) } ?? ""
        return Copy.Intervals.planned(icu.planned) + " · " + Copy.Intervals.updated(ago)
    }

    // MARK: Not connected

    @ViewBuilder private var connectSection: some View {
        if !icu.connected {
            Section {
                // What is read, what is sent and to whom: plain lines above the button, not in boxes.
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(Array([Copy.Intervals.pointSignIn, Copy.Intervals.pointRead, Copy.Intervals.pointSend, Copy.Intervals.pointStored].enumerated()), id: \.offset) { i, line in
                        point(line).accessibilityIdentifier("intervalsConsent\(i)")
                    }
                }
                .plainFormRow()
            } header: {
                Text(Copy.Intervals.consentTitle)
            }
        }
        Section {
            connectButton
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                if !icu.connected { Text(Copy.Intervals.consentFooter) }
                if let error {
                    Text(error)
                        .foregroundStyle(.red)
                        .accessibilityIdentifier("intervalsError")
                }
            }
        }
    }

    private var connectButton: some View {
        Button(action: connect) {
            HStack(spacing: 10) {
                Text(model.busy ? Copy.Intervals.connecting : icu.connected ? Copy.Intervals.reconnect : Copy.Intervals.connect)
                if model.busy { ProgressView().tint(Theme.buttonText) }
            }
        }
        .buttonStyle(PillButtonStyle())
        .disabled(model.busy)
        .plainFormRow()
        .listRowInsets(EdgeInsets())
        .accessibilityIdentifier("intervalsConnect")
    }

    private func point(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text("•").accessibilityHidden(true)
            Text(text).fixedSize(horizontal: false, vertical: true)
        }
        .smallText()
    }

    private func connect() {
        error = nil
        Task { await model.connectIntervals() }
    }

    // MARK: Connected

    /// "All workouts" / "Some workouts" with the person's own types inside the same box, as Strava's.
    private var sendSection: some View {
        Section {
            Picker(Copy.Strava.sendTitle, selection: Binding(get: { settings.mode }, set: { mode in edit { $0.mode = mode } })) {
                Text(Copy.Strava.allWorkouts).tag("all")
                Text(Copy.Strava.chooseTypes).tag("types")
            }
            .pickerStyle(.inline)
            .labelsHidden()
            .accessibilityIdentifier("intervalsMode")
            if settings.mode == "types" { typeRows }
        } header: {
            Text(Copy.Strava.sendTitle)
        } footer: {
            Text(Copy.Intervals.skipLine)
        }
    }

    @ViewBuilder private var typeRows: some View {
        Group {
            if types.isEmpty {
                if model.stravaTypesLoading {
                    HStack(spacing: 10) {
                        ProgressView()
                        Text(Copy.Strava.loadingTypes).captionText().foregroundStyle(Theme.muted)
                    }
                    .accessibilityElement(children: .combine)
                } else {
                    Text(Copy.Strava.noTypes).captionText().foregroundStyle(Theme.muted)
                }
            }
            ForEach(types, id: \.self) { type in
                Toggle(type, isOn: Binding(get: { settings.types.contains(type) }, set: { on in
                    edit { $0.types = on ? Array(Set($0.types).union([type])).sorted() : $0.types.filter { $0 != type } }
                }))
                .smallText()
                .accessibilityIdentifier("intervalsType.\(type)")
            }
        }
        .listRowInsets(EdgeInsets(top: 6, leading: 40, bottom: 6, trailing: 20))
    }

    /// The person unticked "activities" on Intervals.icu's page: say so, and offer the sign-in again.
    private var sendOffSection: some View {
        Section {
            Text(Copy.Intervals.sendOff).smallText().foregroundStyle(Theme.muted).plainFormRow()
                .accessibilityIdentifier("intervalsSendOff")
            connectButton
        } header: {
            Text(Copy.Strava.sendTitle)
        }
    }

    private var wellnessSection: some View {
        Section {
            Toggle(Copy.Intervals.wellnessRestingHr, isOn: Binding(get: { wellnessSettings.restingHr }, set: { on in editWellness { $0.restingHr = on } }))
                .smallText()
                .accessibilityIdentifier("intervalsWellnessRestingHr")
            Toggle(Copy.Intervals.wellnessHrv, isOn: Binding(get: { wellnessSettings.hrv }, set: { on in editWellness { $0.hrv = on } }))
                .smallText()
                .accessibilityIdentifier("intervalsWellnessHrv")
            Toggle(Copy.Intervals.wellnessSpo2, isOn: Binding(get: { wellnessSettings.spo2 }, set: { on in editWellness { $0.spo2 = on } }))
                .smallText()
                .accessibilityIdentifier("intervalsWellnessSpo2")
        } header: {
            Text(Copy.Intervals.wellnessTitle)
        } footer: {
            Text(Copy.Intervals.wellnessFooter)
        }
    }

    private var wellnessOffSection: some View {
        Section {
            Text(Copy.Intervals.wellnessOff).smallText().foregroundStyle(Theme.muted).plainFormRow()
                .accessibilityIdentifier("intervalsWellnessOff")
            connectButton
        } header: {
            Text(Copy.Intervals.wellnessTitle)
        }
    }
}

/// Intervals.icu's "Recent workouts": the same list as Strava's. A session Intervals.icu already had (from the watch, Strava or
/// another app) reads "Already on Intervals.icu · Skipped". Tapping a synced row, one KROK couldn't confirm ("Check
/// Intervals.icu") or one Intervals.icu refused offers "Sync again".
struct IntervalsRecentView: View {
    @EnvironmentObject var model: AppModel
    @State private var again: StravaRecentRow?

    var body: some View {
        Form {
            Section {
                if model.intervalsRecent.isEmpty {
                    if model.intervalsRecentLoading {
                        HStack(spacing: 10) {
                            ProgressView()
                            Text(Copy.Strava.recentLoading).captionText().foregroundStyle(Theme.muted)
                        }
                    } else {
                        Text(Copy.Strava.recentEmpty(days: model.intervalsRecentDays)).captionText().foregroundStyle(Theme.muted)
                            .accessibilityIdentifier("intervalsRecentEmpty")
                    }
                }
                ForEach(model.intervalsRecent) { row in
                    let status = model.intervalsRowStatus(row)
                    let offersAgain = status.intervalsOffersAgain && row.canSyncAgain
                    StravaRecentRowView(row: row, status: status, prefix: "intervals", checkText: Copy.Intervals.check) {
                        Task { await model.syncIntervalsWorkout(row.workout) }
                    }
                    .contentShape(Rectangle())
                    .onTapGesture { if offersAgain { again = row } }
                    .accessibilityAction(named: Copy.Strava.syncAgain) { if offersAgain { again = row } }
                }
            } footer: {
                Text(Copy.Strava.recentFooter(days: model.intervalsRecentDays, max: model.intervalsRecentMax))
            }
        }
        .navigationTitle(Copy.Strava.recentTitle)
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(again.map { StravaRecentRowView.title($0) } ?? "", isPresented: Binding(get: { again != nil }, set: { if !$0 { again = nil } }),
                            titleVisibility: .visible, presenting: again) { row in
            Button(Copy.Strava.syncAgain) { Task { await model.syncIntervalsWorkout(row.workout, again: true) } }
                .accessibilityIdentifier("intervalsSyncAgain")
            Button(Copy.Strava.cancel, role: .cancel) {}
        } message: { row in
            Text(Copy.Intervals.againMessage(model.intervalsRowStatus(row)))
        }
        .task { await model.loadIntervalsRecent() }
        .refreshable { await model.loadIntervalsRecent() }
    }
}
