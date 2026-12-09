import Foundation

/// An AI assistant the user can connect. Adding a new one = one entry in `all` (plus its id in
/// the server's PROVIDERS list).
struct AIProvider: Identifiable, Hashable {
    struct Step: Hashable {
        let title: String
        let detail: String
        /// Values to type or pick on the assistant's site, shown as chips under the step.
        let chips: [String]
    }

    let id: String
    let name: String
    let company: String
    /// The company's privacy policy, linked from the consent screen.
    let privacyURL: URL
    let setupURL: URL
    let websiteLabel: String
    /// Where the Sign in with Apple setup sends people (the page that adds a custom connector).
    let oauthURL: URL
    let oauthLabel: String
    /// A requirement or tip shown above the steps.
    let notice: String?
    let steps: [Step]
    /// The assistant's own listing of KROK. When set, setup sends people there (signed in with Apple) instead of
    /// walking them through a custom connector.
    var pluginURL: URL? = nil

    static let claude = AIProvider(
        id: "claude", name: "Claude", company: "Anthropic",
        privacyURL: URL(string: "https://www.anthropic.com/legal/privacy")!,
        setupURL: URL(string: "https://claude.ai/settings/connectors")!, websiteLabel: "claude.ai",
        oauthURL: URL(string: "https://claude.ai/new#customize/connectors")!, oauthLabel: "claude.ai",
        notice: "On Claude’s free plan you can have one custom connector. If you already have one, remove it first.",
        steps: [
            Step(title: "Copy your private link", detail: "This link lets Claude read your Health data. Keep it private.", chips: []),
            Step(title: "Open Claude’s connectors", detail: "Sign in if asked. If you don’t land on it, go to Customize, then Connectors.", chips: []),
            Step(title: "Add the connector", detail: "Tap +, then “Add custom connector”. Name it KROK, paste your link, then tap Add.", chips: ["KROK", "https://…/mcp/…"]),
        ])

    static let chatgpt = AIProvider(
        id: "chatgpt", name: "ChatGPT", company: "OpenAI",
        privacyURL: URL(string: "https://openai.com/policies/privacy-policy/")!,
        setupURL: URL(string: "https://chatgpt.com/plugins")!, websiteLabel: "chatgpt.com",
        oauthURL: URL(string: "https://chatgpt.com/plugins")!, oauthLabel: "chatgpt.com/plugins",
        notice: nil,
        steps: [],
        pluginURL: URL(string: "https://chatgpt.com/plugins/plugin_asdk_app_6ac03feaa2808191afca23329e9721fd")!)

    /// Shown in this order on Home (ChatGPT first: most people use it).
    static let all: [AIProvider] = [.chatgpt, .claude]
}
