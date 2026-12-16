import XCTest
@testable import HealthSync

final class WorkoutExportTests: XCTestCase {
    private static let baseStartMs: Int64 = 1_765_785_600_000 // 2025-12-15T08:00:00Z

    private func sampleInput(points: Int = 10, stepLat: Double = 0.002) -> FITInput {
        // 0.002 deg lat ≈ 222 m per step -> 10 points ≈ 2.0 km straight line.
        let route = (0..<points).map { i in
            FITInput.Point(
                t: Self.baseStartMs + Int64(i * 60_000),
                lat: 52.5200 + Double(i) * stepLat,
                lon: 13.4050,
                alt: 40.0 + Double(i) * 2.5
            )
        }
        let hr = (0..<points).map { i in
            FITInput.Reading(t: Self.baseStartMs + Int64(i * 60_000), v: Double(140 + i))
        }
        let power = (0..<points).map { i in
            FITInput.Reading(t: Self.baseStartMs + Int64(i * 60_000), v: Double(250 + i * 5))
        }
        let cadence = (0..<points).map { i in
            FITInput.Reading(t: Self.baseStartMs + Int64(i * 60_000), v: 85.0)
        }
        return FITInput(
            sport: 1,
            subSport: 0,
            startMs: Self.baseStartMs,
            endMs: Self.baseStartMs + Int64((points - 1) * 60_000),
            tzOffsetS: 3600,
            pauses: [],
            route: route,
            hr: hr,
            power: power,
            cadence: cadence,
            distance: [],
            totals: .init(distanceM: 2000, kcal: 210, ascentM: 22.5, avgHr: 145, maxHr: 152)
        )
    }

    func testRouteTrimmerOffPreservesAllPoints() {
        let input = sampleInput()
        let out = RouteTrimmer.trim(input, radius: .off)
        XCTAssertEqual(out.route.count, input.route.count)
        XCTAssertEqual(out.route.first, input.route.first)
        XCTAssertEqual(out.route.last, input.route.last)
    }

    func testRouteTrimmerDropsStartAndEndWithinRadius() {
        let input = sampleInput(points: 10, stepLat: 0.002) // ~222 m per step
        let out = RouteTrimmer.trim(input, radius: .m500)
        // Step 0: 0m, 1: 222m, 2: 444m (<500), 3: 667m (>=500) -> firstKept = 3
        // From end (9): 9: 0m, 8: 222m, 7: 444m (<500), 6: 667m (>=500) -> lastKept = 6
        XCTAssertEqual(out.route.count, 4)
        XCTAssertEqual(out.route.first, input.route[3])
        XCTAssertEqual(out.route.last, input.route[6])
    }

    func testRouteTrimmerShortRouteReturnsEmptySafely() {
        let input = sampleInput(points: 3, stepLat: 0.0005) // ~111 m total
        let out = RouteTrimmer.trim(input, radius: .m500)
        XCTAssertTrue(out.route.isEmpty)
    }

    func testGPXEncoderProducesValidXMLWithExtensionsAndEscaping() throws {
        let input = sampleInput(points: 3)
        let data = GPXEncoder.encode(input, name: "Run & Hills <AM>")
        let xml = try XCTUnwrap(String(data: data, encoding: .utf8))
        XCTAssertTrue(xml.contains("<?xml version=\"1.0\" encoding=\"UTF-8\"?>"))
        XCTAssertTrue(xml.contains("<name>Run &amp; Hills &lt;AM&gt;</name>"))
        XCTAssertTrue(xml.contains("<trkpt lat=\"52.520000\" lon=\"13.405000\">"))
        XCTAssertTrue(xml.contains("<ele>40.0</ele>"))
        XCTAssertTrue(xml.contains("<gpxtpx:hr>140</gpxtpx:hr>"))
        XCTAssertTrue(xml.contains("<gpxtpx:cad>85</gpxtpx:cad>"))
    }

    func testCSVEncoderHandlesOutdoorAndIndoorWorkouts() throws {
        let outdoor = sampleInput(points: 3)
        let outCsv = try XCTUnwrap(String(data: CSVEncoder.encode(outdoor), encoding: .utf8))
        let outLines = outCsv.split(separator: "\n")
        XCTAssertEqual(outLines.count, 4) // header + 3 points
        XCTAssertEqual(outLines[0], "timestamp,elapsed_s,lat,lon,altitude_m,hr_bpm,power_w,cadence_rpm")
        XCTAssertTrue(outLines[1].contains("52.520000,13.405000,40.0,140,250,85"))

        var indoor = sampleInput(points: 3)
        indoor.route = []
        let inCsv = try XCTUnwrap(String(data: CSVEncoder.encode(indoor), encoding: .utf8))
        let inLines = inCsv.split(separator: "\n")
        XCTAssertEqual(inLines.count, 4) // header + 3 sensor timestamps
        XCTAssertTrue(inLines[1].contains(",,,,140,250,85"))
    }

    func testWorkoutExporterEncodesTrimmedFITAndSanitizesFilename() {
        let input = sampleInput(points: 10)
        let fitBytes = WorkoutExporter.encode(input, workoutName: "Running", format: .fit, trimRadius: .m500)
        XCTAssertGreaterThan(fitBytes.count, 16)
        // Verify FIT trailing CRC matches payload.
        let body = fitBytes.dropLast(2)
        let expectedCrc = FITEncoder.crc(body)
        let actualCrc = UInt16(fitBytes[fitBytes.count - 2]) | (UInt16(fitBytes[fitBytes.count - 1]) << 8)
        XCTAssertEqual(actualCrc, expectedCrc)

        let workout = StravaWorkout(id: "W1", startMs: Self.baseStartMs, endMs: Self.baseStartMs + 1_800_000,
                                    actName: "Trail Running / Hills", source: .appleNative, indoor: false)
        XCTAssertEqual(WorkoutExporter.filename(for: workout, format: .gpx), "2025-12-15-trail-running-hills.gpx")
    }

    func testCalendarExporterGrantedAndDenied() async throws {
        final class FakeCalendarWriter: CalendarWriting, @unchecked Sendable {
            var granted: Bool
            var saved: [(title: String, start: Date, end: Date, notes: String)] = []
            init(granted: Bool) { self.granted = granted }
            func requestWriteOnlyAccess() async throws -> Bool { granted }
            func saveEvent(title: String, start: Date, end: Date, notes: String) throws {
                saved.append((title, start, end, notes))
            }
        }

        let workout = StravaWorkout(id: "W2", startMs: Self.baseStartMs, endMs: Self.baseStartMs + 2_400_000,
                                    actName: "Running", source: .appleNative, indoor: false,
                                    durationS: 2_400, distanceM: 8_240)

        let allowed = FakeCalendarWriter(granted: true)
        let res1 = try await CalendarExporter.export(workout: workout, writer: allowed)
        XCTAssertEqual(res1, .saved)
        XCTAssertEqual(allowed.saved.count, 1)
        XCTAssertEqual(allowed.saved[0].title, "Running — 8.2 km")
        XCTAssertTrue(allowed.saved[0].notes.contains("Duration: 40 min"))
        XCTAssertTrue(allowed.saved[0].notes.contains("Distance: 8.24 km"))

        let denied = FakeCalendarWriter(granted: false)
        let res2 = try await CalendarExporter.export(workout: workout, writer: denied)
        XCTAssertEqual(res2, .permissionDenied)
        XCTAssertTrue(denied.saved.isEmpty)

        final class NoCalWriter: CalendarWriting, @unchecked Sendable {
            func requestWriteOnlyAccess() async throws -> Bool { true }
            func saveEvent(title: String, start: Date, end: Date, notes: String) throws {
                throw CalendarExportError.noDefaultCalendar
            }
        }
        let res3 = try await CalendarExporter.export(workout: workout, writer: NoCalWriter())
        XCTAssertEqual(res3, .noDefaultCalendar)
    }

    func testRouteTrimmerHandlesOnePointAndUnsortedRoutes() {
        let single = sampleInput(points: 1)
        XCTAssertTrue(RouteTrimmer.trim(single, radius: .m200).route.isEmpty)

        var unsorted = sampleInput(points: 10, stepLat: 0.002)
        unsorted.route.reverse()
        let out = RouteTrimmer.trim(unsorted, radius: .m500)
        XCTAssertEqual(out.route.count, 4)
        XCTAssertTrue(out.route.first!.t < out.route.last!.t)
    }

    func testEncodersSkipNonFiniteSensorReadingsAndCoordinates() throws {
        var input = sampleInput(points: 2)
        input.route.append(FITInput.Point(t: Self.baseStartMs + 120_000, lat: .nan, lon: 13.4, alt: .infinity))
        input.hr.insert(FITInput.Reading(t: Self.baseStartMs, v: .nan), at: 0)
        input.cadence.insert(FITInput.Reading(t: Self.baseStartMs, v: .infinity), at: 0)

        let gpx = try XCTUnwrap(String(data: GPXEncoder.encode(input, name: "Test"), encoding: .utf8))
        XCTAssertFalse(gpx.contains("nan"))
        XCTAssertFalse(gpx.contains("inf"))

        let csv = try XCTUnwrap(String(data: CSVEncoder.encode(input), encoding: .utf8))
        XCTAssertFalse(csv.lowercased().contains("nan"))
        XCTAssertFalse(csv.lowercased().contains("inf"))
    }

    func testWorkoutExporterWritesTempFileAndThrowsWhenMissing() async throws {
        struct StubHealth: StravaHealth {
            let input: FITInput?
            func workouts(endedAfter: Date) async throws -> [StravaWorkout] { [] }
            func hasRoute(_ workoutId: String) async throws -> Bool? { input != nil }
            func fitInput(_ workout: StravaWorkout, sport: (sport: Int, subSport: Int)) async throws -> FITInput? { input }
        }

        let workout = StravaWorkout(id: "W3", startMs: Self.baseStartMs, endMs: Self.baseStartMs + 1_800_000,
                                    actName: "Running", source: .appleNative, indoor: false)
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("krok-export-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let exported = try await WorkoutExporter.export(workout: workout, format: .gpx, trimRadius: .m200,
                                                        health: StubHealth(input: sampleInput()), directory: dir)
        XCTAssertTrue(FileManager.default.fileExists(atPath: exported.url.path))
        XCTAssertGreaterThan(exported.byteCount, 0)

        do {
            _ = try await WorkoutExporter.export(workout: workout, format: .fit, trimRadius: .off,
                                                 health: StubHealth(input: nil), directory: dir)
            XCTFail("Expected workoutNotFound")
        } catch let error as WorkoutExportError {
            XCTAssertEqual(error, .workoutNotFound)
        }
    }
}
