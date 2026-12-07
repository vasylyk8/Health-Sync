import FirebaseCore
import FirebaseCrashlytics
import Foundation

/// Crash reports only (Firebase Crashlytics; no health data). Google Analytics for Firebase is no longer used: product
/// events go to KROK's own server through the strict allowlist, so `event` records nothing.
struct FirebaseTelemetry: Telemetry {
    func event(_ name: String, _ params: [String: String]) {}

    func nonFatal(_ domain: String, code: Int) {
        Crashlytics.crashlytics().record(error: NSError(domain: domain, code: code))
    }

    func setCrashReporting(_ on: Bool) {
        guard FirebaseApp.app() != nil else { return }
        Crashlytics.crashlytics().setCrashlyticsCollectionEnabled(on)
    }
}
