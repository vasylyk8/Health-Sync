import SwiftUI

/// Strava: what is sent and to whom (before connecting), then what KROK sends, questions waiting for the person,
/// recent workouts (once there are any) and disconnect. Sending is automatic only; there is no send button (docs/STRAVA.md).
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
                Section {
                    Text(Copy.Strava.intro)
                } footer: {
                    Text(Copy.Strava.compatible)
                }
                if let error {
                    Section {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(.red)
                            .accessibilityIdentifier("stravaError")
                    }
                }
                if !sv.connected || sv.needsReconnect {
                    if sv.needsReconnect { reconnectSection }
                    consentSection
                } else {
                    connectedSection
                    if !model.stravaPendingTypes.isEmpty { waitingSection }
                    sendSection
                    Section {
                        NavigationLink(Copy.Strava.pastRow) { StravaPastView().environmentObject(model) }
                            .accessibilityIdentifier("stravaPast")
                    }
                    if !model.stravaItems.isEmpty { recentSection }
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

    // MARK: Not connected

    private var reconnectSection: some View {
        Section {
            Label(Copy.Strava.reconnectNeeded, systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
                .accessibilityIdentifier("stravaReconnect")
        }
    }

    private var consentSection: some View {
        Section {
            ForEach(Array([Copy.Strava.consentWhat, Copy.Strava.consentVisibility, Copy.Strava.consentStop].enumerated()), id: \.offset) { i, line in
                Text(line).font(.subheadline).accessibilityIdentifier("stravaConsent\(i)")
            }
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
        } header: {
            Text(Copy.Strava.consentTitle)
        } footer: {
            Text(Copy.Strava.consentFooter)
        }
    }

    // MARK: Connected

    private var connectedSection: some View {
        Section {
            HStack(spacing: 10) {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityHidden(true)
                Text(Copy.Strava.connected).font(.headline)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("stravaStatus")
        }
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
            if settings.mode == "types" {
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
            }
            Toggle(Copy.Strava.krokLine, isOn: Binding(get: { settings.addsKrokLine }, set: { on in
                var next = settings
                next.krokLine = on
                Task { await model.setStravaSettings(next) }
            }))
            .accessibilityIdentifier("stravaKrokLine")
        } header: {
            Text(Copy.Strava.sendTitle)
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                if settings.mode == "types" { Text(Copy.Strava.typesFooter) }
                Text(Copy.Strava.krokLineFooter)
            }
        }
    }

    private var recentSection: some View {
        Section {
            let items = Array(model.stravaItems.prefix(20))
            ForEach(items, id: \.id) { item in
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.actName).font(.subheadline.weight(.semibold))
                    Text(Date(timeIntervalSince1970: Double(item.startMs) / 1000), format: .dateTime.weekday(.abbreviated).day().month().hour().minute())
                        .font(.footnote).foregroundStyle(.secondary)
                    Text(line(item)).font(.footnote)
                }
                .accessibilityElement(children: .combine)
            }
        } header: {
            Text(Copy.Strava.recentTitle)
        }
    }

    /// For a sent workout, KROK's server record says where it is; otherwise the phone's own reason.
    private func line(_ item: StravaPushItem) -> String {
        if item.state == .sent {
            let delivery = sv.recent.first { $0.workoutId == item.id }
            return Copy.Strava.state(delivery?.state ?? item.reason ?? "posted", reason: delivery?.reason)
        }
        return Copy.Strava.local(item.reason)
    }
}

/// "Past workouts": the last 30 days that were not sent automatically (before connecting, a type not chosen), each with
/// its own Send button. Sent ones move to "Recent" on the Strava screen.
struct StravaPastView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        Form {
            Section {
                if model.stravaPast.isEmpty {
                    if model.stravaPastLoading {
                        HStack(spacing: 10) {
                            ProgressView()
                            Text(Copy.Strava.pastLoading).font(.footnote).foregroundStyle(.secondary)
                        }
                    } else {
                        Text(Copy.Strava.pastEmpty).font(.footnote).foregroundStyle(.secondary)
                            .accessibilityIdentifier("stravaPastEmpty")
                    }
                }
                ForEach(model.stravaPast, id: \.id) { w in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(w.actName).font(.subheadline.weight(.semibold))
                            Text(Date(timeIntervalSince1970: Double(w.startMs) / 1000), format: .dateTime.weekday(.abbreviated).day().month().hour().minute())
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if model.stravaSending.contains(w.id) {
                            ProgressView()
                        } else {
                            Button(Copy.Strava.send) { Task { await model.sendStravaPast(w) } }
                                .buttonStyle(.bordered)
                                .accessibilityIdentifier("stravaSend.\(w.id)")
                        }
                    }
                    .accessibilityElement(children: .contain)
                }
            } footer: {
                Text(Copy.Strava.pastFooter)
            }
        }
        .navigationTitle(Copy.Strava.pastTitle)
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.loadStravaPast() }
    }
}
