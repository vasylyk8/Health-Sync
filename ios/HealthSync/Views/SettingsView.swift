import SwiftUI
import UIKit

/// Settings from the ••• menu: "Help us build a better KROK" (once offered), notifications and crash reports.
struct SettingsView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var showDetails = false
    /// Standard iOS green: the app's own highlight is dark grey, which makes an "on" switch hard to tell from off.
    private static let switchOn = Color.green

    var body: some View {
        NavigationStack {
            Form {
                if model.insightsOffered {
                    Section {
                        Toggle(Copy.Settings.insightsToggle, isOn: Binding(get: { model.insightsOn }, set: { on in Task { await model.setInsights(on: on) } }))
                            .accessibilityIdentifier("settingsInsights")
                        .tint(Self.switchOn)
                        Button(Copy.Insights.whatsIncluded) { showDetails = true }
                    } footer: {
                        Text(Copy.Insights.body)
                    }
                }
                Section {
                    Toggle(Copy.Settings.notifications, isOn: Binding(get: { model.notificationsOn }, set: { on in Task { await model.setNotifications(on: on) } }))
                        .accessibilityIdentifier("settingsNotifications")
                        .tint(Self.switchOn)
                } footer: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(Copy.Settings.notificationsFooter)
                        if model.notificationPrefs.asked && !model.notificationsAuthorized {
                            Text(Copy.Settings.notificationsOff)
                            if let url = URL(string: UIApplication.openSettingsURLString) {
                                Link(Copy.Settings.openSettings, destination: url)
                            }
                        }
                    }
                }
                Section {
                    Toggle(Copy.Settings.crash, isOn: Binding(get: { model.crashReportsOn }, set: { model.setCrashReports(on: $0) }))
                        .accessibilityIdentifier("settingsCrash")
                        .tint(Self.switchOn)
                } footer: {
                    Text(Copy.Settings.crashFooter)
                }
            }
            .navigationTitle(Copy.Settings.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { Button(Copy.Settings.done) { dismiss() } }
            }
            .sheet(isPresented: $showDetails) { InsightsDetailsView() }
        }
        .task {
            model.reportScreen("settings")
            await model.refreshNotificationAuthorization()
        }
    }
}
