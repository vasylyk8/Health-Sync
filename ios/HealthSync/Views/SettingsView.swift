import SwiftUI
import UIKit

/// Settings from the ••• menu: "Help us build a better KROK", the three notification kinds and crash reports.
struct SettingsView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var showDetails = false

    var body: some View {
        NavigationStack {
            Form {
                if model.insightsOffered {
                    Section {
                        Toggle(Copy.Settings.insightsToggle, isOn: Binding(get: { model.insightsOn }, set: { on in Task { await model.setInsights(on: on) } }))
                            .accessibilityIdentifier("settingsInsights")
                        Button(Copy.Insights.whatsIncluded) { showDetails = true }
                    } header: {
                        Text(Copy.Settings.insightsHeader)
                    } footer: {
                        Text(Copy.Insights.body)
                    }
                }
                Section {
                    Toggle(Copy.Settings.sync, isOn: Binding(get: { model.notificationPrefs.sync }, set: { v in Task { await model.setNotificationPref(sync: v) } }))
                        .accessibilityIdentifier("settingsSync")
                    Toggle(Copy.Settings.workout, isOn: Binding(get: { model.notificationPrefs.workout }, set: { v in Task { await model.setNotificationPref(workout: v) } }))
                        .accessibilityIdentifier("settingsWorkout")
                    Toggle(Copy.Settings.news, isOn: Binding(get: { model.notificationPrefs.news }, set: { v in Task { await model.setNotificationPref(news: v) } }))
                        .accessibilityIdentifier("settingsNews")
                } header: {
                    Text(Copy.Settings.notificationsHeader)
                } footer: {
                    if model.notificationPrefs.asked && !model.notificationsAuthorized {
                        VStack(alignment: .leading, spacing: 4) {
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
                } header: {
                    Text(Copy.Settings.crashHeader)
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
