import Foundation

/// Minimal pure-Swift binary FIT decoder extracting only `file_id`, `session`, and `lap` summary fields
/// from Garmin FIT Activity files (`file_id.type == 4`). GPS coordinates (`record`, `start_position_*`,
/// `end_position_*`, `nec_*`, `swc_*`) and Connect IQ developer fields are never extracted or stored.
struct FITDecodedLap: Equatable, Sendable {
    var startTimeMs: Double?
    var durationSec: Double?
    var elapsedSec: Double?
    var distanceM: Double?
    var caloriesKcal: Double?
    var avgHrBpm: Double?
    var maxHrBpm: Double?
    var avgSpeedMps: Double?
    var avgPowerW: Double?
    var totalAscentM: Double?
}

struct FITDecodedSession: Equatable, Sendable {
    var startTimeMs: Double?
    var durationSec: Double?
    var elapsedSec: Double?
    var distanceM: Double?
    var totalCaloriesKcal: Double?
    var avgHrBpm: Double?
    var maxHrBpm: Double?
    var avgCadence: Double?
    var avgPowerW: Double?
    var normalizedPowerW: Double?
    var totalAscentM: Double?
    var totalDescentM: Double?
    var avgSpeedMps: Double?
    var trainingStressScore: Double?
    var intensityFactor: Double?
    var sport: UInt8?
    var subSport: UInt8?
}

struct FITDecodedActivity: Equatable, Sendable {
    var fileType: UInt8
    var sessions: [FITDecodedSession]
    var laps: [FITDecodedLap]
}

enum FITSessionDecoder {
    /// FIT epoch 1989-12-31T00:00:00Z in Unix seconds.
    static let fitEpochOffsetSec: Double = 631_065_600

    private struct FieldDef {
        let num: UInt8
        let size: Int
        let baseType: UInt8
    }

    private struct MesgDef {
        let bigEndian: Bool
        let globalMesg: UInt16
        let fields: [FieldDef]
        let devBytes: Int
    }

    /// Returns nil when not a valid FIT file or when `file_id.type` is present and not `4` (activity).
    static func decodeActivity(_ data: Data) -> FITDecodedActivity? {
        guard data.count >= 14 else { return nil }
        let headerSize = Int(data[data.startIndex])
        guard headerSize == 12 || headerSize == 14, headerSize < data.count else { return nil }
        // Check ".FIT" magic at offset 8..11
        guard data[data.startIndex + 8] == 0x2E,
              data[data.startIndex + 9] == 0x46,
              data[data.startIndex + 10] == 0x49,
              data[data.startIndex + 11] == 0x54 else { return nil }

        let dataSize = Int(readUInt32(data, offset: 4, bigEndian: false))
        let limit = min(data.count, headerSize + dataSize)
        guard limit > headerSize else { return nil }

        var defs: [UInt8: MesgDef] = [:]
        var cursor = headerSize
        var fileType: UInt8?
        var lastTimestamp: UInt32 = 0
        var sessions: [FITDecodedSession] = []
        var laps: [FITDecodedLap] = []

        while cursor < limit {
            let hdr = data[data.startIndex + cursor]
            cursor += 1

            if (hdr & 0x80) == 0 && (hdr & 0x40) != 0 {
                // Definition message
                let localMesg = hdr & 0x0F
                let hasDev = (hdr & 0x20) != 0
                guard cursor + 5 <= limit else { break }
                let bigEndian = data[data.startIndex + cursor + 1] != 0
                let globalMesg = readUInt16(data, offset: cursor + 2, bigEndian: bigEndian)
                let fieldCount = Int(data[data.startIndex + cursor + 4])
                cursor += 5
                guard cursor + fieldCount * 3 <= limit else { break }

                var fields: [FieldDef] = []
                fields.reserveCapacity(fieldCount)
                for i in 0..<fieldCount {
                    let fOff = cursor + i * 3
                    fields.append(FieldDef(
                        num: data[data.startIndex + fOff],
                        size: Int(data[data.startIndex + fOff + 1]),
                        baseType: data[data.startIndex + fOff + 2]
                    ))
                }
                cursor += fieldCount * 3

                var devBytes = 0
                if hasDev {
                    guard cursor < limit else { break }
                    let devCount = Int(data[data.startIndex + cursor])
                    cursor += 1
                    guard cursor + devCount * 3 <= limit else { break }
                    for i in 0..<devCount {
                        devBytes += Int(data[data.startIndex + cursor + i * 3 + 1])
                    }
                    cursor += devCount * 3
                }
                defs[localMesg] = MesgDef(bigEndian: bigEndian, globalMesg: globalMesg, fields: fields, devBytes: devBytes)
                continue
            }

            // Data message (normal or compressed timestamp)
            let isCompressed = (hdr & 0x80) != 0
            let localMesg: UInt8 = isCompressed ? ((hdr >> 5) & 0x03) : (hdr & 0x0F)
            if isCompressed {
                let offset5 = UInt32(hdr & 0x1F)
                var ts = (lastTimestamp & ~0x1F) | offset5
                if offset5 < (lastTimestamp & 0x1F) { ts &+= 0x20 }
                lastTimestamp = ts
            }

            guard let def = defs[localMesg] else { break }
            let needed = def.fields.reduce(0) { $0 + $1.size } + def.devBytes
            guard cursor + needed <= limit else { break }

            if def.globalMesg == 0 {
                // file_id
                var fCursor = cursor
                for f in def.fields {
                    if f.num == 0, let raw = readValidUInt(data, offset: fCursor, field: f, bigEndian: def.bigEndian) {
                        fileType = UInt8(truncatingIfNeeded: raw)
                    }
                    fCursor += f.size
                }
                if let ft = fileType, ft != 4 { return nil }
            } else if def.globalMesg == 18 {
                // session (ignore GPS positions start_position_lat/long, nec_*/swc_*)
                var s = FITDecodedSession()
                var msgTs: UInt32?
                var enhancedSpeed: Double?
                var fCursor = cursor
                for f in def.fields {
                    if let val = readValidUInt(data, offset: fCursor, field: f, bigEndian: def.bigEndian) {
                        switch f.num {
                        case 253:
                            let ts = UInt32(truncatingIfNeeded: val)
                            lastTimestamp = ts
                            msgTs = ts
                        case 2:
                            s.startTimeMs = (Double(val) + fitEpochOffsetSec) * 1000
                        case 5:
                            s.sport = UInt8(truncatingIfNeeded: val)
                        case 6:
                            s.subSport = UInt8(truncatingIfNeeded: val)
                        case 7:
                            s.elapsedSec = Double(val) / 1000.0
                        case 8:
                            s.durationSec = Double(val) / 1000.0
                        case 9:
                            s.distanceM = Double(val) / 100.0
                        case 11:
                            s.totalCaloriesKcal = Double(val)
                        case 14:
                            s.avgSpeedMps = Double(val) / 1000.0
                        case 16:
                            s.avgHrBpm = Double(val)
                        case 17:
                            s.maxHrBpm = Double(val)
                        case 18:
                            s.avgCadence = Double(val)
                        case 20:
                            s.avgPowerW = Double(val)
                        case 22:
                            s.totalAscentM = Double(val)
                        case 23:
                            s.totalDescentM = Double(val)
                        case 34:
                            s.normalizedPowerW = Double(val)
                        case 35:
                            s.trainingStressScore = Double(val) / 10.0
                        case 36:
                            s.intensityFactor = Double(val) / 1000.0
                        case 124:
                            enhancedSpeed = Double(val) / 1000.0
                        default:
                            break
                        }
                    }
                    fCursor += f.size
                }
                if s.avgSpeedMps == nil { s.avgSpeedMps = enhancedSpeed }
                if s.startTimeMs == nil, let msgTs { s.startTimeMs = (Double(msgTs) + fitEpochOffsetSec) * 1000 }
                sessions.append(s)
            } else if def.globalMesg == 19 {
                // lap
                var lap = FITDecodedLap()
                var msgTs: UInt32?
                var enhancedSpeed: Double?
                var fCursor = cursor
                for f in def.fields {
                    if let val = readValidUInt(data, offset: fCursor, field: f, bigEndian: def.bigEndian) {
                        switch f.num {
                        case 253:
                            let ts = UInt32(truncatingIfNeeded: val)
                            lastTimestamp = ts
                            msgTs = ts
                        case 2:
                            lap.startTimeMs = (Double(val) + fitEpochOffsetSec) * 1000
                        case 7:
                            lap.elapsedSec = Double(val) / 1000.0
                        case 8:
                            lap.durationSec = Double(val) / 1000.0
                        case 9:
                            lap.distanceM = Double(val) / 100.0
                        case 11:
                            lap.caloriesKcal = Double(val)
                        case 13:
                            lap.avgSpeedMps = Double(val) / 1000.0
                        case 15:
                            lap.avgHrBpm = Double(val)
                        case 16:
                            lap.maxHrBpm = Double(val)
                        case 19:
                            lap.avgPowerW = Double(val)
                        case 21:
                            lap.totalAscentM = Double(val)
                        case 110:
                            enhancedSpeed = Double(val) / 1000.0
                        default:
                            break
                        }
                    }
                    fCursor += f.size
                }
                if lap.avgSpeedMps == nil { lap.avgSpeedMps = enhancedSpeed }
                if lap.startTimeMs == nil, let msgTs { lap.startTimeMs = (Double(msgTs) + fitEpochOffsetSec) * 1000 }
                laps.append(lap)
            } else {
                // Update compressed timestamp tracker if field 253 appears in skipped records
                var fCursor = cursor
                for f in def.fields {
                    if f.num == 253, f.size == 4,
                       let tsVal = readValidUInt(data, offset: fCursor, field: f, bigEndian: def.bigEndian) {
                        lastTimestamp = UInt32(truncatingIfNeeded: tsVal)
                    }
                    fCursor += f.size
                }
            }

            // Byte-skip fixed fields + developer fields cleanly (never emit developer data).
            cursor += needed
        }

        guard fileType == 4 else { return nil }
        return FITDecodedActivity(fileType: 4, sessions: sessions, laps: laps)
    }

    private static func readValidUInt(_ d: Data, offset: Int, field: FieldDef, bigEndian: Bool) -> UInt64? {
        let baseKind = field.baseType & 0x1F
        switch field.size {
        case 1:
            let v = d[d.startIndex + offset]
            if baseKind == 10 { return v == 0 ? nil : UInt64(v) } // uint8z
            if baseKind == 1 { return v == 0x7F ? nil : UInt64(v) } // sint8
            return v == 0xFF ? nil : UInt64(v)
        case 2:
            let v = readUInt16(d, offset: offset, bigEndian: bigEndian)
            if baseKind == 11 { return v == 0 ? nil : UInt64(v) } // uint16z
            if baseKind == 3 { return v == 0x7FFF ? nil : UInt64(v) } // sint16
            return v == 0xFFFF ? nil : UInt64(v)
        case 4:
            let v = readUInt32(d, offset: offset, bigEndian: bigEndian)
            if baseKind == 12 { return v == 0 ? nil : UInt64(v) } // uint32z
            if baseKind == 5 { return v == 0x7FFF_FFFF ? nil : UInt64(v) } // sint32
            return v == 0xFFFF_FFFF ? nil : UInt64(v)
        default:
            return nil
        }
    }

    private static func readUInt16(_ d: Data, offset: Int, bigEndian: Bool) -> UInt16 {
        let b0 = UInt16(d[d.startIndex + offset])
        let b1 = UInt16(d[d.startIndex + offset + 1])
        return bigEndian ? ((b0 << 8) | b1) : (b0 | (b1 << 8))
    }

    private static func readUInt32(_ d: Data, offset: Int, bigEndian: Bool) -> UInt32 {
        let b0 = UInt32(d[d.startIndex + offset])
        let b1 = UInt32(d[d.startIndex + offset + 1])
        let b2 = UInt32(d[d.startIndex + offset + 2])
        let b3 = UInt32(d[d.startIndex + offset + 3])
        return bigEndian
            ? ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3)
            : (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24))
    }
}
