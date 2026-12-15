import SwiftUI
import UIKit

/// Design tokens: a neutral grey ramp (no accent colour), a short type scale, two font weights.
/// Values come from the approved design. The app is light only (Info.plist UIUserInterfaceStyle = Light).
enum Theme {
    // MARK: Colour

    /// Screen background.
    static let background = rgb(0xFFFFFF)
    /// Text and filled buttons.
    static let ink = rgb(0x3A3A3C)
    /// Text on an ink-filled button.
    static let onInk = background
    /// Fill of the main buttons: the same black as Apple's own sign-in button, which may not be recoloured.
    static let buttonFill = rgb(0x000000)
    /// Text on a main button (white on black), like Apple's button.
    static let buttonText = rgb(0xFFFFFF)
    /// Secondary text (5:1 or better on the background).
    static let muted = rgb(0x6E6E73)
    /// Cards, secondary buttons and chips.
    static let surface = rgb(0xF4F4F5)
    /// Unfilled step segments, spinner rings and other quiet strokes.
    static let track = rgb(0xD8D8DC)

    /// Tint for system controls (menus, links, progress views).
    static let accent = ink
    /// Kept for existing call sites.
    static let mutedText = muted

    /// Set at build time from the deployed site (Info.plist key PrivacyPolicyURL).
    static let privacyURL: URL = (Bundle.main.object(forInfoDictionaryKey: "PrivacyPolicyURL") as? String).flatMap(URL.init(string:))
        ?? URL(string: "https://krok-1d60a.web.app/privacy")!
    static var supportURL: URL { privacyURL.deletingLastPathComponent().appendingPathComponent("support") }

    /// The public MCP endpoint people paste into an assistant when they sign in with Apple.
    static let mcpURL: URL = (Bundle.main.object(forInfoDictionaryKey: "MCPServerURL") as? String).flatMap(URL.init(string:))
        ?? URL(string: "https://krok-1d60a.firebaseapp.com/mcp")!

    // MARK: Metrics

    /// Side margin of every screen.
    static let margin: CGFloat = 24
    /// Height of a full-width pill button.
    static let pillHeight: CGFloat = 56
    /// Corner radius shared by the main buttons and Apple's sign-in button.
    static let buttonRadius: CGFloat = 14
    /// Corner radius of the sheet.
    static let sheetRadius: CGFloat = 38

    /// True in debug and TestFlight builds, false in the App Store release (its receipt is not a sandbox receipt).
    static let isInternalBuild: Bool = {
        #if DEBUG
        return true
        #else
        return Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt"
        #endif
    }()

    private static func rgb(_ hex: UInt32) -> Color {
        Color(UIColor(hex: hex))
    }
}

private extension UIColor {
    convenience init(hex: UInt32) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: 1)
    }
}

// MARK: Type scale

/// A system font at a fixed design size that still follows the user's text size setting.
private struct ScaledSystemFont: ViewModifier {
    @ScaledMetric private var size: CGFloat
    private let weight: Font.Weight

    init(size: CGFloat, weight: Font.Weight, style: Font.TextStyle) {
        _size = ScaledMetric(wrappedValue: size, relativeTo: style)
        self.weight = weight
    }

    func body(content: Content) -> some View {
        content.font(.system(size: size, weight: weight))
    }
}

/// KROK's text styles (owner, 14 Dec 2026: "consistent, not fragmented"). Every screen uses only these, in regular or
/// semibold, in Theme.ink or Theme.muted (orange or red only for a warning). Exceptions are artwork: the Welcome tagline
/// (displayText) and the big numbers on the medal and metric.
///   promptText   34  the Home prompt only
///   titleText    28  screen and sheet titles
///   bodyText     17  names, body text; semibold for buttons
///   smallText    15  values on the right of a row, explanations, small buttons
///   captionText  13  status line, the grey line under a row, section labels (capitals, semibold)
extension View {
    /// 13 pt: the status line, the grey line under a row, section labels.
    func captionText(_ weight: Font.Weight = .regular) -> some View {
        modifier(ScaledSystemFont(size: 13, weight: weight, style: .footnote))
    }

    /// 15 pt: values on the right of a row, explanations, small buttons.
    func smallText(_ weight: Font.Weight = .regular) -> some View {
        modifier(ScaledSystemFont(size: 15, weight: weight, style: .subheadline))
    }

    /// 17 pt: names and body text; semibold for buttons.
    func bodyText(_ weight: Font.Weight = .regular) -> some View {
        modifier(ScaledSystemFont(size: 17, weight: weight, style: .body))
    }

    /// 34 pt semibold: the Home prompt only (owner, 15 Dec 2026: bigger, the hero of Home).
    func promptText() -> some View {
        modifier(ScaledSystemFont(size: 34, weight: .semibold, style: .largeTitle))
    }

    /// 28 pt semibold: screen and sheet titles.
    func titleText() -> some View {
        modifier(ScaledSystemFont(size: 28, weight: .semibold, style: .title))
    }

    /// 44 pt: the Welcome tagline only.
    func displayText() -> some View {
        modifier(ScaledSystemFont(size: 44, weight: .semibold, style: .largeTitle))
    }

    /// A section label: small capitals in grey ("AI ASSISTANTS", "TRY ASKING").
    func sectionLabel() -> some View {
        captionText(.semibold).textCase(.uppercase).tracking(0.3).foregroundStyle(Theme.muted).accessibilityAddTraits(.isHeader)
    }
}
