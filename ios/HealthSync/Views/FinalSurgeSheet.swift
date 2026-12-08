import SwiftUI

/// Training plan: connect Final Surge (email and password), see whether the plan is up to date, choose whether
/// AI assistants may read it, disconnect. The password is sent once to KROK's server and never kept on the phone.
struct FinalSurgeSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var password = ""
    @State private var error: String?
    @State private var confirmDisconnect = false
    @State private var webPage: WebPage?
    @FocusState private var focused: Field?
    private enum Field { case email, password }
    private static let switchOn = Color.green
    private static let resetURL = URL(string: "https://www.finalsurge.com/login")!

    private var fs: FinalSurgeStatus { model.finalSurge ?? .notConnected }
    private var showLogin: Bool { !fs.connected || fs.needsReconnect }
    private var canConnect: Bool { !model.busy && email.contains("@") && !password.isEmpty }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(Copy.FinalSurge.intro)
                }
                if fs.connected { statusSection }
                if showLogin { loginSection }
                if fs.connected && !fs.needsReconnect {
                    Section {
                        Toggle(Copy.FinalSurge.share, isOn: Binding(get: { fs.shareWithAI }, set: { on in Task { await model.setFinalSurgeSharing(on: on) } }))
                            .tint(Self.switchOn)
                            .accessibilityIdentifier("finalSurgeShare")
                    } footer: {
                        Text(Copy.FinalSurge.shareFooter)
                    }
                }
                if fs.connected {
                    Section {
                        Button(Copy.FinalSurge.disconnect, role: .destructive) { confirmDisconnect = true }
                            .disabled(model.busy)
                            .accessibilityIdentifier("finalSurgeDisconnect")
                    } footer: {
                        Text(Copy.FinalSurge.notOfficial)
                    }
                }
            }
            .navigationTitle(Copy.FinalSurge.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { Button(Copy.FinalSurge.done) { dismiss() } }
            }
            .confirmationDialog(Copy.FinalSurge.disconnect, isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button(Copy.FinalSurge.disconnectConfirm, role: .destructive) { Task { await model.disconnectFinalSurge() } }
            } message: {
                Text(Copy.FinalSurge.disconnectMessage)
            }
            .sheet(item: $webPage) { SafariView(url: $0.url).ignoresSafeArea() }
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

    private var statusSection: some View {
        Section {
            HStack(spacing: 10) {
                Image(systemName: fs.needsReconnect ? "exclamationmark.triangle.fill" : fs.status == "error" ? "arrow.clockwise" : "checkmark.circle.fill")
                    .foregroundStyle(fs.needsReconnect ? Color.orange : (fs.status == "error" ? Color.secondary : Self.switchOn))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(Copy.FinalSurge.name).font(.headline)
                    Text(statusLine).font(.subheadline).foregroundStyle(.secondary)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("finalSurgeStatus")
        }
    }

    private var statusLine: String {
        if fs.needsReconnect { return Copy.FinalSurge.reconnectNeeded }
        if fs.status == "syncing" || fs.lastSyncDate == nil { return Copy.FinalSurge.syncing }
        if fs.status == "error" { return Copy.FinalSurge.problem }
        let ago = fs.lastSyncDate.map { SyncStatus.ago($0, now: Date()) } ?? ""
        return Copy.FinalSurge.planned(fs.planned) + " · " + Copy.FinalSurge.updated(ago)
    }

    private var loginSection: some View {
        Section {
            TextField(Copy.FinalSurge.email, text: $email)
                .textContentType(.username)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($focused, equals: .email)
                .submitLabel(.next)
                .onSubmit { focused = .password }
                .accessibilityIdentifier("finalSurgeEmail")
            SecureField(Copy.FinalSurge.password, text: $password)
                .textContentType(.password)
                .focused($focused, equals: .password)
                .submitLabel(.go)
                .onSubmit { if canConnect { connect() } }
                .accessibilityIdentifier("finalSurgePassword")
            if let error {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("finalSurgeError")
            }
            Button(action: connect) {
                HStack {
                    Text(model.busy ? Copy.FinalSurge.connecting : Copy.FinalSurge.connect)
                    if model.busy { Spacer(); ProgressView() }
                }
            }
            .disabled(!canConnect)
            .accessibilityIdentifier("finalSurgeConnect")
            Button(Copy.FinalSurge.forgot) { webPage = WebPage(url: Self.resetURL) }
                .font(.footnote)
        } footer: {
            Text(Copy.FinalSurge.loginFooter)
        }
    }

    private func connect() {
        error = nil
        focused = nil
        Task {
            if await model.connectFinalSurge(email: email.trimmingCharacters(in: .whitespaces), password: password) {
                password = ""
            }
        }
    }
}
