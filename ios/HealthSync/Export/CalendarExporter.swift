import EventKit
import Foundation

/// Abstraction over iOS EventKit so Calendar export is unit-testable without real Calendar access.
protocol CalendarWriting: Sendable {
    func requestWriteOnlyAccess() async throws -> Bool
    func saveEvent(title: String, start: Date, end: Date, notes: String) throws
}

enum CalendarExportResult: Equatable, Sendable {
    case saved
    case permissionDenied
    case noDefaultCalendar
}

enum CalendarExportError: LocalizedError, Equatable {
    case noDefaultCalendar

    var errorDescription: String? {
        switch self {
        case .noDefaultCalendar:
            return "No default calendar is available on this iPhone."
        }
    }
}

/// Real iOS 17+ write-only Calendar writer. Uses `requestWriteOnlyAccessToEvents()` so KROK never reads existing events.
final class EventKitCalendarWriter: CalendarWriting, @unchecked Sendable {
    private let store = EKEventStore()

    func requestWriteOnlyAccess() async throws -> Bool {
        try await store.requestWriteOnlyAccessToEvents()
    }

    func saveEvent(title: String, start: Date, end: Date, notes: String) throws {
        guard let calendar = store.defaultCalendarForNewEvents else {
            throw CalendarExportError.noDefaultCalendar
        }
        let event = EKEvent(eventStore: store)
        event.calendar = calendar
        event.title = title
        event.startDate = start
        event.endDate = end
        event.notes = notes
        try store.save(event, span: .thisEvent, commit: true)
    }
}

/// Formats and saves a single workout summary to the user's iOS Calendar (write-only, no GPS coordinates).
enum CalendarExporter {
    static func eventTitle(for workout: StravaWorkout) -> String {
        if let dist = workout.distanceM, dist >= 100 {
            let km = dist / 1000.0
            return "\(workout.actName) — \(String(format: "%.1f km", locale: Locale(identifier: "en_US_POSIX"), km))"
        }
        return workout.actName
    }

    static func eventNotes(for workout: StravaWorkout) -> String {
        var parts: [String] = ["Exported from KROK"]
        if let dur = workout.durationS, dur > 0 {
            let mins = Int(round(dur / 60.0))
            parts.append("Duration: \(mins) min")
        }
        if let dist = workout.distanceM, dist >= 100 {
            let km = dist / 1000.0
            parts.append("Distance: \(String(format: "%.2f km", locale: Locale(identifier: "en_US_POSIX"), km))")
        }
        return parts.joined(separator: "\n")
    }

    static func export(workout: StravaWorkout, writer: CalendarWriting = EventKitCalendarWriter()) async throws -> CalendarExportResult {
        let granted = try await writer.requestWriteOnlyAccess()
        guard granted else { return .permissionDenied }
        let start = Date(timeIntervalSince1970: Double(workout.startMs) / 1000.0)
        let end = Date(timeIntervalSince1970: Double(max(workout.endMs, workout.startMs + 60_000)) / 1000.0)
        do {
            try writer.saveEvent(title: eventTitle(for: workout), start: start, end: end, notes: eventNotes(for: workout))
            return .saved
        } catch CalendarExportError.noDefaultCalendar {
            return .noDefaultCalendar
        }
    }
}
