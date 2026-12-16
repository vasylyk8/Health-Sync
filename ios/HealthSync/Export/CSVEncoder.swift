import Foundation

/// Encodes a workout (`FITInput`) into a UTF-8 CSV file.
/// Outdoor workouts emit one row per GPS route point with aligned HR, power, and cadence.
/// Indoor workouts (no GPS route) emit one row per distinct sensor timestamp.
enum CSVEncoder {
    private static let posix = Locale(identifier: "en_US_POSIX")
    private static let holdHrMs: Int64 = 30_000
    private static let holdPowerMs: Int64 = 10_000
    private static let holdCadenceMs: Int64 = 10_000

    static func encode(_ input: FITInput) -> Data {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        formatter.timeZone = TimeZone(secondsFromGMT: 0)

        let sortedRoute = input.route
            .filter { $0.lat.isFinite && $0.lon.isFinite && abs($0.lat) <= 90 && abs($0.lon) <= 180 }
            .sorted { $0.t < $1.t }
        let sortedHr = input.hr.filter { $0.v.isFinite && $0.v >= 0 && $0.v <= 10_000 }.sorted { $0.t < $1.t }
        let sortedPower = input.power.filter { $0.v.isFinite && $0.v >= 0 && $0.v <= 10_000 }.sorted { $0.t < $1.t }
        let sortedCad = input.cadence.filter { $0.v.isFinite && $0.v >= 0 && $0.v <= 10_000 }.sorted { $0.t < $1.t }

        var lines: [String] = ["timestamp,elapsed_s,lat,lon,altitude_m,hr_bpm,power_w,cadence_rpm"]
        var hrIdx = 0, pwrIdx = 0, cadIdx = 0

        func held(_ readings: [FITInput.Reading], _ idx: inout Int, at t: Int64, holdMs: Int64) -> Double? {
            while idx + 1 < readings.count && readings[idx + 1].t <= t { idx += 1 }
            guard idx < readings.count else { return nil }
            let r = readings[idx]
            return (r.t <= t && t - r.t <= holdMs) ? r.v : nil
        }

        let fmt: (Double, String) -> String = { v, spec in String(format: spec, locale: posix, v) }

        if !sortedRoute.isEmpty {
            for pt in sortedRoute {
                let ts = formatter.string(from: Date(timeIntervalSince1970: Double(pt.t) / 1000.0))
                let elapsed = max(0.0, Double(pt.t - input.startMs) / 1000.0)
                let hr = held(sortedHr, &hrIdx, at: pt.t, holdMs: holdHrMs)
                let pwr = held(sortedPower, &pwrIdx, at: pt.t, holdMs: holdPowerMs)
                let cad = held(sortedCad, &cadIdx, at: pt.t, holdMs: holdCadenceMs)
                let altStr = pt.alt.flatMap { $0.isFinite ? fmt($0, "%.1f") : nil } ?? ""
                lines.append([
                    ts,
                    fmt(elapsed, "%.1f"),
                    fmt(pt.lat, "%.6f"),
                    fmt(pt.lon, "%.6f"),
                    altStr,
                    hr.map { fmt($0, "%.0f") } ?? "",
                    pwr.map { fmt($0, "%.0f") } ?? "",
                    cad.map { fmt($0, "%.0f") } ?? "",
                ].joined(separator: ","))
            }
        } else {
            let timestamps = Array(Set(sortedHr.map(\.t) + sortedPower.map(\.t) + sortedCad.map(\.t))).sorted()
            for t in timestamps {
                let ts = formatter.string(from: Date(timeIntervalSince1970: Double(t) / 1000.0))
                let elapsed = max(0.0, Double(t - input.startMs) / 1000.0)
                let hr = held(sortedHr, &hrIdx, at: t, holdMs: holdHrMs)
                let pwr = held(sortedPower, &pwrIdx, at: t, holdMs: holdPowerMs)
                let cad = held(sortedCad, &cadIdx, at: t, holdMs: holdCadenceMs)
                lines.append([
                    ts,
                    fmt(elapsed, "%.1f"),
                    "", "", "",
                    hr.map { fmt($0, "%.0f") } ?? "",
                    pwr.map { fmt($0, "%.0f") } ?? "",
                    cad.map { fmt($0, "%.0f") } ?? "",
                ].joined(separator: ","))
            }
        }

        return Data((lines.joined(separator: "\n") + "\n").utf8)
    }
}
