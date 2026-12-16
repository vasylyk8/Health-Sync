import CryptoKit
import Foundation

enum GarminExportError: Error, Equatable {
    case notAGarminExport
    case emptyImport
    case corruptArchive
}

enum GarminMetricValue: Encodable, Equatable, Sendable {
    case number(Double)
    case string(String)
    case bool(Bool)

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .number(let n): try c.encode(n)
        case .string(let s): try c.encode(s)
        case .bool(let b): try c.encode(b)
        }
    }
}

struct GarminParsedLap: Encodable, Equatable, Sendable {
    var lapIndex: Int
    var startTimeMs: Double?
    var durationSec: Double?
    var distanceM: Double?
    var caloriesKcal: Double?
    var avgHrBpm: Double?
    var maxHrBpm: Double?
    var avgPowerW: Double?
    var avgSpeedMps: Double?
    var totalAscentM: Double?
}

struct GarminParsedWorkout: Encodable, Equatable, Sendable {
    var providerId: String
    var s: Double
    var e: Double
    var actName: String
    var sport: String
    var dur: Double?
    var dist: Double?
    var en: Double?
    var hrAvg: Double?
    var hrMax: Double?
    var device: String?
    var laps: [GarminParsedLap]?
    var metrics: [String: GarminMetricValue]?
}

struct GarminParsedDay: Encodable, Equatable, Sendable {
    var day: String
    var m: [String: GarminMetricValue]
}

struct GarminParseResult: Equatable, Sendable {
    var workouts: [GarminParsedWorkout]
    var days: [GarminParsedDay]
    var skippedFiles: Int
    var matchedFiles: Int
    var unmatchedFits: Int
    var windowStart: Double?
    var windowEnd: Double?
}

private enum GarminFileKind {
    case uds
    case sleep
    case healthStatus
    case bioMetrics
    case maxMet
    case acuteLoad
    case summarizedActivities
    case uploadedFitZip
}

private struct DecodedFitEntry {
    let filenameId: String?
    let sha256Prefix: String
    let activity: FITDecodedActivity
}

private struct SleepCandidate {
    let stageSumSec: Double
    let deepMin: Double?
    let coreMin: Double?
    let remMin: Double?
    let awakeMin: Double?
    let asleepMin: Double?
    let respiration: Double?
    let spo2Avg: Double?
    let spo2Min: Double?
    let sleepScore: Double?
    let sleepStressAvg: Double?
}

private struct WeightCandidate {
    let rank: Int
    let timestampMs: Double
    let massKg: Double?
    let muscleKg: Double?
    let boneKg: Double?
    let bodyFatPct: Double?
    let bodyWaterPct: Double?
    let bmi: Double?
}

private struct DayBuilder {
    // Track UDS > Sleep > HealthStatus precedence deterministically
    var uds: [String: GarminMetricValue] = [:]
    var sleep: SleepCandidate?
    var healthStatus: [String: GarminMetricValue] = [:]
    var weight: WeightCandidate?
    var lthrBpm: Double?
    var metrics: [String: GarminMetricValue] = [:]

    func finalized(day: String) -> GarminParsedDay? {
        var out: [String: GarminMetricValue] = metrics

        // HealthStatus (lowest precedence for shared SpO2/Resp)
        for (k, v) in healthStatus { out[k] = v }

        // Sleep (takes precedence over HealthStatus for respiratoryRate and SpO2, keeps all sleep fields)
        if let s = sleep {
            if let v = s.deepMin { out["sleepDeepMin"] = .number(v) }
            if let v = s.coreMin { out["sleepCoreMin"] = .number(v) }
            if let v = s.remMin { out["sleepRemMin"] = .number(v) }
            if let v = s.awakeMin { out["sleepAwakeMin"] = .number(v) }
            if let v = s.asleepMin { out["sleepAsleepMin"] = .number(v) }
            if let v = s.respiration { out["respiratoryRate"] = .number(v) }
            if let v = s.spo2Avg { out["spo2Avg"] = .number(v) }
            if let v = s.spo2Min { out["spo2Min"] = .number(v) }
            if let v = s.sleepScore { out["garmin_sleep_score"] = .number(v) }
            if let v = s.sleepStressAvg { out["garmin_sleep_stress_avg"] = .number(v) }
        }

        // UDS (highest precedence for SpO2; provides currentDayRestingHeartRate -> restingHr)
        for (k, v) in uds { out[k] = v }

        // BioMetrics (independent weight vs LTHR)
        if let w = weight {
            if let v = w.massKg { out["bodyMassKg"] = .number(v) }
            if let v = w.muscleKg { out["garmin_muscle_mass_kg"] = .number(v) }
            if let v = w.boneKg { out["garmin_bone_mass_kg"] = .number(v) }
            if let v = w.bodyFatPct { out["bodyFatPct"] = .number(v) }
            if let v = w.bodyWaterPct { out["garmin_body_water_pct"] = .number(v) }
            if let v = w.bmi { out["bmi"] = .number(v) }
        }
        if let lthr = lthrBpm { out["garmin_lthr_bpm"] = .number(lthr) }

        return out.isEmpty ? nil : GarminParsedDay(day: day, m: out)
    }
}

enum GarminExportParser {
    static func parse(zipURL: URL) throws -> GarminParseResult {
        let archive: ZipArchive
        do {
            archive = try ZipArchive(url: zipURL)
        } catch {
            throw GarminExportError.corruptArchive
        }
        return try parseArchive(archive)
    }

    static func parse(zipData: Data, limits: ZipLimits = .default) throws -> GarminParseResult {
        let archive: ZipArchive
        do {
            archive = try ZipArchive(data: zipData, limits: limits)
        } catch {
            throw GarminExportError.corruptArchive
        }
        return try parseArchive(archive)
    }

    private static func parseArchive(_ archive: ZipArchive) throws -> GarminParseResult {
        var skippedFiles = 0
        var matchedFiles = 0
        var dayBuilders: [String: DayBuilder] = [:]
        var rawActivities: [[String: Any]] = []
        var fitEntries: [DecodedFitEntry] = []

        for entry in archive.entries {
            if isProhibitedPath(entry.path) {
                skippedFiles += 1
                continue
            }
            guard let kind = classifyPath(entry.path) else {
                // Ignore unsupported export files without reading bytes into memory.
                if entry.path.lowercased().contains("di_connect") {
                    skippedFiles += 1
                }
                continue
            }

            matchedFiles += 1
            let entryData = try archive.readEntry(entry)

            switch kind {
            case .uds:
                for obj in jsonObjects(entryData) { parseUDS(obj, into: &dayBuilders) }
            case .sleep:
                for obj in jsonObjects(entryData) { parseSleep(obj, into: &dayBuilders) }
            case .healthStatus:
                for obj in jsonObjects(entryData) { parseHealthStatus(obj, into: &dayBuilders) }
            case .bioMetrics:
                for obj in jsonObjects(entryData) { parseBioMetrics(obj, into: &dayBuilders) }
            case .maxMet:
                for obj in jsonObjects(entryData) { parseMaxMet(obj, into: &dayBuilders) }
            case .acuteLoad:
                for obj in jsonObjects(entryData) { parseAcuteLoad(obj, into: &dayBuilders) }
            case .summarizedActivities:
                rawActivities.append(contentsOf: extractSummarizedActivities(entryData))
            case .uploadedFitZip:
                // Enforce single inner archive depth (.fit files inside nested .zip only) and shared 512 MiB budget.
                let inner = try ZipArchive(
                    data: entryData,
                    limits: ZipLimits(
                        maxEntries: 10_000,
                        maxEntryBytes: 32 * 1024 * 1024,
                        maxTotalBytes: archive.limits.maxTotalBytes
                    ),
                    budget: archive.budget
                )
                for fitEntry in inner.entries {
                    if isProhibitedPath(fitEntry.path) {
                        skippedFiles += 1
                        continue
                    }
                    guard fitEntry.path.lowercased().hasSuffix(".fit") else {
                        if fitEntry.path.lowercased().hasSuffix(".zip") { skippedFiles += 1 }
                        continue
                    }
                    let fitData = try inner.readEntry(fitEntry)
                    guard let decoded = FITSessionDecoder.decodeActivity(fitData) else {
                        skippedFiles += 1
                        continue
                    }
                    let digest = SHA256.hash(data: fitData)
                    let hexPrefix = digest.prefix(8).map { String(format: "%02x", $0) }.joined()
                    fitEntries.append(DecodedFitEntry(
                        filenameId: extractActivityIdFromFilename(fitEntry.path),
                        sha256Prefix: hexPrefix,
                        activity: decoded
                    ))
                }
            }
        }

        if matchedFiles == 0 {
            throw GarminExportError.notAGarminExport
        }

        let (workouts, unmatchedFits) = mergeWorkoutsAndFits(rawActivities: rawActivities, fitEntries: fitEntries)
        let days = dayBuilders.keys.sorted().compactMap { dayBuilders[$0]?.finalized(day: $0) }

        if workouts.isEmpty && days.isEmpty {
            throw GarminExportError.emptyImport
        }

        let workoutStarts = workouts.map(\.s)
        let workoutEnds = workouts.map(\.e)
        let dayTimes = days.compactMap { parseDateMs($0.day) }
        let allStarts = workoutStarts + dayTimes
        let allEnds = workoutEnds + dayTimes.map { $0 + 86_400_000 }

        return GarminParseResult(
            workouts: workouts,
            days: days,
            skippedFiles: skippedFiles,
            matchedFiles: matchedFiles,
            unmatchedFits: unmatchedFits,
            windowStart: allStarts.min(),
            windowEnd: allEnds.max()
        )
    }

    // MARK: - Path & field filtering (allowlist + denylist)

    static func isProhibitedPath(_ path: String) -> Bool {
        let lower = path.lowercased()
        let banned = [
            "ecg", "electrocardiogram", "bloodpressure", "blood_pressure", "blood-pressure",
            "menstrual", "pregnancy", "reproductive", "womens_health", "women_health",
            "glucose", "insulin", "diabetes", "medication",
            "global_profile", "user_profile", "personal_info", "account_details", "social",
        ]
        return banned.contains { lower.contains($0) }
    }

    static func isProhibitedText(_ value: String) -> Bool {
        let ciPattern = "ecg|electrocardiogram|blood.?pressure|systolic|diastolic|glucose|insulin|diabet|menstrua|pregnan|ovulat|fertile|reproduct|medicat|drug|email|phone|address|birth|first.?name|last.?name|full.?name|latitude|longitude|location.?name|nec_|swc_|start_position|end_position|gps|coords?|coordinates|(?:^|[._-])(lat|lon|lng)(?:$|[._-])"
        if value.range(of: ciPattern, options: [.regularExpression, .caseInsensitive]) != nil {
            return true
        }
        return value.range(of: "[a-z](?:Lat|Lon|Lng)(?:$|[A-Z0-9._-])", options: [.regularExpression]) != nil
    }

    private static func relativeUnderDIConnect(_ path: String) -> String? {
        let parts = path.split(separator: "/").map(String.init)
        for (idx, part) in parts.enumerated() where part.caseInsensitiveCompare("DI_CONNECT") == .orderedSame {
            // Only root DI_CONNECT/ or <exportId>/DI_CONNECT/
            if idx <= 1 {
                return parts.dropFirst(idx + 1).joined(separator: "/")
            }
        }
        return nil
    }

    private static func classifyPath(_ path: String) -> GarminFileKind? {
        guard let rel = relativeUnderDIConnect(path) else { return nil }
        let lower = rel.lowercased()
        let file = (lower.split(separator: "/").last).map(String.init) ?? ""

        if lower.hasPrefix("di-connect-aggregator/udsfile_") && file.hasSuffix(".json") {
            return .uds
        }
        if lower.hasPrefix("di-connect-wellness/") {
            if file.hasSuffix("_sleepdata.json") { return .sleep }
            if file.hasSuffix("_healthstatusdata.json") { return .healthStatus }
            if file.hasSuffix("_userbiometrics.json") { return .bioMetrics }
        }
        if lower.hasPrefix("di-connect-metrics/") {
            if file.contains("metricsmaxmetdata") && file.hasSuffix(".json") { return .maxMet }
            if file.contains("metricsacutetrainingload") && file.hasSuffix(".json") { return .acuteLoad }
        }
        if lower.hasPrefix("di-connect-fitness/") && file.contains("summarizedactivities") && file.hasSuffix(".json") {
            return .summarizedActivities
        }
        if (lower.hasPrefix("di-connect-uploaded-files/") || lower.hasPrefix("di-connect-fitness-uploaded-files/"))
            && file.hasSuffix(".zip") {
            return .uploadedFitZip
        }
        return nil
    }

    // MARK: - Daily parsers

    private static func parseUDS(_ o: [String: Any], into map: inout [String: DayBuilder]) {
        guard let day = validDate(o["calendarDate"] as? String) else { return }
        var b = map[day] ?? DayBuilder()

        if let steps = boundedNum(o["totalSteps"], min: 0, max: 250_000) { b.uds["steps"] = .number(steps.rounded()) }
        // CRITICAL: use currentDayRestingHeartRate for daily restingHr; restingHeartRate is Garmin's 7-day average.
        if let rhr = boundedNum(o["currentDayRestingHeartRate"], min: 20, max: 220) {
            b.uds["restingHr"] = .number(round2(rhr))
        }
        if let rhr7d = boundedNum(o["restingHeartRate"], min: 20, max: 220) {
            b.uds["garmin_rhr_7d_avg_bpm"] = .number(round2(rhr7d))
        }
        if let active = boundedNum(o["activeKilocalories"], min: 0, max: 25_000) { b.uds["activeKcal"] = .number(round2(active)) }
        if let bmr = boundedNum(o["bmrKilocalories"], min: 0, max: 15_000) { b.uds["basalKcal"] = .number(round2(bmr)) }
        if let totalKcal = boundedNum(o["totalKilocalories"], min: 0, max: 35_000) { b.uds["garmin_total_kcal"] = .number(round2(totalKcal)) }
        if let dist = boundedNum(o["totalDistanceMeters"], min: 0, max: 1_000_000) { b.uds["garmin_distance_m"] = .number(round2(dist)) }
        if let hrMin = boundedNum(o["minHeartRate"], min: 20, max: 260) { b.uds["hrMin"] = .number(round2(hrMin)) }
        if let hrMax = boundedNum(o["maxHeartRate"], min: 20, max: 260) { b.uds["hrMax"] = .number(round2(hrMax)) }
        if let spo2 = boundedNum(o["averageSpo2"], min: 50, max: 100) { b.uds["spo2Avg"] = .number(round2(spo2)) }
        if let spo2Min = boundedNum(o["lowestSpo2"], min: 50, max: 100) { b.uds["spo2Min"] = .number(round2(spo2Min)) }
        if let mod = boundedNum(o["moderateIntensityMinutes"], min: 0, max: 1440) { b.uds["garmin_moderate_min"] = .number(round2(mod)) }
        if let vig = boundedNum(o["vigorousIntensityMinutes"], min: 0, max: 1440) { b.uds["garmin_vigorous_min"] = .number(round2(vig)) }

        if let stressObj = o["allDayStress"] as? [String: Any],
           let list = stressObj["aggregatorList"] as? [[String: Any]] {
            for agg in list where (agg["type"] as? String)?.uppercased() == "TOTAL" {
                if let avg = finiteNum(agg["averageStressLevel"]), avg >= 0, avg <= 100 {
                    b.uds["garmin_stress_avg"] = .number(round2(avg))
                }
                if let max = finiteNum(agg["maxStressLevel"]), max >= 0, max <= 100 {
                    b.uds["garmin_stress_max"] = .number(round2(max))
                }
            }
        }

        if let bb = o["bodyBattery"] as? [String: Any] {
            if let stats = bb["bodyBatteryStatList"] as? [[String: Any]] {
                for st in stats {
                    let statType = (st["bodyBatteryStatType"] as? String)?.uppercased()
                    if let val = finiteNum(st["statsValue"]), val >= 0, val <= 100 {
                        if statType == "HIGHEST" { b.uds["garmin_body_battery_high"] = .number(round2(val)) }
                        if statType == "LOWEST" { b.uds["garmin_body_battery_low"] = .number(round2(val)) }
                    }
                }
            }
            if let charged = finiteNum(bb["chargedValue"]), charged >= 0, charged <= 500 {
                b.uds["garmin_body_battery_charged"] = .number(round2(charged))
            }
            if let drained = finiteNum(bb["drainedValue"]), drained >= 0, drained <= 500 {
                b.uds["garmin_body_battery_drained"] = .number(round2(drained))
            }
        }

        map[day] = b
    }

    private static func parseSleep(_ o: [String: Any], into map: inout [String: DayBuilder]) {
        guard let day = validDate(o["calendarDate"] as? String) else { return }
        if let conf = (o["sleepWindowConfirmationType"] as? String)?.uppercased(),
           conf == "UNCONFIRMED" || conf == "OFF_WRIST" || conf == "NO_DATA" {
            return
        }
        let deep = max(0, finiteNum(o["deepSleepSeconds"]) ?? 0)
        let light = max(0, finiteNum(o["lightSleepSeconds"]) ?? 0)
        let rem = max(0, finiteNum(o["remSleepSeconds"]) ?? 0)
        let awake = max(0, finiteNum(o["awakeSleepSeconds"]) ?? 0)
        let asleepSec = deep + light + rem
        guard asleepSec + awake > 0, asleepSec > 0 else { return }

        let candidate = SleepCandidate(
            stageSumSec: asleepSec,
            deepMin: boundedNum(o["deepSleepSeconds"], min: 0, max: 86_400).map { round2($0 / 60.0) },
            coreMin: boundedNum(o["lightSleepSeconds"], min: 0, max: 86_400).map { round2($0 / 60.0) },
            remMin: boundedNum(o["remSleepSeconds"], min: 0, max: 86_400).map { round2($0 / 60.0) },
            awakeMin: boundedNum(o["awakeSleepSeconds"], min: 0, max: 86_400).map { round2($0 / 60.0) },
            asleepMin: min(1440, round2(asleepSec / 60.0)),
            respiration: boundedNum(o["averageRespiration"], min: 4, max: 80).map(round2),
            spo2Avg: boundedNum(o["averageSpO2Value"], min: 50, max: 100).map(round2),
            spo2Min: boundedNum(o["lowestSpO2Value"], min: 50, max: 100).map(round2),
            sleepScore: boundedNum((o["sleepScores"] as? [String: Any])?["overallScore"], min: 0, max: 100).map(round2),
            sleepStressAvg: boundedNum(o["avgSleepStress"], min: 0, max: 100).map(round2)
        )

        var b = map[day] ?? DayBuilder()
        if let existing = b.sleep, existing.stageSumSec >= candidate.stageSumSec {
            return
        }
        b.sleep = candidate
        map[day] = b
    }

    private static func parseHealthStatus(_ o: [String: Any], into map: inout [String: DayBuilder]) {
        guard let day = validDate(o["calendarDate"] as? String),
              let metrics = o["metrics"] as? [[String: Any]] else { return }
        var b = map[day] ?? DayBuilder()
        for m in metrics {
            guard let type = (m["type"] as? String)?.uppercased(),
                  let value = finiteNum(m["value"]) else { continue }
            switch type {
            case "HRV":
                if value >= 1, value <= 400 { b.healthStatus["hrvRmssd"] = .number(round2(value)) }
            case "SPO2":
                if value >= 50, value <= 100 { b.healthStatus["spo2Avg"] = .number(round2(value)) }
            case "SKIN_TEMP_C":
                if value >= -15, value <= 45 { b.healthStatus["garmin_skin_temp_c"] = .number(round2(value)) }
            case "RESPIRATION":
                if value >= 4, value <= 80 { b.healthStatus["respiratoryRate"] = .number(round2(value)) }
            default:
                break
            }
        }
        map[day] = b
    }

    private static func parseBioMetrics(_ o: [String: Any], into map: inout [String: DayBuilder]) {
        let meta = o["metaData"] as? [String: Any]
        guard let day = validDate((meta?["calendarDate"] as? String) ?? (o["calendarDate"] as? String)) else { return }
        var b = map[day] ?? DayBuilder()

        // Weight object is independent from lactateThreshold
        if let w = o["weight"] as? [String: Any], let grams = boundedNum(w["weight"], min: 15_000, max: 500_000) {
            let source = ((w["sourceType"] as? String) ?? (meta?["sourceType"] as? String) ?? "").uppercased()
            let rank: Int
            switch source {
            case "INDEX_SCALE": rank = 4
            case "MANUAL": rank = 3
            case "USER_SETTING": rank = 2
            case "CHANGE_LOG": rank = 1
            default: rank = 0
            }
            let ts = finiteNum(w["timestampGMT"]) ?? finiteNum(w["samplePk"]) ?? finiteNum(meta?["timestamp"]) ?? 0
            let candidate = WeightCandidate(
                rank: rank,
                timestampMs: ts,
                massKg: round2(grams / 1000.0),
                muscleKg: boundedNum(w["muscleMass"], min: 5_000, max: 300_000).map { round2($0 / 1000.0) },
                boneKg: boundedNum(w["boneMass"], min: 500, max: 50_000).map { round2($0 / 1000.0) },
                bodyFatPct: boundedNum(w["bodyFat"], min: 1, max: 80).map(round2),
                bodyWaterPct: boundedNum(w["bodyWater"], min: 10, max: 90).map(round2),
                bmi: boundedNum(w["bmi"], min: 5, max: 100).map(round2)
            )
            if let existing = b.weight {
                if candidate.rank > existing.rank || (candidate.rank == existing.rank && candidate.timestampMs > existing.timestampMs) {
                    b.weight = candidate
                }
            } else {
                b.weight = candidate
            }
        }

        if let lt = o["lactateThreshold"] as? [String: Any],
           let hr = boundedNum(lt["heartRate"], min: 60, max: 230) {
            b.lthrBpm = round2(hr)
        }
        map[day] = b
    }

    private static func parseMaxMet(_ o: [String: Any], into map: inout [String: DayBuilder]) {
        guard let day = validDate(o["calendarDate"] as? String) else { return }
        var b = map[day] ?? DayBuilder()
        if let vo2 = boundedNum(o["vo2MaxValue"], min: 10, max: 105) { b.metrics["vo2max"] = .number(round2(vo2)) }
        if let age = boundedNum(o["fitnessAge"], min: 10, max: 120) { b.metrics["garmin_fitness_age"] = .number(round2(age)) }
        map[day] = b
    }

    private static func parseAcuteLoad(_ o: [String: Any], into map: inout [String: DayBuilder]) {
        guard let day = validDate(o["calendarDate"] as? String) else { return }
        var b = map[day] ?? DayBuilder()
        if let acute = boundedNum(o["dailyTrainingLoadAcute"], min: 0, max: 50_000) {
            b.metrics["garmin_load_acute"] = .number(round2(acute))
        }
        if let chronic = boundedNum(o["dailyTrainingLoadChronic"], min: 0, max: 50_000) {
            b.metrics["garmin_load_chronic"] = .number(round2(chronic))
        }
        if let acwr = boundedNum(o["dailyAcuteChronicWorkloadRatio"], min: 0, max: 10) {
            b.metrics["garmin_acwr"] = .number(round2(acwr))
        }
        if let status = (o["acwrStatus"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
           !status.isEmpty, status.count <= 32, !isProhibitedText(status) {
            b.metrics["garmin_acwr_status"] = .string(status)
        }
        map[day] = b
    }

    // MARK: - Workouts & 1-to-1 FIT matching

    private static func extractSummarizedActivities(_ data: Data) -> [[String: Any]] {
        guard let root = try? JSONSerialization.jsonObject(with: data) else { return [] }
        if let arr = root as? [[String: Any]] {
            var out: [[String: Any]] = []
            for item in arr {
                if let wrapped = item["summarizedActivitiesExport"] as? [[String: Any]] {
                    out.append(contentsOf: wrapped)
                } else {
                    out.append(item)
                }
            }
            return out
        }
        if let obj = root as? [String: Any], let wrapped = obj["summarizedActivitiesExport"] as? [[String: Any]] {
            return wrapped
        }
        return []
    }

    private static func mergeWorkoutsAndFits(
        rawActivities: [[String: Any]],
        fitEntries: [DecodedFitEntry]
    ) -> ([GarminParsedWorkout], Int) {
        struct PendingActivity {
            let providerId: String
            let startMs: Double
            var workout: GarminParsedWorkout
        }

        var activities: [PendingActivity] = []
        var byIdIndex: [String: Int] = [:]

        for a in rawActivities {
            guard let built = mapSummarizedActivity(a) else { continue }
            if let existingIdx = byIdIndex[built.providerId] {
                activities[existingIdx] = PendingActivity(providerId: built.providerId, startMs: built.s, workout: built)
            } else {
                byIdIndex[built.providerId] = activities.count
                activities.append(PendingActivity(providerId: built.providerId, startMs: built.s, workout: built))
            }
        }

        var usedFitIndices = Set<Int>()
        var matchedActivityIndices = Set<Int>()

        // Pass 1: exact activity ID match from FIT filename
        for (fitIdx, fit) in fitEntries.enumerated() {
            guard let fid = fit.filenameId, let actIdx = byIdIndex[fid], !matchedActivityIndices.contains(actIdx) else {
                continue
            }
            enrich(&activities[actIdx].workout, with: fit.activity)
            usedFitIndices.insert(fitIdx)
            matchedActivityIndices.insert(actIdx)
        }

        // Pass 2: unique closest UTC timestamp match (±120s) for single-session FITs
        var candidatePairs: [(diff: Double, fitIdx: Int, actIdx: Int)] = []
        for (fitIdx, fit) in fitEntries.enumerated() where !usedFitIndices.contains(fitIdx) {
            guard fit.activity.sessions.count == 1, let fitStart = fit.activity.sessions.first?.startTimeMs else { continue }
            for (actIdx, act) in activities.enumerated() where !matchedActivityIndices.contains(actIdx) {
                let diff = abs(fitStart - act.startMs)
                if diff <= 120_000 {
                    candidatePairs.append((diff, fitIdx, actIdx))
                }
            }
        }
        candidatePairs.sort { $0.diff < $1.diff }
        for pair in candidatePairs {
            if usedFitIndices.contains(pair.fitIdx) || matchedActivityIndices.contains(pair.actIdx) { continue }
            enrich(&activities[pair.actIdx].workout, with: fitEntries[pair.fitIdx].activity)
            usedFitIndices.insert(pair.fitIdx)
            matchedActivityIndices.insert(pair.actIdx)
        }

        var result = activities.map(\.workout)
        var unmatchedFits = 0

        // Unmatched single-session FIT files become standalone Garmin workouts (`fit-<sha256_16>`)
        for (fitIdx, fit) in fitEntries.enumerated() where !usedFitIndices.contains(fitIdx) {
            unmatchedFits += 1
            if let standalone = workoutFromFit(fit) {
                result.append(standalone)
            }
        }

        return (result.sorted { $0.s < $1.s }, unmatchedFits)
    }

    private static func mapSummarizedActivity(_ a: [String: Any]) -> GarminParsedWorkout? {
        guard let rawId = a["activityId"] else { return nil }
        let rawIdStr: String
        if let n = rawId as? NSNumber {
            rawIdStr = n.stringValue
        } else if let s = rawId as? String {
            rawIdStr = s.trimmingCharacters(in: .whitespacesAndNewlines)
        } else {
            return nil
        }
        let providerId = sanitizeProviderId(rawIdStr)
        guard !providerId.isEmpty else { return nil }

        let maxAllowedMs = Date().timeIntervalSince1970 * 1000.0 + 7.0 * 86_400_000.0
        guard let startGmt = finiteNum(a["startTimeGmt"]) ?? finiteNum(a["beginTimestamp"]),
              startGmt >= 946_684_800_000.0, startGmt <= maxAllowedMs else {
            return nil
        }
        let maxDurSec = 14.0 * 86_400.0
        let durSec = boundedNum(a["duration"], min: 0, max: maxDurSec * 1000.0).map { round2($0 / 1000.0) }
        let elapsedSec = boundedNum(a["elapsedDuration"], min: 0, max: maxDurSec * 1000.0).map { round2($0 / 1000.0) }
        let totalDurForEnd = elapsedSec ?? durSec ?? 0
        let endMs = min(maxAllowedMs, startGmt + max(0, totalDurForEnd) * 1000.0)

        let typeKey = ((a["activityType"] as? [String: Any])?["typeKey"] as? String)
            ?? (a["activityType"] as? String)
            ?? "other"
        let mapped = mapSport(typeKey)

        var metrics: [String: GarminMetricValue] = [:]
        if let movingMs = boundedNum(a["movingDuration"], min: 0, max: maxDurSec * 1000.0) {
            metrics["garmin_moving_s"] = .number(round2(movingMs / 1000.0))
        }
        if let elevGain = boundedNum(a["elevationGain"], min: 0, max: 5_000_000.0) {
            metrics["garmin_ascent_m"] = .number(round2(elevGain / 100.0))
        }
        if let elevLoss = boundedNum(a["elevationLoss"], min: 0, max: 5_000_000.0) {
            metrics["garmin_descent_m"] = .number(round2(elevLoss / 100.0))
        }
        if let avgSpd = finiteNum(a["avgSpeed"]), avgSpd > 0 {
            metrics["garmin_speed_avg_mps"] = .number(round2(avgSpd * 10.0))
        }
        if let maxSpd = finiteNum(a["maxSpeed"]), maxSpd > 0 {
            metrics["garmin_speed_max_mps"] = .number(round2(maxSpd * 10.0))
        }
        if let avgCad = finiteNum(a["avgRunningCadenceInStepsPerMinute"]) ?? finiteNum(a["avgBikingCadenceInRevPerMinute"]), avgCad > 0 {
            metrics["garmin_cadence_avg"] = .number(round2(avgCad))
        }
        if let avgPower = finiteNum(a["avgPower"]), avgPower > 0 { metrics["garmin_power_avg_w"] = .number(round2(avgPower)) }
        if let npPower = finiteNum(a["normPower"]), npPower > 0 { metrics["garmin_power_np_w"] = .number(round2(npPower)) }
        if let tss = finiteNum(a["trainingStressScore"]), tss >= 0 { metrics["garmin_tss"] = .number(round2(tss)) }
        if let te = finiteNum(a["aerobicTrainingEffect"]), te >= 0 { metrics["garmin_training_effect_aerobic"] = .number(round2(te)) }
        if let ane = finiteNum(a["anaerobicTrainingEffect"]), ane >= 0 { metrics["garmin_training_effect_anaerobic"] = .number(round2(ane)) }
        for z in 1...5 {
            if let zMs = boundedNum(a["hrTimeInZone_\(z)"], min: 0, max: maxDurSec * 1000.0) {
                metrics["garmin_hr_zone_\(z)_s"] = .number(round2(zMs / 1000.0))
            }
        }

        let distM = boundedNum(a["distance"], min: 0, max: 500_000_000.0).map { round2($0 / 100.0) }
        let hrAvg = boundedNum(a["avgHr"], min: 20, max: 260).map(round2)
        let hrMax = boundedNum(a["maxHr"], min: 20, max: 260).map(round2)

        // NEVER copy JSON calories into `en` (kcal vs kJ ambiguity across Garmin exports).
        // `en` is populated strictly from matched single-session FIT `session.total_calories`.
        // NEVER store `activityName`, GPS coordinates, or location names.
        return GarminParsedWorkout(
            providerId: providerId,
            s: startGmt,
            e: endMs,
            actName: mapped.actName,
            sport: mapped.sport,
            dur: durSec,
            dist: distM,
            en: nil,
            hrAvg: hrAvg,
            hrMax: hrMax,
            device: nil,
            laps: nil,
            metrics: metrics.isEmpty ? nil : metrics
        )
    }

    private static func enrich(_ workout: inout GarminParsedWorkout, with fit: FITDecodedActivity) {
        if fit.sessions.count == 1, let s = fit.sessions.first {
            if let cal = s.totalCaloriesKcal, cal > 0, cal <= 100_000.0 {
                workout.en = round2(cal)
            }
            if workout.dur == nil, let dur = s.durationSec ?? s.elapsedSec, dur > 0, dur <= 14.0 * 86_400.0 {
                workout.dur = round2(dur)
            }
            if workout.dist == nil, let d = s.distanceM, d >= 0, d <= 5_000_000.0 {
                workout.dist = round2(d)
            }
            if workout.hrAvg == nil, let hr = s.avgHrBpm, hr >= 20, hr <= 260 {
                workout.hrAvg = round2(hr)
            }
            if workout.hrMax == nil, let hr = s.maxHrBpm, hr >= 20, hr <= 260 {
                workout.hrMax = round2(hr)
            }
        }
        if !fit.laps.isEmpty {
            workout.laps = fit.laps.enumerated().prefix(500).map { idx, lap in
                GarminParsedLap(
                    lapIndex: idx + 1,
                    startTimeMs: lap.startTimeMs,
                    durationSec: (lap.durationSec ?? lap.elapsedSec).flatMap { ($0 >= 0 && $0 <= 14.0 * 86_400.0) ? round2($0) : nil },
                    distanceM: lap.distanceM.flatMap { ($0 >= 0 && $0 <= 5_000_000.0) ? round2($0) : nil },
                    caloriesKcal: lap.caloriesKcal.flatMap { ($0 >= 0 && $0 <= 100_000.0) ? round2($0) : nil },
                    avgHrBpm: lap.avgHrBpm.flatMap { ($0 >= 20 && $0 <= 260) ? round2($0) : nil },
                    maxHrBpm: lap.maxHrBpm.flatMap { ($0 >= 20 && $0 <= 260) ? round2($0) : nil },
                    avgPowerW: lap.avgPowerW.flatMap { ($0 >= 0 && $0 <= 5_000.0) ? round2($0) : nil },
                    avgSpeedMps: lap.avgSpeedMps.flatMap { ($0 >= 0 && $0 <= 100.0) ? round2($0) : nil },
                    totalAscentM: lap.totalAscentM.flatMap { ($0 >= 0 && $0 <= 100_000.0) ? round2($0) : nil }
                )
            }
        }
    }

    private static func workoutFromFit(_ fit: DecodedFitEntry) -> GarminParsedWorkout? {
        let maxAllowedMs = Date().timeIntervalSince1970 * 1000.0 + 7.0 * 86_400_000.0
        guard fit.activity.sessions.count == 1,
              let s = fit.activity.sessions.first,
              let startMs = s.startTimeMs,
              startMs >= 946_684_800_000.0, startMs <= maxAllowedMs,
              let rawDur = s.elapsedSec ?? s.durationSec,
              rawDur > 0, rawDur <= 14.0 * 86_400.0 else { return nil }

        let mapped = mapFitSport(sport: s.sport, subSport: s.subSport)
        let laps: [GarminParsedLap]? = fit.activity.laps.isEmpty ? nil : fit.activity.laps.enumerated().prefix(500).map { idx, lap in
            GarminParsedLap(
                lapIndex: idx + 1,
                startTimeMs: lap.startTimeMs,
                durationSec: (lap.durationSec ?? lap.elapsedSec).map(round2),
                distanceM: lap.distanceM.map(round2),
                caloriesKcal: lap.caloriesKcal.map(round2),
                avgHrBpm: lap.avgHrBpm.map(round2),
                maxHrBpm: lap.maxHrBpm.map(round2),
                avgPowerW: lap.avgPowerW.map(round2),
                avgSpeedMps: lap.avgSpeedMps.map(round2),
                totalAscentM: lap.totalAscentM.map(round2)
            )
        }
        let boundedDur = s.durationSec.flatMap { ($0 >= 0 && $0 <= 14.0 * 86_400.0) ? round2($0) : nil }
            ?? round2(rawDur)
        let boundedDist = s.distanceM.flatMap { ($0 >= 0 && $0 <= 5_000_000.0) ? round2($0) : nil }
        let boundedEn = s.totalCaloriesKcal.flatMap { ($0 > 0 && $0 <= 100_000.0) ? round2($0) : nil }
        let boundedHrAvg = s.avgHrBpm.flatMap { ($0 >= 20 && $0 <= 260) ? round2($0) : nil }
        let boundedHrMax = s.maxHrBpm.flatMap { ($0 >= 20 && $0 <= 260) ? round2($0) : nil }
        return GarminParsedWorkout(
            providerId: "fit-\(fit.sha256Prefix)",
            s: startMs,
            e: min(maxAllowedMs, startMs + rawDur * 1000.0),
            actName: mapped.actName,
            sport: mapped.sport,
            dur: boundedDur,
            dist: boundedDist,
            en: boundedEn,
            hrAvg: boundedHrAvg,
            hrMax: boundedHrMax,
            device: nil,
            laps: laps,
            metrics: nil
        )
    }

    private static func mapSport(_ typeKey: String) -> (actName: String, sport: String) {
        let raw = typeKey.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        switch raw {
        case "running", "treadmill_running", "track_running", "trail_running", "street_running", "ultra_run", "virtual_run":
            return ("Running", raw)
        case "walking", "casual_walking", "speed_walking":
            return ("Walking", raw)
        case "hiking", "mountaineering":
            return ("Hiking", raw)
        case "cycling", "road_biking", "mountain_biking", "gravel_cycling", "indoor_cycling", "virtual_ride", "cyclocross", "bmx", "e_bike_mountain", "e_bike_fitness":
            return ("Cycling", raw)
        case "lap_swimming", "open_water_swimming", "swimming":
            return ("Swimming", raw)
        case "strength_training":
            return ("Traditional Strength Training", raw)
        case "hiit", "cardio_training", "indoor_cardio":
            return ("Mixed Cardio", raw)
        case "elliptical":
            return ("Elliptical", raw)
        case "stair_climbing", "floor_climbing":
            return ("Stair Climbing", raw)
        case "indoor_rowing", "rowing":
            return ("Rowing", raw)
        case "resort_skiing", "backcountry_skiing":
            return ("Downhill Skiing", raw)
        case "cross_country_skiing", "skate_skiing":
            return ("Cross Country Skiing", raw)
        case "snowboarding":
            return ("Snowboarding", raw)
        case "yoga":
            return ("Yoga", raw)
        case "pilates":
            return ("Pilates", raw)
        case "stand_up_paddleboarding", "kayaking", "canoeing":
            return ("Paddle Sports", raw)
        case "multi_sport":
            return ("Multisport", raw)
        case "triathlon":
            return ("Multisport", "triathlon")
        default:
            let safeSport = raw.replacingOccurrences(of: " ", with: "_")
            return ("Other", safeSport.isEmpty || isProhibitedText(safeSport) ? "garmin_workout" : String(safeSport.prefix(64)))
        }
    }

    private static func mapFitSport(sport: UInt8?, subSport: UInt8?) -> (actName: String, sport: String) {
        switch sport {
        case 1: return ("Running", subSport == 1 ? "treadmill_running" : "running")
        case 2: return ("Cycling", subSport == 6 ? "indoor_cycling" : "cycling")
        case 5: return ("Swimming", subSport == 18 ? "open_water_swimming" : "lap_swimming")
        case 11: return ("Walking", "walking")
        case 15: return ("Rowing", "rowing")
        case 17: return ("Hiking", "hiking")
        case 10: return ("Traditional Strength Training", "strength_training")
        case 18: return ("Multisport", "multisport")
        default: return ("Other", "garmin_fit")
        }
    }

    private static func sanitizeProviderId(_ raw: String) -> String {
        let allowed = CharacterSet(charactersIn: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz._-")
        let filtered = String(raw.unicodeScalars.filter { allowed.contains($0) })
        let capped = String(filtered.prefix(64))
        return isProhibitedText(capped) ? "" : capped
    }

    private static func extractActivityIdFromFilename(_ path: String) -> String? {
        let base = ((path.split(separator: "/").last).map(String.init) ?? "")
        let stem = base.replacingOccurrences(of: ".fit", with: "", options: .caseInsensitive)
        let prefix = stem.split(separator: "_").first.map(String.init) ?? stem
        guard !prefix.isEmpty, prefix.allSatisfy(\.isNumber) else { return nil }
        return prefix
    }

    // MARK: - JSON & Scalar helpers

    private static func jsonObjects(_ data: Data) -> [[String: Any]] {
        guard let root = try? JSONSerialization.jsonObject(with: data) else { return [] }
        if let arr = root as? [[String: Any]] { return arr }
        if let obj = root as? [String: Any] { return [obj] }
        return []
    }

    private static func finiteNum(_ value: Any?) -> Double? {
        guard let n = value as? NSNumber else { return nil }
        // Exclude booleans boxed as NSNumber
        if CFGetTypeID(n) == CFBooleanGetTypeID() { return nil }
        let d = n.doubleValue
        return d.isFinite ? d : nil
    }

    private static func boundedNum(_ value: Any?, min: Double, max: Double) -> Double? {
        guard let d = finiteNum(value), d >= min, d <= max else { return nil }
        return d
    }

    private static func round2(_ v: Double) -> Double {
        (v * 100.0).rounded() / 100.0
    }

    private static func validDate(_ value: String?) -> String? {
        guard let v = value, v.count == 10 else { return nil }
        let bytes = Array(v.utf8)
        guard bytes[4] == 45, bytes[7] == 45, let ms = parseDateMs(v) else { return nil }
        let maxAllowedMs = Date().timeIntervalSince1970 * 1000.0 + 7.0 * 86_400_000.0
        guard ms >= 946_684_800_000.0, ms <= maxAllowedMs else { return nil }
        return v
    }

    private static func parseDateMs(_ day: String) -> Double? {
        let fmt = DateFormatter()
        fmt.calendar = Calendar(identifier: .gregorian)
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.timeZone = TimeZone(secondsFromGMT: 0)
        fmt.dateFormat = "yyyy-MM-dd"
        guard let dt = fmt.date(from: day), fmt.string(from: dt) == day else { return nil }
        return dt.timeIntervalSince1970 * 1000.0
    }
}
