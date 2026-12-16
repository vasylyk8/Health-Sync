import Foundation

/// Encodes a workout (`FITInput`) into a standards-compliant GPX 1.1 XML file with Garmin TrackPointExtension
/// for heart rate and cadence. All numbers are formatted with POSIX locale so decimals always use `.`.
enum GPXEncoder {
    private static let posix = Locale(identifier: "en_US_POSIX")
    private static let holdHrMs: Int64 = 30_000
    private static let holdCadenceMs: Int64 = 10_000

    static func encode(_ input: FITInput, name: String) -> Data {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        formatter.timeZone = TimeZone(secondsFromGMT: 0)

        let iso: (Int64) -> String = { ms in
            formatter.string(from: Date(timeIntervalSince1970: Double(ms) / 1000.0))
        }

        let sortedRoute = input.route
            .filter { $0.lat.isFinite && $0.lon.isFinite && abs($0.lat) <= 90 && abs($0.lon) <= 180 }
            .sorted { $0.t < $1.t }
        let sortedHr = input.hr.filter { $0.v.isFinite && $0.v >= 0 && $0.v <= 10_000 }.sorted { $0.t < $1.t }
        let sortedCad = input.cadence.filter { $0.v.isFinite && $0.v >= 0 && $0.v <= 10_000 }.sorted { $0.t < $1.t }
        var hrIdx = 0
        var cadIdx = 0

        var xml = """
        <?xml version="1.0" encoding="UTF-8"?>
        <gpx version="1.1" creator="KROK" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
          <metadata>
            <name>\(escapeXML(name))</name>
            <time>\(iso(input.startMs))</time>
          </metadata>
          <trk>
            <name>\(escapeXML(name))</name>
            <trkseg>

        """

        for pt in sortedRoute {
            while hrIdx + 1 < sortedHr.count && sortedHr[hrIdx + 1].t <= pt.t { hrIdx += 1 }
            while cadIdx + 1 < sortedCad.count && sortedCad[cadIdx + 1].t <= pt.t { cadIdx += 1 }

            let hr: Int? = (hrIdx < sortedHr.count && sortedHr[hrIdx].t <= pt.t && pt.t - sortedHr[hrIdx].t <= holdHrMs)
                ? Int(floor(sortedHr[hrIdx].v + 0.5)) : nil
            let cad: Int? = (cadIdx < sortedCad.count && sortedCad[cadIdx].t <= pt.t && pt.t - sortedCad[cadIdx].t <= holdCadenceMs)
                ? Int(floor(sortedCad[cadIdx].v + 0.5)) : nil

            let latStr = String(format: "%.6f", locale: posix, pt.lat)
            let lonStr = String(format: "%.6f", locale: posix, pt.lon)
            xml += "      <trkpt lat=\"\(latStr)\" lon=\"\(lonStr)\">"
            if let alt = pt.alt, alt.isFinite {
                xml += "<ele>\(String(format: "%.1f", locale: posix, alt))</ele>"
            }
            xml += "<time>\(iso(pt.t))</time>"
            if hr != nil || cad != nil {
                xml += "<extensions><gpxtpx:TrackPointExtension>"
                if let hr { xml += "<gpxtpx:hr>\(hr)</gpxtpx:hr>" }
                if let cad { xml += "<gpxtpx:cad>\(cad)</gpxtpx:cad>" }
                xml += "</gpxtpx:TrackPointExtension></extensions>"
            }
            xml += "</trkpt>\n"
        }

        xml += """
            </trkseg>
          </trk>
        </gpx>
        """
        return Data(xml.utf8)
    }

    static func escapeXML(_ value: String) -> String {
        value
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "'", with: "&apos;")
    }
}
