import Foundation

/// Where an Apple Health workout came from, for the Strava push. The same rules as the server
/// (firebase/functions/src/strava/classify.ts), read from the same file (shared/strava-sources.json) and tested
/// against the same cases.
enum StravaSourceClass: String, Codable, Sendable {
    /// Written by Strava itself: never sent back.
    case stravaOrigin
    /// Typed into the Health app, or marked as entered by hand: never sent.
    case manualEntry
    /// Apple's own Workout app or Fitness+: Strava imports these itself (skipped while the toggle is on).
    case appleNative
    /// Any other app: what the push is for.
    case thirdParty
    /// No bundle id, or an Apple source the rules do not know: held during the pilot.
    case unknown
}

/// The shared Strava rules: which sources may be sent, and how each Apple workout type is written in a FIT file.
struct StravaRules: Sendable {
    struct Sources: Decodable, Sendable {
        struct Prefixes: Decodable, Sendable { var bundlePrefixes: [String] }
        struct Manual: Decodable, Sendable { var bundleExact: [String]; var metadataTrue: [String] }
        var stravaOrigin: Prefixes
        var manualEntry: Manual
        var appleNative: Prefixes
        var unknownApplePrefix: String
    }

    struct Sport: Decodable, Equatable, Sendable {
        var sport: Int
        var subSport: Int
        var indoorSubSport: Int
    }

    struct Sports: Decodable, Sendable {
        var unsupported: [String]
        var unsupportedIndoor: [String]
        var sports: [String: Sport]
    }

    var sources: Sources
    var sports: Sports

    private struct SourcesFile: Decodable { var rules: Sources }

    /// The rules bundled with the app (shared/strava-sources.json and shared/strava-sports.json).
    static let bundled: StravaRules = {
        func data(_ name: String) -> Data {
            guard let url = Bundle.main.url(forResource: name, withExtension: "json"), let data = try? Data(contentsOf: url) else {
                fatalError("\(name).json is missing from the app bundle")
            }
            return data
        }
        do {
            return try decode(sources: data("strava-sources"), sports: data("strava-sports"))
        } catch {
            fatalError("The Strava rules could not be read: \(error)")
        }
    }()

    static func decode(sources: Data, sports: Data) throws -> StravaRules {
        StravaRules(sources: try JSONDecoder().decode(SourcesFile.self, from: sources).rules, sports: try JSONDecoder().decode(Sports.self, from: sports))
    }

    /// HealthKit metadata values count as "yes" the way the server reads them (true, 1, "1", "true").
    static func truthy(_ value: Any?) -> Bool {
        switch value {
        case let b as Bool: return b
        case let n as NSNumber: return n.doubleValue == 1
        case let s as String: return s == "1" || s == "true"
        default: return false
        }
    }

    func classify(bundleId: String?, metadata: [String: Any]?) -> StravaSourceClass {
        let id = bundleId ?? ""
        let md = metadata ?? [:]
        if !id.isEmpty, sources.stravaOrigin.bundlePrefixes.contains(where: { id.hasPrefix($0) }) { return .stravaOrigin }
        if sources.manualEntry.bundleExact.contains(id) || sources.manualEntry.metadataTrue.contains(where: { Self.truthy(md[$0]) }) { return .manualEntry }
        if id.isEmpty { return .unknown }
        if sources.appleNative.bundlePrefixes.contains(where: { id.hasPrefix($0) }) { return .appleNative }
        if id.hasPrefix(sources.unknownApplePrefix) { return .unknown }
        return .thirdParty
    }

    /// FIT sport and sub-sport for an Apple workout name (`WorkoutNames`), or nil when the pilot cannot send it.
    func fitSport(actName: String, indoor: Bool) -> (sport: Int, subSport: Int)? {
        if sports.unsupported.contains(actName) || (indoor && sports.unsupportedIndoor.contains(actName)) { return nil }
        guard let s = sports.sports[actName] else { return (0, 0) }
        return (s.sport, indoor ? s.indoorSubSport : s.subSport)
    }
}
