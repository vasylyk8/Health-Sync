import XCTest
@testable import HealthSync

/// The phone's FIT encoder against the server's reference encoder: identical bytes for every case in
/// shared/strava-fit-fixtures.json (the server reads those same bytes with Garmin's official decoder).
final class StravaFITTests: XCTestCase {
    private struct Fixtures: Decodable {
        struct Case: Decodable { var name: String; var input: FITInput; var fitBase64: String }
        var cases: [Case]
    }

    private func fixtures() throws -> [Fixtures.Case] {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "strava-fit-fixtures", withExtension: "json"))
        return try JSONDecoder().decode(Fixtures.self, from: Data(contentsOf: url)).cases
    }

    func testEveryFixtureEncodesToTheReferenceBytes() throws {
        let cases = try fixtures()
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            let expected = try XCTUnwrap(Data(base64Encoded: c.fitBase64), c.name)
            let got = FITEncoder.encode(c.input)
            XCTAssertEqual(got.count, expected.count, "\(c.name): length")
            if let i = zip(got, expected).enumerated().first(where: { $0.element.0 != $0.element.1 })?.offset {
                XCTFail("\(c.name): first different byte at \(i)")
            }
        }
    }

    func testEncodingIsDeterministic() throws {
        for c in try fixtures() {
            XCTAssertEqual(FITEncoder.encode(c.input), FITEncoder.encode(c.input), c.name)
        }
    }

    func testHeaderAndFileCrc() throws {
        let data = FITEncoder.encode(try XCTUnwrap(fixtures().first).input)
        let bytes = [UInt8](data)
        XCTAssertEqual(bytes[0], 14)
        XCTAssertEqual(Array(bytes[8..<12]), Array(".FIT".utf8))
        let crc = FITEncoder.crc(bytes.dropLast(2))
        XCTAssertEqual(UInt16(bytes[bytes.count - 2]) | UInt16(bytes[bytes.count - 1]) << 8, crc)
    }

    /// Values Apple Health should never hold (NaN, infinity, a point off the globe) are left out, never a crash.
    func testBadNumbersDoNotCrash() {
        let input = FITInput(sport: 1, subSport: 0, startMs: 1_780_000_000_000, endMs: 1_780_000_600_000, tzOffsetS: 0, pauses: [],
                             route: [.init(t: 1_780_000_001_000, lat: .nan, lon: 30, alt: .infinity),
                                     .init(t: 1_780_000_002_000, lat: 95, lon: 30, alt: nil),
                                     .init(t: 1_780_000_003_000, lat: 50, lon: 30, alt: .nan)],
                             hr: [.init(t: 1_780_000_001_000, v: .nan), .init(t: 1_780_000_002_000, v: 1e30)],
                             power: [.init(t: 1_780_000_001_000, v: -.infinity)], cadence: [],
                             distance: [.init(s: 1_780_000_000_000, e: 1_780_000_600_000, m: .nan)],
                             totals: .init(distanceM: .nan, kcal: .infinity, ascentM: nil, avgHr: .nan, maxHr: 1e30))
        let data = FITEncoder.encode(input)
        XCTAssertGreaterThan(data.count, 14)
    }
}
