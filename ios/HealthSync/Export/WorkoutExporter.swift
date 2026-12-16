import Foundation

enum ExportFormat: String, CaseIterable, Identifiable, Sendable {
    case fit
    case gpx
    case csv

    var id: String { rawValue }

    var label: String {
        switch self {
        case .fit: return "FIT"
        case .gpx: return "GPX"
        case .csv: return "CSV"
        }
    }

    var fileExtension: String { rawValue }

    var analyticsAction: String {
        switch self {
        case .fit: return "export_fit"
        case .gpx: return "export_gpx"
        case .csv: return "export_csv"
        }
    }
}

struct ExportedFile: Equatable, Sendable {
    let url: URL
    let filename: String
    let format: ExportFormat
    let byteCount: Int
}

enum WorkoutExportError: LocalizedError, Equatable {
    case workoutNotFound

    var errorDescription: String? {
        switch self {
        case .workoutNotFound:
            return "This workout is no longer in Apple Health."
        }
    }
}

/// Builds a temporary FIT, GPX, or CSV file on-device for the iOS share sheet.
/// Files are written only to the app's temporary directory — never to iCloud Drive (App Review 5.1.3).
enum WorkoutExporter {
    static func filename(for workout: StravaWorkout, format: ExportFormat) -> String {
        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US_POSIX")
        df.timeZone = TimeZone(secondsFromGMT: 0)
        df.dateFormat = "yyyy-MM-dd"
        let day = df.string(from: Date(timeIntervalSince1970: Double(workout.startMs) / 1000.0))
        let slug = workout.actName
            .lowercased()
            .replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        let base = slug.isEmpty ? "workout" : slug
        return "\(day)-\(base).\(format.fileExtension)"
    }

    static func encode(_ input: FITInput, workoutName: String, format: ExportFormat, trimRadius: RouteTrimRadius) -> Data {
        let trimmed = RouteTrimmer.trim(input, radius: trimRadius)
        switch format {
        case .fit: return FITEncoder.encode(trimmed)
        case .gpx: return GPXEncoder.encode(trimmed, name: workoutName)
        case .csv: return CSVEncoder.encode(trimmed)
        }
    }

    static func export(
        workout: StravaWorkout,
        format: ExportFormat,
        trimRadius: RouteTrimRadius,
        health: StravaHealth,
        rules: StravaRules = .bundled,
        directory: URL = FileManager.default.temporaryDirectory.appendingPathComponent("krok-export", isDirectory: true)
    ) async throws -> ExportedFile {
        let sport = rules.fitSport(actName: workout.actName, indoor: workout.indoor) ?? (0, 0)
        guard let input = try await health.fitInput(workout, sport: sport) else {
            throw WorkoutExportError.workoutNotFound
        }
        let data = encode(input, workoutName: workout.actName, format: format, trimRadius: trimRadius)
        let fm = FileManager.default
        if fm.fileExists(atPath: directory.path) {
            try? fm.removeItem(at: directory)
        }
        try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        let name = filename(for: workout, format: format)
        let url = directory.appendingPathComponent(name)
        try data.write(to: url, options: .atomic)
        return ExportedFile(url: url, filename: name, format: format, byteCount: data.count)
    }
}
