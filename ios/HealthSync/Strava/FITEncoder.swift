import Foundation

/// What a FIT activity file is built from: one workout as Apple Health recorded it. Field names match the server's
/// reference encoder (firebase/functions/src/strava/fit.ts) and the shared test cases (shared/strava-fit-fixtures.json).
struct FITInput: Codable, Equatable, Sendable {
    struct Pause: Codable, Equatable, Sendable { var startMs: Int64; var endMs: Int64 }
    struct Point: Codable, Equatable, Sendable { var t: Int64; var lat: Double; var lon: Double; var alt: Double? }
    struct Reading: Codable, Equatable, Sendable { var t: Int64; var v: Double }
    struct Distance: Codable, Equatable, Sendable { var s: Int64; var e: Int64; var m: Double }
    struct Totals: Codable, Equatable, Sendable {
        var distanceM: Double?
        var kcal: Double?
        var ascentM: Double?
        var avgHr: Double?
        var maxHr: Double?
    }

    var sport: Int
    var subSport: Int
    /// Unix milliseconds.
    var startMs: Int64
    var endMs: Int64
    /// Seconds east of UTC where the workout was recorded.
    var tzOffsetS: Int64
    var pauses: [Pause]
    var route: [Point]
    var hr: [Reading]
    var power: [Reading]
    /// Already in FIT units (rpm).
    var cadence: [Reading]
    var distance: [Distance]
    var totals: Totals
}

/// Builds FIT activity files for Strava. A port of the server's reference encoder (firebase/functions/src/strava/fit.ts):
/// the same steps, integer arithmetic and rounding (floor(x + 0.5)), so both produce identical bytes. The unit tests
/// compare this encoder with the reference's bytes for every case in shared/strava-fit-fixtures.json, and the server
/// reads each file with Garmin's official decoder before anything goes to Strava. Change both encoders together.
///
/// KROK's own implementation of the FIT protocol (no Garmin code is shipped in the app).
enum FITEncoder {
    static let fitEpochS: Int64 = 631_065_600
    private static let semicircles = 2_147_483_648.0 / 180.0
    private static let holdHr: Int64 = 30, holdPower: Int64 = 10, holdCadence: Int64 = 10
    private static let manufacturerDevelopment: Int64 = 255
    private static let productName = "KROK"
    private static let productNameSize = 16

    private enum Base: UInt8 {
        case enumeration = 0x00, uint8 = 0x02, uint16 = 0x84, uint32 = 0x86, sint32 = 0x85, string = 0x07
        var size: Int {
            switch self {
            case .enumeration, .uint8: return 1
            case .uint16: return 2
            case .uint32, .sint32: return 4
            case .string: return FITEncoder.productNameSize
            }
        }
        var invalid: Int64 {
            switch self {
            case .enumeration, .uint8: return 0xFF
            case .uint16: return 0xFFFF
            case .uint32: return 0xFFFF_FFFF
            case .sint32: return 0x7FFF_FFFF
            case .string: return 0
            }
        }
    }

    private typealias Field = (num: UInt8, base: Base)

    /// A field value: a number, text, or empty (written as the field's invalid value).
    private enum Value { case n(Int64), s(String), empty }

    private struct Writer {
        var bytes: [UInt8] = []
        private var defined: [UInt8: [Field]] = [:]

        mutating func u8(_ v: Int64) { bytes.append(UInt8(truncatingIfNeeded: v)) }
        mutating func u16(_ v: Int64) { u8(v); u8(v >> 8) }
        mutating func u32(_ v: Int64) {
            let u = UInt32(truncatingIfNeeded: v)
            bytes.append(UInt8(truncatingIfNeeded: u)); bytes.append(UInt8(truncatingIfNeeded: u >> 8))
            bytes.append(UInt8(truncatingIfNeeded: u >> 16)); bytes.append(UInt8(truncatingIfNeeded: u >> 24))
        }

        mutating func define(_ local: UInt8, _ global: Int64, _ fields: [Field]) {
            defined[local] = fields
            u8(Int64(0x40 | local)); u8(0); u8(0); u16(global); u8(Int64(fields.count))
            for f in fields { u8(Int64(f.num)); u8(Int64(f.base.size)); u8(Int64(f.base.rawValue)) }
        }

        mutating func data(_ local: UInt8, _ values: [Value]) {
            guard let fields = defined[local] else { preconditionFailure("FIT message \(local) used before its definition") }
            u8(Int64(local))
            for (i, f) in fields.enumerated() {
                let v = i < values.count ? values[i] : Value.empty
                if f.base == .string {
                    let chars: [UInt8]
                    if case .s(let text) = v { chars = Array(text.utf8) } else { chars = [] }
                    for k in 0..<FITEncoder.productNameSize { u8(k < chars.count && k < FITEncoder.productNameSize - 1 ? Int64(chars[k]) : 0) }
                    continue
                }
                let n: Int64
                if case .n(let x) = v { n = x } else { n = f.base.invalid }
                switch f.base.size {
                case 1: u8(n)
                case 2: u16(n)
                default: u32(n)
                }
            }
        }
    }

    private static let crcTable: [UInt16] = [0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401,
                                              0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400]

    /// Garmin's FIT checksum.
    static func crc<S: Sequence>(_ bytes: S) -> UInt16 where S.Element == UInt8 {
        var crc: UInt16 = 0
        for b in bytes {
            var tmp = crcTable[Int(crc & 0xF)]
            crc = (crc >> 4) & 0x0FFF
            crc = crc ^ tmp ^ crcTable[Int(b & 0xF)]
            tmp = crcTable[Int(crc & 0xF)]
            crc = (crc >> 4) & 0x0FFF
            crc = crc ^ tmp ^ crcTable[Int((b >> 4) & 0xF)]
        }
        return crc
    }

    /// floor(a / b) for whole numbers (also below zero, like JavaScript's Math.floor).
    private static func floorDiv(_ a: Int64, _ b: Int64) -> Int64 {
        let q = a / b
        return (a % b != 0 && (a < 0) != (b < 0)) ? q - 1 : q
    }

    /// floor(x + 0.5) as a whole number; nil when x is not a finite number or far outside any field.
    private static func round(_ x: Double) -> Int64? {
        guard x.isFinite else { return nil }
        let r = (x + 0.5).rounded(.down)
        guard abs(r) < 9.0e15 else { return nil }
        return Int64(r)
    }

    /// A rounded value that fits the field, else nil (the field is left empty, never clamped).
    private static func fit(_ x: Double?, _ lo: Int64, _ hi: Int64) -> Value {
        guard let x, let r = round(x), r >= lo, r <= hi else { return .empty }
        return .n(r)
    }

    private struct Sec { var sec: Int64; var v: Double }

    /// The latest reading at or before second `t`, if not older than `hold` seconds.
    private static func holdValue(_ samples: [Sec], _ t: Int64, _ hold: Int64, _ cursor: inout Int) -> Double? {
        while cursor + 1 < samples.count && samples[cursor + 1].sec <= t { cursor += 1 }
        guard cursor >= 0, cursor < samples.count else { return nil }
        let s = samples[cursor]
        guard s.sec <= t, t - s.sec <= hold else { return nil }
        return s.v
    }

    /// Cumulative distance in metres at Unix ms `T` (samples sorted by start).
    private static func distanceAt(_ samples: [FITInput.Distance], _ T: Int64) -> Double {
        var sum = 0.0
        for d in samples {
            if d.e <= T { sum += d.m }
            else if d.s < T { sum += (d.m * Double(T - d.s)) / Double(d.e - d.s) }
        }
        return sum
    }

    private static func fitTime(_ unixS: Int64) -> Int64 { unixS - fitEpochS }

    static func encode(_ input: FITInput) -> Data {
        let S = floorDiv(input.startMs, 1000), E = floorDiv(input.endMs, 1000)
        // Every sort breaks ties on all fields, exactly like the reference.
        let route = input.route
            .filter { $0.lat.isFinite && $0.lon.isFinite && abs($0.lat) <= 90 && abs($0.lon) <= 180 }
            .map { FITInput.Point(t: $0.t, lat: $0.lat, lon: $0.lon, alt: ($0.alt?.isFinite ?? false) ? $0.alt : nil) }
            .sorted { a, b in
                if a.t != b.t { return a.t < b.t }
                if a.lat != b.lat { return a.lat < b.lat }
                if a.lon != b.lon { return a.lon < b.lon }
                return (a.alt ?? -1e9) < (b.alt ?? -1e9)
            }
        func bySec(_ xs: [FITInput.Reading]) -> [Sec] {
            xs.filter { $0.v.isFinite }
                .sorted { a, b in a.t != b.t ? a.t < b.t : a.v < b.v }
                .map { Sec(sec: floorDiv($0.t, 1000), v: $0.v) }
        }
        let hr = bySec(input.hr), power = bySec(input.power), cadence = bySec(input.cadence)
        let distance = input.distance
            .filter { $0.e > $0.s && $0.m.isFinite && $0.m >= 0 }
            .sorted { a, b in
                if a.s != b.s { return a.s < b.s }
                if a.e != b.e { return a.e < b.e }
                return a.m < b.m
            }

        // The record timeline: one per second of the route, else one per second with a reading, else start and end.
        var points: [Int64: FITInput.Point] = [:]
        for p in route {
            let sec = floorDiv(p.t, 1000)
            if sec < S || sec > E || points[sec] != nil { continue }
            points[sec] = p
        }
        var secs = Array(points.keys)
        if secs.isEmpty { secs = Array(Set((hr + power + cadence).map(\.sec).filter { $0 >= S && $0 <= E })) }
        secs.sort()
        if secs.isEmpty { secs = S == E ? [S] : [S, E] }

        let hasRoute = !points.isEmpty
        let hasAlt = points.values.contains { $0.alt != nil }
        var fields: [Field] = [(253, .uint32)]
        if hasRoute { fields.append((0, .sint32)); fields.append((1, .sint32)) }
        if hasAlt { fields.append((78, .uint32)) }
        if !hr.isEmpty { fields.append((3, .uint8)) }
        if !cadence.isEmpty { fields.append((4, .uint8)) }
        if !distance.isEmpty { fields.append((5, .uint32)) }
        if !power.isEmpty { fields.append((7, .uint16)) }

        // Timer events: start, stop_all/start around each pause, stop_all at the end.
        var pauses: [(s: Int64, e: Int64)] = []
        for p in input.pauses {
            let ps: Int64 = max(p.startMs, input.startMs)
            let pe: Int64 = min(p.endMs, input.endMs)
            if pe > ps { pauses.append((s: ps, e: pe)) }
        }
        pauses.sort { (a: (s: Int64, e: Int64), b: (s: Int64, e: Int64)) -> Bool in
            if a.s != b.s { return a.s < b.s }
            return a.e < b.e
        }
        var events: [(sec: Int64, type: Int64)] = [(S, 0)]
        for p in pauses { events.append((floorDiv(p.s, 1000), 4)); events.append((floorDiv(p.e, 1000), 0)) }
        events.append((E, 4))
        var pausedMs: Int64 = 0
        for p in pauses { pausedMs += p.e - p.s }
        let elapsedMs = input.endMs - input.startMs
        let timerMs = max(0, elapsedMs - pausedMs)

        var w = Writer()
        for _ in 0..<14 { w.u8(0) }
        w.define(0, 0, [(0, .enumeration), (1, .uint16), (2, .uint16), (4, .uint32)])
        w.data(0, [.n(4), .n(manufacturerDevelopment), .n(0), .n(fitTime(S))])
        w.define(1, 23, [(253, .uint32), (0, .uint8), (2, .uint16), (27, .string)])
        w.data(1, [.n(fitTime(S)), .n(0), .n(manufacturerDevelopment), .s(productName)])
        w.define(2, 21, [(253, .uint32), (0, .enumeration), (1, .enumeration)])
        w.define(3, 20, fields)

        var cHr = -1, cPower = -1, cCadence = -1
        var ev = 0
        var lastDist = 0.0
        for t in secs {
            while ev < events.count && events[ev].sec <= t { w.data(2, [.n(fitTime(events[ev].sec)), .n(0), .n(events[ev].type)]); ev += 1 }
            var values: [Value] = [.n(fitTime(t))]
            let p = points[t]
            if hasRoute {
                values.append(p.flatMap { round($0.lat * semicircles) }.map { Value.n($0) } ?? Value.empty)
                values.append(p.flatMap { round($0.lon * semicircles) }.map { Value.n($0) } ?? Value.empty)
            }
            if hasAlt { values.append(fit(p?.alt.map { ($0 + 500) * 5 }, 0, 0xFFFF_FFFE)) }
            if !hr.isEmpty { values.append(fit(holdValue(hr, t, holdHr, &cHr), 0, 254)) }
            if !cadence.isEmpty { values.append(fit(holdValue(cadence, t, holdCadence, &cCadence), 0, 254)) }
            if !distance.isEmpty {
                lastDist = max(lastDist, distanceAt(distance, t * 1000))
                values.append(.n(min(0xFFFF_FFFE, max(0, round(lastDist * 100) ?? 0))))
            }
            if !power.isEmpty { values.append(fit(holdValue(power, t, holdPower, &cPower), 0, 65534)) }
            w.data(3, values)
        }
        while ev < events.count { w.data(2, [.n(fitTime(events[ev].sec)), .n(0), .n(events[ev].type)]); ev += 1 }

        let tot = input.totals
        let dist = fit(tot.distanceM.map { $0 * 100 }, 0, 0xFFFF_FFFE)
        let kcal = fit(tot.kcal, 0, 65534)
        let ascent = fit(tot.ascentM, 0, 65534)
        let avgHr = fit(tot.avgHr, 0, 254)
        let maxHr = fit(tot.maxHr, 0, 254)
        let end = fitTime(E)
        let sport = Int64(input.sport), subSport = Int64(input.subSport)
        w.define(4, 19, [(253, .uint32), (254, .uint16), (0, .enumeration), (1, .enumeration), (2, .uint32), (7, .uint32), (8, .uint32), (9, .uint32),
                         (11, .uint16), (15, .uint8), (16, .uint8), (21, .uint16), (25, .enumeration), (39, .enumeration)])
        w.data(4, [.n(end), .n(0), .n(9), .n(1), .n(fitTime(S)), .n(elapsedMs), .n(timerMs), dist, kcal, avgHr, maxHr, ascent, .n(sport), .n(subSport)])
        w.define(5, 18, [(253, .uint32), (254, .uint16), (0, .enumeration), (1, .enumeration), (2, .uint32), (5, .enumeration), (6, .enumeration), (7, .uint32),
                         (8, .uint32), (9, .uint32), (11, .uint16), (16, .uint8), (17, .uint8), (22, .uint16), (25, .uint16), (26, .uint16)])
        w.data(5, [.n(end), .n(0), .n(8), .n(1), .n(fitTime(S)), .n(sport), .n(subSport), .n(elapsedMs), .n(timerMs), dist, kcal, avgHr, maxHr, ascent, .n(0), .n(1)])
        w.define(6, 34, [(253, .uint32), (0, .uint32), (1, .uint16), (2, .enumeration), (3, .enumeration), (4, .enumeration), (5, .uint32)])
        w.data(6, [.n(end), .n(timerMs), .n(1), .n(0), .n(26), .n(1), .n(end + input.tzOffsetS)])

        var bytes = w.bytes
        let dataSize = Int64(bytes.count - 14)
        var header: [UInt8] = [14, 0x20, UInt8(21223 & 0xFF), UInt8(21223 >> 8),
                               UInt8(truncatingIfNeeded: dataSize), UInt8(truncatingIfNeeded: dataSize >> 8),
                               UInt8(truncatingIfNeeded: dataSize >> 16), UInt8(truncatingIfNeeded: dataSize >> 24),
                               0x2E, 0x46, 0x49, 0x54]
        let headerCrc = crc(header)
        header.append(UInt8(truncatingIfNeeded: headerCrc)); header.append(UInt8(truncatingIfNeeded: headerCrc >> 8))
        bytes.replaceSubrange(0..<14, with: header)
        let fileCrc = crc(bytes)
        bytes.append(UInt8(truncatingIfNeeded: fileCrc)); bytes.append(UInt8(truncatingIfNeeded: fileCrc >> 8))
        return Data(bytes)
    }
}
