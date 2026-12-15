import SwiftUI

/// Strava: what is sent and to whom (before connecting); once connected, "Automatically sync" (all workouts, or some with
/// the person's own types listed inside the same box), questions waiting for the person, "Recent workouts" and disconnect.
/// Settings changes wait for Save (Done turns into Save, and Cancel appears); swiping the sheet away is blocked meanwhile.
/// Plain text sits outside the white boxes, so only things you can tap look tappable.
struct StravaSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var confirmDisconnect = false
    /// Unsaved settings (nil: nothing changed yet; the screen shows the saved ones).
    @State private var draft: StravaStatus.Settings?
    @State private var confirmDiscard = false
    @State private var saving = false

    private var sv: StravaStatus { model.strava ?? .notConnected }
    private var settings: StravaStatus.Settings { draft ?? model.stravaSettings }
    private var changed: Bool { sv.connected && draft != nil && draft != model.stravaSettings }

    private func edit(_ change: (inout StravaStatus.Settings) -> Void) {
        var next = settings
        change(&next)
        draft = next == model.stravaSettings ? nil : next
    }

    private func save() {
        guard let next = draft else { return dismiss() }
        saving = true
        Task {
            let ok = await model.setStravaSettings(next)
            saving = false
            if ok { draft = nil; dismiss() }
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                if !sv.connected || sv.needsReconnect {
                    Section {
                        Text(Copy.Strava.intro).smallText().foregroundStyle(Theme.muted).plainFormRow()
                        if sv.needsReconnect {
                            Label(Copy.Strava.reconnectNeeded, systemImage: "exclamationmark.triangle.fill")
                                .smallText()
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
                    }
                }
            }
            .navigationTitle(Copy.Strava.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if changed {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(Copy.Strava.cancel) { confirmDiscard = true }
                            .disabled(saving)
                            .accessibilityIdentifier("stravaCancel")
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(Copy.Strava.save, action: save)
                            .fontWeight(.semibold)
                            .disabled(saving)
                            .accessibilityIdentifier("stravaSave")
                    }
                } else {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(Copy.Strava.done) { dismiss() }.accessibilityIdentifier("stravaDone")
                    }
                }
            }
            .interactiveDismissDisabled(changed)
            .confirmationDialog(Copy.Strava.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.Strava.disconnectConfirm, role: .destructive) { Task { await model.disconnectStrava() } }
            } message: {
                Text(Copy.Strava.disconnectMessage)
            }
        }
        .confirmationDialog(Copy.Strava.discardTitle, isPresented: $confirmDiscard, titleVisibility: .visible) {
            Button(Copy.Strava.discard, role: .destructive) { draft = nil; dismiss() }
            Button(Copy.Strava.keepEditing, role: .cancel) {}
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
                .captionText()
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
                    .smallText()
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
                // Strava's official "Connect with Strava" artwork, unmodified (brand guidelines), at its own size.
                Image("StravaConnect")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 193, height: 48)
                    .opacity(model.busy ? 0.5 : 1)
                    .overlay { if model.busy { ProgressView() } }
                    .frame(maxWidth: .infinity)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(model.busy)
            .plainFormRow()
            .accessibilityLabel(model.busy ? Copy.Strava.connecting : Copy.Strava.connect)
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
        VStack(alignment: .leading) {
            Label(Copy.Strava.connected, systemImage: "checkmark.circle.fill")
                .bodyText(.semibold)
                .labelStyle(GreenIconLabel())
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("stravaStatus")
        .plainFormRow()
    }

    private var waitingSection: some View {
        Section {
            ForEach(model.stravaPendingTypes, id: \.self) { type in
                VStack(alignment: .leading, spacing: 8) {
                    Text(Copy.Strava.askType(type)).smallText(.semibold)
                    HStack {
                        Button(Copy.Strava.yes) {
                            // Unsaved choices keep the newly answered type too.
                            if draft?.mode == "types" { edit { $0.types = Array(Set($0.types).union([type])).sorted() } }
                            Task { await model.answerStravaType(type, send: true) }
                        }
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

    /// "All workouts" / "Some workouts", and under "Some workouts", in the same box and indented, the person's own types.
    private var sendSection: some View {
        Section {
            Picker(Copy.Strava.sendTitle, selection: Binding(get: { settings.mode }, set: { mode in edit { $0.mode = mode } })) {
                Text(Copy.Strava.allWorkouts).tag("all")
                Text(Copy.Strava.chooseTypes).tag("types")
            }
            .pickerStyle(.inline)
            .labelsHidden()
            .accessibilityIdentifier("stravaMode")
            if settings.mode == "types" { typeRows }
        } header: {
            Text(Copy.Strava.sendTitle)
        }
    }

    /// Indented under "Some workouts" (inside its box), so the list reads as part of that choice.
    @ViewBuilder private var typeRows: some View {
        Group {
            if model.stravaUserTypes.isEmpty {
                if model.stravaTypesLoading {
                    HStack(spacing: 10) {
                        ProgressView()
                        Text(Copy.Strava.loadingTypes).captionText().foregroundStyle(Theme.muted)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("stravaTypesLoading")
                } else {
                    Text(Copy.Strava.noTypes).captionText().foregroundStyle(Theme.muted)
                }
            }
            ForEach(model.stravaUserTypes, id: \.self) { type in
                Toggle(type, isOn: Binding(get: { settings.types.contains(type) }, set: { on in
                    edit { $0.types = on ? Array(Set($0.types).union([type])).sorted() : $0.types.filter { $0 != type } }
                }))
                .smallText()
                .accessibilityIdentifier("stravaType.\(type)")
            }
        }
        .listRowInsets(EdgeInsets(top: 6, leading: 40, bottom: 6, trailing: 20))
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

/// "Recent workouts": every workout within the server's reach (a year, at most 200), newest first. A row shows the date, the distance (or
/// time) and the recording app when it is not Apple's; on the right Sync (a button), Syncing…, Synced, Failed, Check
/// Strava, or Can't sync with a short reason. Tapping (or swiping) a synced row offers "Sync again": KROK can't see Strava,
/// so a workout deleted there still reads Synced until the person sends it again.
struct StravaRecentView: View {
    @EnvironmentObject var model: AppModel
    @State private var again: StravaRecentRow?

    var body: some View {
        Form {
            Section {
                if model.stravaRecent.isEmpty {
                    if model.stravaRecentLoading {
                        HStack(spacing: 10) {
                            ProgressView()
                            Text(Copy.Strava.recentLoading).captionText().foregroundStyle(Theme.muted)
                        }
                        .accessibilityIdentifier("stravaRecentLoading")
                    } else {
                        Text(Copy.Strava.recentEmpty(days: model.stravaRecentDays)).captionText().foregroundStyle(Theme.muted)
                            .accessibilityIdentifier("stravaRecentEmpty")
                    }
                }
                ForEach(model.stravaRecent) { row in
                    let status = model.stravaRowStatus(row)
                    let offersAgain = status == .synced && row.canSyncAgain
                    StravaRecentRowView(row: row, status: status) {
                        Task { await model.syncStravaWorkout(row.workout) }
                    }
                    .contentShape(Rectangle())
                    .onTapGesture { if offersAgain { again = row } }
                    .accessibilityAction(named: Copy.Strava.syncAgain) { if offersAgain { again = row } }
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        if offersAgain {
                            Button(Copy.Strava.syncAgain) { Task { await model.syncStravaWorkout(row.workout, again: true) } }
                                .tint(.blue)
                        }
                    }
                }
            } footer: {
                Text(Copy.Strava.recentFooter(days: model.stravaRecentDays, max: model.stravaRecentMax))
            }
        }
        .navigationTitle(Copy.Strava.recentTitle)
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(again.map { StravaRecentRowView.title($0) } ?? "", isPresented: Binding(get: { again != nil }, set: { if !$0 { again = nil } }),
                            titleVisibility: .visible, presenting: again) { row in
            Button(Copy.Strava.syncAgain) { Task { await model.syncStravaWorkout(row.workout, again: true) } }
                .accessibilityIdentifier("stravaSyncAgain")
            Button(Copy.Strava.cancel, role: .cancel) {}
        } message: { _ in
            Text(Copy.Strava.syncAgainMessage)
        }
        .overlay(alignment: .bottom) {
            if let notice = model.stravaNotice {
                Text(notice)
                    .smallText(.semibold)
                    .foregroundStyle(.white)
                    .padding(.horizontal, 18).padding(.vertical, 11)
                    .background(Capsule().fill(Color(white: 0.11)))
                    .padding(.bottom, 24)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .accessibilityIdentifier("stravaNotice")
            }
        }
        .animation(.easeInOut(duration: 0.25), value: model.stravaNotice)
        .task { await model.loadStravaRecent() }
        .refreshable { await model.loadStravaRecent() }
    }
}

struct StravaRecentRowView: View {
    let row: StravaRecentRow
    let status: StravaRowStatus
    /// Accessibility ids start with it ("strava", "intervals"); the words follow the destination.
    var prefix = "strava"
    var checkText = Copy.Strava.check
    let sync: () -> Void

    /// "Dec 10 · 18.0 km · Hevy".
    static func subtitle(_ row: StravaRecentRow) -> String {
        let date = Date(timeIntervalSince1970: Double(row.workout.startMs) / 1000).formatted(.dateTime.month(.abbreviated).day())
        let detail = StravaRecentLine.detail(row.workout, metric: Locale.current.measurementSystem == .metric)
        return detail.isEmpty ? date : "\(date) · \(detail)"
    }

    /// The "Sync again" sheet's heading: "Running · Dec 9 · 18.0 km".
    static func title(_ row: StravaRecentRow) -> String { "\(row.workout.actName) · \(subtitle(row))" }

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.workout.actName).smallText(.semibold)
                Text(Self.subtitle(row))
                    .captionText().foregroundStyle(Theme.muted)
                    .accessibilityIdentifier("\(prefix)Detail.\(row.id)")
                if case .cantSync(let reason) = status {
                    Text(Copy.Strava.cantSyncReason(reason)).captionText().foregroundStyle(Theme.muted)
                }
                if status == .alreadyThere {
                    Text(Copy.Intervals.alreadyThere).captionText().foregroundStyle(Theme.muted)
                }
            }
            Spacer(minLength: 8)
            trailing
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("\(prefix)Row.\(row.id)")
    }

    @ViewBuilder private var trailing: some View {
        switch status {
        case .sync:
            Button(Copy.Strava.sync, action: sync)
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .accessibilityIdentifier("\(prefix)Sync.\(row.id)")
        case .syncing:
            HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text(Copy.Strava.syncingNow)
            }
            .captionText().foregroundStyle(Theme.muted)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("\(prefix)Syncing.\(row.id)")
        case .synced:
            Label(Copy.Strava.synced, systemImage: "checkmark.circle.fill")
                .labelStyle(GreenIconLabel())
                .captionText(.semibold)
                .accessibilityIdentifier("\(prefix)Synced.\(row.id)")
        case .already:
            Text(Copy.Strava.already).captionText(.semibold).foregroundStyle(Theme.muted)
                .accessibilityIdentifier("\(prefix)Already.\(row.id)")
        case .failed:
            Text(Copy.Strava.failed).captionText(.semibold).foregroundStyle(.red)
        case .check:
            Text(checkText).captionText(.semibold).foregroundStyle(.orange)
        case .alreadyThere:
            Text(Copy.Intervals.skipped).captionText().foregroundStyle(Theme.muted)
                .accessibilityIdentifier("\(prefix)AlreadyThere.\(row.id)")
        case .cantSync:
            Text(Copy.Strava.cantSync).captionText().foregroundStyle(Theme.muted)
                .accessibilityIdentifier("\(prefix)CantSync.\(row.id)")
        }
    }
}
