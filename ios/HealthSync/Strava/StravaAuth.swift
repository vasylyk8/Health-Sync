import AuthenticationServices
import UIKit
import UserNotifications

/// Strava's connect page in Apple's secure browser sheet. It ends on the server, which keeps the tokens and sends the app
/// back to `krok-strava://done?status=...`; only that status reaches the phone.
@MainActor
final class StravaAuth: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?

    /// The link the server sent the app back to. Throws CancellationError when the person closes the sheet.
    static func start(url: URL, callbackScheme: String) async throws -> URL {
        let auth = StravaAuth()
        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<URL, Error>) in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme) { callback, error in
                // Keeps the sheet's owner alive until it closes.
                _ = auth
                if let callback {
                    cont.resume(returning: callback)
                } else if let e = error as? ASWebAuthenticationSessionError, e.code == .canceledLogin {
                    cont.resume(throwing: CancellationError())
                } else {
                    cont.resume(throwing: error ?? BackendError.badResponse)
                }
            }
            session.presentationContextProvider = auth
            // Uses the Strava login already in Safari, if any.
            session.prefersEphemeralWebBrowserSession = false
            auth.session = session
            if !session.start() { cont.resume(throwing: BackendError.badResponse) }
        }
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            return scenes.compactMap(\.keyWindow).first ?? scenes.first?.windows.first ?? ASPresentationAnchor()
        }
    }
}

/// "Send Skiing workouts to Strava?" as a local notification (only when notifications are allowed; the Strava screen
/// shows the question either way).
enum StravaNotice {
    static func ask(type: String) async {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }
        let content = UNMutableNotificationContent()
        content.title = Copy.Strava.notificationTitle(type)
        content.body = Copy.Strava.notificationBody
        content.sound = .default
        content.userInfo = ["type": "strava"]
        let request = UNNotificationRequest(identifier: "strava-type-\(type)", content: content, trigger: nil)
        try? await center.add(request)
    }
}
