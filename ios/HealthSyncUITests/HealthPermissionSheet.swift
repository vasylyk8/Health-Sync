import XCTest

/// Taps through Apple's Health permission sheet in the simulator (bench and daily-check runs only). The sheet's wording
/// and where it is hosted change between iOS versions, so this matches by the start of the label, in the app and in
/// SpringBoard, and on buttons, cells and texts.
enum HealthPermissionSheet {
    /// In the order the sheet asks for them. "Don't Allow" never matches: labels must start with these words.
    static let steps = ["Turn On All", "Allow All", "Allow", "Done"]

    /// Taps at most one step; returns 1 if it tapped, else 0. Stops after 6 taps, like before.
    static func tapNextStep(hosts: [XCUIApplication], tag: String, stepsSoFar: Int) -> Int {
        guard stepsSoFar < 6 else { return 0 }
        for host in hosts {
            for name in steps {
                let match = NSPredicate(format: "label BEGINSWITH[c] %@", name)
                // Only "Turn On All" may be a cell or text; other texts (the sheet's own "Allow … to access" title) never count.
                let queries = name == "Turn On All" ? [host.buttons, host.cells, host.switches, host.staticTexts] : [host.buttons]
                for query in queries {
                    let element = query.matching(match).firstMatch
                    if element.exists && element.isHittable {
                        // Read what it is before tapping: the tapped row or button is gone afterwards, and reading
                        // a vanished element fails the test.
                        let what = "\(element.elementType.rawValue) '\(element.label)'"
                        element.tap()
                        print("\(tag) tapped \(what)")
                        return 1
                    }
                }
            }
        }
        return 0
    }

    /// Labels of what can be tapped or read on screen, for the log.
    static func describe(hosts: [XCUIApplication]) -> String {
        hosts.enumerated().map { index, host in
            let buttons = host.buttons.allElementsBoundByIndex.prefix(30).map(\.label).filter { !$0.isEmpty }
            let texts = host.staticTexts.allElementsBoundByIndex.prefix(30).map(\.label).filter { !$0.isEmpty }.map { String($0.prefix(60)).replacingOccurrences(of: "\n", with: " / ") }
            return "[\(index == 0 ? "app" : "host \(index)")] buttons: \(buttons.joined(separator: ", ")) | texts: \(texts.joined(separator: ", "))"
        }.joined(separator: " ")
    }
}
