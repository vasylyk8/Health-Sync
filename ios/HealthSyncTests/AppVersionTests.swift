import XCTest

/// App Store Connect rejects uploads whose version is not higher than the approved one, so the app's version must
/// come from MARKETING_VERSION (x.y.z) and not from XcodeGen's default "1.0".
final class AppVersionTests: XCTestCase {
    func testAppVersionComesFromMarketingVersion() {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        XCTAssertFalse(version.contains("$("), "the build setting was not expanded: \(version)")
        XCTAssertEqual(version.split(separator: ".").count, 3, "expected MARKETING_VERSION (x.y.z), got \(version)")
    }
}
