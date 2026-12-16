import SwiftUI
import UIKit

/// On-device workout file export (FIT / GPX / CSV with home-location trimming) and write-only iOS Calendar export.
/// Opened from Settings when `EXPORT_ENABLED` is on for this account.
struct ExportSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss

    @State private var workouts: [StravaWorkout] = []
    @State private var selectedId: String?
    @State private var loading = true
    @State private var busy = false
    @State private var format: ExportFormat = .fit
    @State private var trimRadius: RouteTrimRadius = .m500
    @State private var shareFile: SharePayload?
    @State private var feedback: String?
    @State private var errorMessage: String?

    private struct SharePayload: Identifiable {
        let id = UUID()
        let url: URL
    }

    private var selectedWorkout: StravaWorkout? {
        workouts.first { $0.id == selectedId }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section(Copy.Export.workoutSection) {
                    if loading {
                        ProgressView()
                    } else if workouts.isEmpty {
                        Text(Copy.Export.emptyWorkouts)
                            .foregroundStyle(Theme.muted)
                    } else {
                        ForEach(workouts.prefix(15), id: \.id) { workout in
                            Button {
                                selectedId = workout.id
                                feedback = nil
                                errorMessage = nil
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(workout.actName)
                                            .foregroundStyle(.primary)
                                        Text(summaryLine(workout))
                                            .font(.footnote)
                                            .foregroundStyle(Theme.muted)
                                    }
                                    Spacer()
                                    if selectedId == workout.id {
                                        Image(systemName: "checkmark")
                                            .foregroundStyle(.tint)
                                    }
                                }
                            }
                            .accessibilityIdentifier("export.workout.\(workout.id)")
                        }
                    }
                }

                Section {
                    Picker(Copy.Export.formatLabel, selection: $format) {
                        ForEach(ExportFormat.allCases) { f in
                            Text(f.label).tag(f)
                        }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("exportFormatPicker")

                    Picker(Copy.Export.trimLabel, selection: $trimRadius) {
                        ForEach(RouteTrimRadius.allCases) { r in
                            Text(r.label).tag(r)
                        }
                    }
                    .accessibilityIdentifier("exportTrimPicker")

                    Button {
                        Task { await shareSelected() }
                    } label: {
                        HStack {
                            Text(Copy.Export.shareButton)
                            Spacer()
                            if busy { ProgressView() }
                        }
                    }
                    .disabled(selectedWorkout == nil || busy)
                    .accessibilityIdentifier("exportShareButton")
                } header: {
                    Text(Copy.Export.optionsSection)
                } footer: {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(Copy.Export.trimFooter)
                        Text(Copy.Export.shareFooter)
                    }
                }

                Section {
                    Button {
                        Task { await addToCalendar() }
                    } label: {
                        Text(Copy.Export.calendarButton)
                    }
                    .disabled(selectedWorkout == nil || busy)
                    .accessibilityIdentifier("exportCalendarButton")
                } header: {
                    Text(Copy.Export.calendarSection)
                } footer: {
                    Text(Copy.Export.calendarFooter)
                }

                if let feedback {
                    Section {
                        Text(feedback)
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("exportFeedback")
                    }
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .foregroundStyle(.red)
                            .accessibilityIdentifier("exportError")
                    }
                }
            }
            .navigationTitle(Copy.Export.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(Copy.Export.done) { dismiss() }
                        .accessibilityIdentifier("exportDone")
                }
            }
            .sheet(item: $shareFile) { payload in
                ActivityShareSheet(items: [payload.url])
            }
        }
        .task {
            model.reportScreen("export")
            let loaded = await model.recentWorkoutsForExport()
            workouts = loaded
            selectedId = loaded.first?.id
            loading = false
        }
    }

    private func summaryLine(_ workout: StravaWorkout) -> String {
        let date = Date(timeIntervalSince1970: Double(workout.startMs) / 1000.0)
        var parts = [date.formatted(date: .abbreviated, time: .shortened)]
        if let dur = workout.durationS, dur > 0 {
            parts.append("\(Int(round(dur / 60.0))) min")
        }
        if let dist = workout.distanceM, dist >= 100 {
            parts.append(String(format: "%.1f km", dist / 1000.0))
        }
        return parts.joined(separator: " · ")
    }

    private func shareSelected() async {
        guard let workout = selectedWorkout else { return }
        busy = true
        feedback = nil
        errorMessage = nil
        defer { busy = false }
        model.reportAction(format.analyticsAction)
        do {
            let file = try await model.exportWorkoutFile(workout, format: format, trimRadius: trimRadius)
            shareFile = SharePayload(url: file.url)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func addToCalendar() async {
        guard let workout = selectedWorkout else { return }
        busy = true
        feedback = nil
        errorMessage = nil
        defer { busy = false }
        model.reportAction("export_calendar")
        do {
            switch try await model.exportWorkoutToCalendar(workout) {
            case .saved:
                feedback = Copy.Export.calendarSaved
            case .permissionDenied:
                errorMessage = Copy.Export.calendarDenied
            case .noDefaultCalendar:
                errorMessage = Copy.Export.calendarUnavailable
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct ActivityShareSheet: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}
