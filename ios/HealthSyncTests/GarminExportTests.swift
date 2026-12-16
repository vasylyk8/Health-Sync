import Compression
import Foundation
@testable import HealthSync
import XCTest

final class GarminExportTests: XCTestCase {
    func testParsesFullGarminExportWithStrictUnitAndPrivacyRules() throws {
        let startMs = 1_710_054_000_000.0 // 2024-03-10T07:00:00Z
        let activityId = "987654321"

        // 1. UDSFile: currentDayRestingHeartRate (51) vs 7d rolling restingHeartRate (54), bmrKilocalories, stress (-1 sentinel skipped)
        let udsJSON = try jsonData([
            [
                "calendarDate": "2024-03-10",
                "totalSteps": 12_345,
                "currentDayRestingHeartRate": 51,
                "restingHeartRate": 54,
                "activeKilocalories": 620,
                "bmrKilocalories": 1650,
                "totalKilocalories": 2270,
                "totalDistanceMeters": 9850,
                "minHeartRate": 47,
                "maxHeartRate": 176,
                "averageSpo2": 97.5,
                "lowestSpo2": 93.0,
                "moderateIntensityMinutes": 35,
                "vigorousIntensityMinutes": 45,
                "allDayStress": [
                    "aggregatorList": [
                        ["type": "TOTAL", "averageStressLevel": 24, "maxStressLevel": 78],
                        ["type": "AWAKE", "averageStressLevel": -1, "maxStressLevel": -2],
                    ],
                ],
                "bodyBattery": [
                    "bodyBatteryStatList": [
                        ["bodyBatteryStatType": "HIGHEST", "statsValue": 94],
                        ["bodyBatteryStatType": "LOWEST", "statsValue": 31],
                    ],
                    "chargedValue": 68,
                    "drainedValue": 63,
                ],
            ],
            [
                "calendarDate": "2024-03-11",
                "totalSteps": 4200,
                "allDayStress": [
                    "aggregatorList": [
                        ["type": "TOTAL", "averageStressLevel": -1, "maxStressLevel": -2],
                    ],
                ],
            ],
        ])

        // 2. Sleep: UNCONFIRMED skipped, shorter confirmed nap losing to longer main sleep, SpO2 doesn't clobber UDS
        let sleepJSON = try jsonData([
            [
                "calendarDate": "2024-03-10",
                "sleepWindowConfirmationType": "UNCONFIRMED",
                "deepSleepSeconds": 3600,
                "lightSleepSeconds": 7200,
                "remSleepSeconds": 1800,
            ],
            [
                "calendarDate": "2024-03-10",
                "sleepWindowConfirmationType": "ENHANCED_CONFIRMED_FINAL",
                "deepSleepSeconds": 5400, // 90 min
                "lightSleepSeconds": 14400, // 240 min
                "remSleepSeconds": 5400, // 90 min -> asleep = 420 min
                "awakeSleepSeconds": 900, // 15 min
                "averageRespiration": 14.2,
                "averageSpO2Value": 95.0, // UDS 97.5 wins
                "sleepScores": ["overallScore": 87],
                "avgSleepStress": 14,
            ],
            [
                "calendarDate": "2024-03-10",
                "sleepWindowConfirmationType": "ENHANCED_CONFIRMED",
                "deepSleepSeconds": 600,
                "lightSleepSeconds": 1200,
                "remSleepSeconds": 300,
            ],
        ])

        // 3. HealthStatus: HRV -> hrvRmssd (never hrv), SpO2 yields to UDS, resp yields to Sleep
        let healthStatusJSON = try jsonData([
            [
                "calendarDate": "2024-03-10",
                "metrics": [
                    ["type": "HRV", "value": 64.5],
                    ["type": "SPO2", "value": 92.0],
                    ["type": "SKIN_TEMP_C", "value": -0.35],
                    ["type": "RESPIRATION", "value": 16.0],
                ],
            ],
        ])

        // 4. BioMetrics: grams -> kg, INDEX_SCALE > MANUAL, LTHR preserved alongside scale weight
        let bioMetricsJSON = try jsonData([
            [
                "metaData": ["calendarDate": "2024-03-10"],
                "weight": [
                    "sourceType": "MANUAL",
                    "timestampGMT": 1_710_050_000_000.0,
                    "weight": 73_500.0,
                ],
                "lactateThreshold": ["heartRate": 171],
            ],
            [
                "metaData": ["calendarDate": "2024-03-10"],
                "weight": [
                    "sourceType": "INDEX_SCALE",
                    "timestampGMT": 1_710_045_000_000.0,
                    "weight": 72_400.0,
                    "muscleMass": 33_200.0,
                    "boneMass": 3_100.0,
                    "bodyFat": 14.8,
                    "bodyWater": 61.2,
                    "bmi": 22.3,
                ],
            ],
        ])

        // 5. VO2 max & Training load
        let maxMetJSON = try jsonData([
            ["calendarDate": "2024-03-10", "vo2MaxValue": 55.0, "fitnessAge": 26],
        ])
        let loadJSON = try jsonData([
            [
                "calendarDate": "2024-03-10",
                "dailyTrainingLoadAcute": 680,
                "dailyTrainingLoadChronic": 590,
                "dailyAcuteChronicWorkloadRatio": 1.15,
                "acwrStatus": "OPTIMAL",
            ],
        ])

        // 6. summarizedActivities: ms -> s, cm -> m, cm/ms * 10 -> m/s, JSON calories IGNORED, activityName/GPS IGNORED
        let activitiesJSON = try jsonData([
            [
                "summarizedActivitiesExport": [
                    [
                        "activityId": 987_654_321,
                        "activityName": "Secret home neighborhood loop",
                        "activityType": "running",
                        "startTimeGmt": startMs,
                        "duration": 2_700_000.0, // 2700s
                        "elapsedDuration": 2_820_000.0, // 2820s
                        "movingDuration": 2_650_000.0, // 2650s
                        "distance": 1_000_000.0, // 10,000m (cm -> m)
                        "calories": 9999.0, // deliberately huge wrong/ambiguous value: MUST NOT populate `en`
                        "avgHr": 154,
                        "maxHr": 179,
                        "avgSpeed": 0.37, // 0.37 cm/ms -> 3.7 m/s
                        "elevationGain": 8_500.0, // 85m (cm -> m)
                        "startLatitude": 48.8566,
                        "locationName": "Home",
                        "hrTimeInZone_1": 120_000.0,
                        "hrTimeInZone_4": 900_000.0,
                    ],
                ],
            ],
        ])

        // 7. Nested FIT zip with valid activity FIT (`total_calories = 642`) + non-activity FIT + dev fields
        let validFit = buildFitActivity(fileType: 4, startUnixSec: Int(startMs / 1000), totalCaloriesKcal: 642, withDevField: true)
        let invalidMonitoringFit = buildFitActivity(fileType: 9, startUnixSec: Int(startMs / 1000), totalCaloriesKcal: 123, withDevField: false)
        let nestedFitZip = try buildZip([
            ("\(activityId)_ACTIVITY.fit", validFit, true),
            ("monitoring.fit", invalidMonitoringFit, false),
        ])

        // 8. Prohibited ECG / BP / menstrual / PII files (MUST NOT be parsed, MUST increment skippedFiles)
        let prohibitedPayload = Data("{\"ecg\":true}".utf8)

        let rootZip = try buildZip([
            ("uuid123_1/DI_CONNECT/DI-Connect-Aggregator/UDSFile_2024.json", udsJSON, true),
            ("uuid123_1/DI_CONNECT/DI-Connect-Wellness/2024_sleepData.json", sleepJSON, true),
            ("uuid123_1/DI_CONNECT/DI-Connect-Wellness/2024_healthStatusData.json", healthStatusJSON, false),
            ("uuid123_1/DI_CONNECT/DI-Connect-Wellness/2024_userBioMetrics.json", bioMetricsJSON, true),
            ("uuid123_1/DI_CONNECT/DI-Connect-Metrics/MetricsMaxMetData_2024.json", maxMetJSON, true),
            ("uuid123_1/DI_CONNECT/DI-Connect-Metrics/MetricsAcuteTrainingLoad_2024.json", loadJSON, true),
            ("uuid123_1/DI_CONNECT/DI-Connect-Fitness/user_summarizedActivities.json", activitiesJSON, true),
            ("uuid123_1/DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_1.zip", nestedFitZip, false),
            ("uuid123_1/DI_CONNECT/DI-Connect-Wellness/ecg_records.json", prohibitedPayload, true),
            ("uuid123_1/DI_CONNECT/DI-Connect-Wellness/BloodPressureFile.json", prohibitedPayload, true),
            ("uuid123_1/DI_CONNECT/DI-Connect-Wellness/menstrual_cycle.json", prohibitedPayload, true),
            ("uuid123_1/DI_CONNECT/DI-Connect-Social/user_profile.json", Data("{\"email\":\"test@example.com\"}".utf8), true),
        ])

        let parsed = try GarminExportParser.parse(zipData: rootZip)

        // 4 prohibited JSON files + 1 non-activity FIT file = 5 skipped
        XCTAssertEqual(parsed.skippedFiles, 5)
        XCTAssertEqual(parsed.workouts.count, 1)
        XCTAssertEqual(parsed.days.count, 2)

        let w = try XCTUnwrap(parsed.workouts.first)
        XCTAssertEqual(w.providerId, activityId)
        XCTAssertEqual(w.actName, "Running")
        XCTAssertEqual(w.dur ?? 0, 2700, accuracy: 0.01)
        XCTAssertEqual(w.dist ?? 0, 10_000, accuracy: 0.01)
        // `en` MUST come from matched FIT total_calories (642), NEVER from JSON `calories` (9999)
        XCTAssertEqual(w.en, 642)
        XCTAssertEqual(w.laps?.count, 1)
        XCTAssertEqual(w.metrics?["garmin_speed_avg_mps"], .number(3.7))
        XCTAssertEqual(w.metrics?["garmin_ascent_m"], .number(85))
        XCTAssertEqual(w.metrics?["garmin_hr_zone_4_s"], .number(900))

        let d0 = parsed.days[0]
        XCTAssertEqual(d0.day, "2024-03-10")
        XCTAssertEqual(d0.m["restingHr"], .number(51)) // currentDayRestingHeartRate
        XCTAssertEqual(d0.m["garmin_rhr_7d_avg_bpm"], .number(54)) // 7d average kept separate
        XCTAssertEqual(d0.m["basalKcal"], .number(1650))
        XCTAssertEqual(d0.m["hrvRmssd"], .number(64.5))
        XCTAssertNil(d0.m["hrv"]) // NEVER SDNN
        XCTAssertEqual(d0.m["spo2Avg"], .number(97.5)) // UDS beats Sleep & HealthStatus
        XCTAssertEqual(d0.m["respiratoryRate"], .number(14.2)) // Sleep beats HealthStatus
        XCTAssertEqual(d0.m["sleepAsleepMin"], .number(420))
        XCTAssertEqual(d0.m["bodyMassKg"], .number(72.4)) // INDEX_SCALE beats MANUAL
        XCTAssertEqual(d0.m["garmin_lthr_bpm"], .number(171)) // LTHR preserved
        XCTAssertEqual(d0.m["vo2max"], .number(55))
        XCTAssertEqual(d0.m["garmin_load_acute"], .number(680))

        // Day 2 had only negative stress (-1/-2) so stress fields were skipped
        let d1 = parsed.days[1]
        XCTAssertEqual(d1.day, "2024-03-11")
        XCTAssertNil(d1.m["garmin_stress_avg"])
        XCTAssertEqual(d1.m["steps"], .number(4200))
    }

    func testRejectsNonGarminZipAndTraversalAndZipBomb() throws {
        let nonGarminZip = try buildZip([("Photos/holiday.jpg", Data([1, 2, 3]), false)])
        XCTAssertThrowsError(try GarminExportParser.parse(zipData: nonGarminZip)) { err in
            XCTAssertEqual(err as? GarminExportError, .notAGarminExport)
        }

        let traversalZip = try buildZip([("../evil.json", Data("{}".utf8), false)])
        XCTAssertThrowsError(try ZipArchive(data: traversalZip)) { err in
            XCTAssertEqual(err as? ZipArchiveError, .traversalPath)
        }

        let bombPayload = Data(repeating: 0x41, count: 4096)
        let bombZip = try buildZip([("DI_CONNECT/DI-Connect-Aggregator/UDSFile_1.json", bombPayload, true)])
        let archive = try ZipArchive(data: bombZip, limits: ZipLimits(maxEntries: 100, maxEntryBytes: 1024, maxTotalBytes: 2048))
        XCTAssertThrowsError(try archive.readEntry(archive.entries[0])) { err in
            XCTAssertEqual(err as? ZipArchiveError, .entryTooLarge)
        }
    }

    func testSkipsFitZeroHrPre2000DatesDedupsActivitiesAcceptsBodyBattery145AndEnforcesSharedZipBudget() throws {
        let startMs = 1_710_054_000_000.0 // 2024-03-10T07:00:00Z

        let udsJSON = try jsonData([
            [
                "calendarDate": "1970-01-01",
                "totalSteps": 999,
            ],
            [
                "calendarDate": "2024-03-10",
                "bodyBattery": [
                    "chargedValue": 145,
                    "drainedValue": 130,
                ],
            ],
        ])

        let actPart1 = try jsonData([[
            "summarizedActivitiesExport": [[
                "activityId": 555_111_222,
                "activityType": "running",
                "startTimeGmt": startMs,
                "duration": 1_800_000.0,
                "distance": 500_000.0,
            ]],
        ]])
        let actPart2 = try jsonData([[
            "summarizedActivitiesExport": [[
                "activityId": 555_111_222,
                "activityType": "running",
                "startTimeGmt": startMs,
                "duration": 1_860_000.0, // updated 1860s wins dedup
                "distance": 510_000.0,
            ]],
        ]])

        // Single-session FIT with avg_heart_rate = 0 (unacquired HR must be skipped by enrich)
        let zeroHrFit = buildFitActivity(
            fileType: 4,
            startUnixSec: Int(startMs / 1000),
            totalCaloriesKcal: 310,
            withDevField: false,
            avgHrBpm: 0
        )
        let nestedFitZip = try buildZip([("555111222_ACTIVITY.fit", zeroHrFit, false)])

        let rootZip = try buildZip([
            ("DI_CONNECT/DI-Connect-Aggregator/UDSFile_2024.json", udsJSON, true),
            ("DI_CONNECT/DI-Connect-Fitness/user_summarizedActivities_0.json", actPart1, true),
            ("DI_CONNECT/DI-Connect-Fitness/user_summarizedActivities_1000.json", actPart2, true),
            ("DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_1.zip", nestedFitZip, false),
        ])

        let parsed = try GarminExportParser.parse(zipData: rootZip)
        XCTAssertEqual(parsed.days.map(\.day), ["2024-03-10"])
        XCTAssertEqual(parsed.days[0].m["garmin_body_battery_charged"], .number(145))
        XCTAssertEqual(parsed.days[0].m["garmin_body_battery_drained"], .number(130))

        XCTAssertEqual(parsed.workouts.count, 1)
        let w = try XCTUnwrap(parsed.workouts.first)
        XCTAssertEqual(w.providerId, "555111222")
        XCTAssertEqual(w.dur ?? 0, 1860, accuracy: 0.01)
        XCTAssertEqual(w.en, 310)
        XCTAssertNil(w.hrAvg)

        // Shared ZipBudget across outer + nested ZIPs: outer (~1400B) fits under 2000B,
        // outer + nested FIT (~1200B inner) exceeds cumulative 2000B cap.
        let largeFit = Data(repeating: 0x42, count: 1200)
        let heavyNestedZip = try buildZip([("999_ACTIVITY.fit", largeFit, false)])
        let smallUds = Data("[{\"calendarDate\":\"2024-03-10\",\"totalSteps\":100}]".utf8)
        let cumulativeOverflowZip = try buildZip([
            ("DI_CONNECT/DI-Connect-Aggregator/UDSFile_1.json", smallUds, false),
            ("DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_1.zip", heavyNestedZip, false),
        ])
        XCTAssertThrowsError(
            try GarminExportParser.parse(
                zipData: cumulativeOverflowZip,
                limits: ZipLimits(maxEntries: 100, maxEntryBytes: 2048, maxTotalBytes: 2000)
            )
        ) { err in
            XCTAssertEqual(err as? ZipArchiveError, .archiveTooLarge)
        }
    }

    // MARK: - Minimal binary FIT & ZIP builders for unit tests

    private func jsonData(_ obj: Any) throws -> Data {
        try JSONSerialization.data(withJSONObject: obj)
    }

    private func buildFitActivity(
        fileType: UInt8,
        startUnixSec: Int,
        totalCaloriesKcal: UInt16,
        withDevField: Bool,
        avgHrBpm: UInt8? = nil
    ) -> Data {
        let fitStart = UInt32(Double(startUnixSec) - FITSessionDecoder.fitEpochOffsetSec)
        var body = Data()

        // Def 0: file_id (global 0), 1 field: type(0, size 1, enum 0)
        body.append(contentsOf: [0x40, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00])
        body.append(contentsOf: [0x00, fileType])

        // Def 1: session (global 18), optional developer field (0x20 bit)
        let def1Hdr: UInt8 = withDevField ? 0x61 : 0x41
        let fieldCount: UInt8 = avgHrBpm != nil ? 0x05 : 0x04
        body.append(contentsOf: [def1Hdr, 0x00, 0x00, 18, 0x00, fieldCount])
        // start_time(2,4,uint32=0x86), sport(5,1,enum=0), total_calories(11,2,uint16=0x84), total_elapsed_time(7,4,uint32=0x86)
        body.append(contentsOf: [
            2, 4, 0x86,
            5, 1, 0x00,
            11, 2, 0x84,
            7, 4, 0x86,
        ])
        if avgHrBpm != nil {
            body.append(contentsOf: [16, 1, 0x02])
        }
        if withDevField {
            // 1 developer field of size 3 (e.g. simulated glucose/CIQ value — MUST be skipped cleanly)
            body.append(contentsOf: [1, 99, 3, 0])
        }
        body.append(0x01) // Data mesg 1
        appendLE32(&body, fitStart)
        body.append(1) // running
        appendLE16(&body, totalCaloriesKcal)
        appendLE32(&body, 2_700_000) // 2700s
        if let hr = avgHrBpm {
            body.append(hr)
        }
        if withDevField {
            body.append(contentsOf: [0xDE, 0xAD, 0xBE])
        }

        // Def 2: lap (global 19), 2 fields: total_elapsed_time(7,4), total_distance(9,4)
        body.append(contentsOf: [0x42, 0x00, 0x00, 19, 0x00, 0x02, 7, 4, 0x86, 9, 4, 0x86])
        body.append(0x02)
        appendLE32(&body, 1_000_000) // 1000s
        appendLE32(&body, 500_000) // 5000m

        var fit = Data()
        fit.append(contentsOf: [14, 0x20, 0x00, 0x08]) // 14-byte FIT header
        appendLE32(&fit, UInt32(body.count))
        fit.append(contentsOf: [0x2E, 0x46, 0x49, 0x54, 0x00, 0x00]) // ".FIT" + crc placeholder
        fit.append(body)
        return fit
    }

    private func buildZip(_ entries: [(path: String, data: Data, deflate: Bool)]) throws -> Data {
        var out = Data()
        var cd = Data()

        for entry in entries {
            let nameData = Data(entry.path.utf8)
            let crc = CRC32.checksum(entry.data)
            let compressed: Data = entry.deflate ? rawDeflate(entry.data) : entry.data
            let method: UInt16 = entry.deflate ? 8 : 0
            let localOffset = UInt32(out.count)

            // Local file header (30 bytes)
            appendLE32(&out, 0x0403_4B50)
            appendLE16(&out, 20)
            appendLE16(&out, 0x0800)
            appendLE16(&out, method)
            appendLE16(&out, 0)
            appendLE16(&out, 0)
            appendLE32(&out, crc)
            appendLE32(&out, UInt32(compressed.count))
            appendLE32(&out, UInt32(entry.data.count))
            appendLE16(&out, UInt16(nameData.count))
            appendLE16(&out, 0)
            out.append(nameData)
            out.append(compressed)

            // Central directory header (46 bytes)
            appendLE32(&cd, 0x0201_4B50)
            appendLE16(&cd, 20)
            appendLE16(&cd, 20)
            appendLE16(&cd, 0x0800)
            appendLE16(&cd, method)
            appendLE16(&cd, 0)
            appendLE16(&cd, 0)
            appendLE32(&cd, crc)
            appendLE32(&cd, UInt32(compressed.count))
            appendLE32(&cd, UInt32(entry.data.count))
            appendLE16(&cd, UInt16(nameData.count))
            appendLE16(&cd, 0)
            appendLE16(&cd, 0)
            appendLE16(&cd, 0)
            appendLE16(&cd, 0)
            appendLE32(&cd, 0)
            appendLE32(&cd, localOffset)
            cd.append(nameData)
        }

        let cdOffset = UInt32(out.count)
        out.append(cd)

        // End of central directory (22 bytes)
        appendLE32(&out, 0x0605_4B50)
        appendLE16(&out, 0)
        appendLE16(&out, 0)
        appendLE16(&out, UInt16(entries.count))
        appendLE16(&out, UInt16(entries.count))
        appendLE32(&out, UInt32(cd.count))
        appendLE32(&out, cdOffset)
        appendLE16(&out, 0)
        return out
    }

    private func rawDeflate(_ data: Data) -> Data {
        let gz = Gzip.compress(data)
        return gz.subdata(in: 10..<(gz.count - 8))
    }

    private func appendLE16(_ d: inout Data, _ v: UInt16) {
        var le = v.littleEndian
        withUnsafeBytes(of: &le) { d.append(contentsOf: $0) }
    }

    private func appendLE32(_ d: inout Data, _ v: UInt32) {
        var le = v.littleEndian
        withUnsafeBytes(of: &le) { d.append(contentsOf: $0) }
    }
}
