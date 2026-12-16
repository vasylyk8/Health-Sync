import Foundation

/// How much of the start and end of a GPS route to trim before exporting a file, to protect home/work locations.
enum RouteTrimRadius: Int, CaseIterable, Identifiable, Sendable {
    case off = 0
    case m200 = 200
    case m500 = 500
    case m1000 = 1000

    var id: Int { rawValue }

    var label: String {
        switch self {
        case .off: return "Off"
        case .m200: return "200 m"
        case .m500: return "500 m"
        case .m1000: return "1 km"
        }
    }
}

/// Removes GPS points near the start and end of a route so exported files don't reveal a home or work address.
/// Pure function: never modifies Apple Health or the original workout.
enum RouteTrimmer {
    private static let earthRadiusMeters = 6_371_000.0

    /// Great-circle distance in metres between two WGS-84 coordinates.
    static func haversineMeters(lat1: Double, lon1: Double, lat2: Double, lon2: Double) -> Double {
        let dLat = (lat2 - lat1) * .pi / 180.0
        let dLon = (lon2 - lon1) * .pi / 180.0
        let rLat1 = lat1 * .pi / 180.0
        let rLat2 = lat2 * .pi / 180.0
        let sinLat = sin(dLat / 2.0)
        let sinLon = sin(dLon / 2.0)
        let a = sinLat * sinLat + cos(rLat1) * cos(rLat2) * sinLon * sinLon
        let c = 2.0 * atan2(sqrt(min(1.0, a)), sqrt(max(0.0, 1.0 - a)))
        return earthRadiusMeters * c
    }

    /// Returns a copy of `input` with route points within `radius` of the first and last point trimmed off.
    static func trim(_ input: FITInput, radius: RouteTrimRadius) -> FITInput {
        guard radius != .off, !input.route.isEmpty else { return input }
        let sorted = input.route.sorted { $0.t < $1.t }
        guard sorted.count >= 2 else {
            // A single-point route is within any positive radius of itself: drop it so home isn't leaked.
            var copy = input
            copy.route = []
            return copy
        }
        let threshold = Double(radius.rawValue)
        let start = sorted[0]
        let end = sorted[sorted.count - 1]

        guard let firstKept = sorted.firstIndex(where: {
            haversineMeters(lat1: start.lat, lon1: start.lon, lat2: $0.lat, lon2: $0.lon) >= threshold
        }),
        let lastKept = sorted.lastIndex(where: {
            haversineMeters(lat1: end.lat, lon1: end.lon, lat2: $0.lat, lon2: $0.lon) >= threshold
        }),
        firstKept <= lastKept else {
            var copy = input
            copy.route = []
            return copy
        }

        var copy = input
        copy.route = Array(sorted[firstKept...lastKept])
        return copy
    }
}
