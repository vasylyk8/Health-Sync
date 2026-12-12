import UIKit
import XCTest

/// Taps through Apple's Health permission sheet in the simulator (bench and daily-check runs only). The sheet's wording
/// and where it is hosted change between iOS versions, so this matches by the start of the label, in the app and in
/// SpringBoard, and on buttons, cells and texts.
enum HealthPermissionSheet {
    /// System processes that have hosted the Health permission sheet on some iOS versions (harmless if not running).
    static let systemHosts = ["com.apple.HealthPrivacyService", "com.apple.Health"].map { XCUIApplication(bundleIdentifier: $0) }

    /// In the order the sheet asks for them. "Don't Allow" never matches: labels must start with these words.
    /// iOS 26 says "Turn On All", then "Allow". iOS 27 says "Select All 90 Topics" (a text in a tappable row), then
    /// "Continue" below the list of topics, then asks how much data to share: "All Recorded Data and Future Data"
    /// (KROK needs the full history) or the past 30 days; its Allow stays greyed out until one is picked.
    static let steps = ["Turn On All", "Select All", "All Recorded Data", "Allow All", "Allow", "Continue", "Done"]
    /// Steps that toggle or pick a choice (tapping twice could undo them) are tapped once per page.
    private static let once: Set<String> = ["Turn On All", "Select All", "All Recorded Data"]
    nonisolated(unsafe) private static var tappedOnce: Set<String> = []
    /// iOS 27 shows its Allow button only after the long list of topics: scroll down to it, at most this many times.
    private static let maxScrolls = 25
    nonisolated(unsafe) private static var scrolls = 0
    /// Set once a confirm button (Allow, Done) was tapped: the sheet is gone, so no more scrolling.
    nonisolated(unsafe) private static var confirmed = false

    /// How many times the screen was printed after a confirm button stayed on screen.
    nonisolated(unsafe) private static var stuckDumps = 0

    /// Taps at most one step; returns 1 if it tapped, else 0. Stops after 16 taps.
    static func tapNextStep(hosts: [XCUIApplication], tag: String, stepsSoFar: Int) -> Int {
        guard stepsSoFar < 16 else { return 0 }
        // Querying an app that is not running fails the test, so skip system hosts that are not up.
        for host in hosts where host.state != .notRunning && host.state != .unknown {
            for name in steps where !tappedOnce.contains(name) {
                let match = NSPredicate(format: "label BEGINSWITH[c] %@", name)
                // Only the toggles may be a cell or text; other texts (the sheet's "Allow … to access" title) never count.
                let queries = once.contains(name) ? [host.buttons, host.cells, host.switches, host.staticTexts] : [host.buttons]
                for query in queries {
                    let element = query.matching(match).firstMatch
                    guard element.exists else { continue }
                    // The confirm button can sit below the fold of the sheet: scroll to it once.
                    if !element.isHittable && !once.contains(name) { host.swipeUp() }
                    // A greyed-out confirm button (nothing selected on this page yet) does nothing when tapped.
                    guard element.exists, once.contains(name) || element.isEnabled else { continue }
                    // iOS 27 sometimes reports its "Select All" row as not hittable although it is on screen: then tap
                    // the middle of it, but only when it lies inside the screen.
                    let hittable = element.isHittable
                    guard hittable || onScreen(element, in: host) else { continue }
                    // Read what it is before tapping: the tapped row or button is gone afterwards, and reading
                    // a vanished element fails the test.
                    let what = "\(element.elementType.rawValue) '\(element.label)'" + (hittable ? "" : " by position")
                    if hittable {
                        element.tap()
                    } else {
                        element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                    }
                    if once.contains(name) {
                        tappedOnce.insert(name)
                    } else if name == "Continue" {
                        // A next page may follow, with its own toggles and confirm button.
                        tappedOnce = []
                        scrolls = 0
                    } else {
                        confirmed = true
                    }
                    print("\(tag) tapped \(what)")
                    // A confirm button that is still there a few seconds later did not work: show what is on screen.
                    if !once.contains(name), !element.waitForNonExistence(timeout: 3), stuckDumps < 3 {
                        stuckDumps += 1
                        print("\(tag) still on screen after tapping \(name): " + describe(hosts: hosts))
                    }
                    return 1
                }
            }
        }
        // Everything was selected but no confirm button is on screen yet: scroll the sheet down one page.
        if !tappedOnce.isEmpty, !confirmed, scrolls < maxScrolls, let host = hosts.first, host.state == .runningForeground {
            scrolls += 1
            host.swipeUp(velocity: .fast)
            if scrolls == 1 || scrolls % 5 == 0 { print("\(tag) scrolled the Health sheet (\(scrolls))") }
        }
        return 0
    }

    /// Whether the element's middle is inside the app's window (so a tap there lands on it, not off screen).
    private static func onScreen(_ element: XCUIElement, in host: XCUIApplication) -> Bool {
        let frame = element.frame
        let screen = host.windows.firstMatch.exists ? host.windows.firstMatch.frame : host.frame
        return !frame.isEmpty && screen.contains(CGPoint(x: frame.midX, y: frame.midY))
    }

    /// Labels of what can be tapped or read on screen, plus a small screenshot (base64 JPEG), on one line for the log.
    static func describe(hosts: [XCUIApplication]) -> String {
        // Works on a snapshot: reading live elements one by one fails the test when the sheet changes mid-way.
        let parts = hosts.enumerated().map { index, host -> String in
            let state = host.state.rawValue
            guard host.state != .notRunning && host.state != .unknown else { return "[host \(index) state \(state)]" }
            guard let root = try? host.snapshot() else { return "[host \(index) state \(state) no snapshot]" }
            var buttons: [String] = [], texts: [String] = [], others: [String] = []
            func walk(_ node: XCUIElementSnapshot) {
                let label = String(node.label.prefix(60)).replacingOccurrences(of: "\n", with: " / ")
                switch node.elementType {
                case .button where !label.isEmpty: buttons.append(node.isEnabled ? label : label + " (off)")
                case .staticText where !label.isEmpty: texts.append(label)
                case .cell, .switch: if !label.isEmpty { others.append("\(node.elementType.rawValue):\(label)") }
                default: break
                }
                node.children.forEach(walk)
            }
            walk(root)
            return "[host \(index) state \(state)] buttons: \(buttons.prefix(30).joined(separator: ", ")) | texts: \(texts.prefix(30).joined(separator: ", ")) | others: \(others.prefix(30).joined(separator: ", "))"
        }
        let image = XCUIScreen.main.screenshot().image
        let scale = 260 / max(image.size.width, 1)
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        let jpeg = small.jpegData(compressionQuality: 0.4)?.base64EncodedString() ?? "-"
        return parts.joined(separator: " ") + " SHOT: " + jpeg
    }
}
