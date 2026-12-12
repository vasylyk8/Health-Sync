import Foundation

/// An AI assistant the user can connect. Adding a new one = one entry in `all` (plus its id in
/// the server's PROVIDERS list).
struct AIProvider: Identifiable, Hashable {
    let id: String
    let name: String
    let company: String
    /// The company's privacy policy, linked from the consent screen.
    let privacyURL: URL
    /// The assistant's own listing of KROK. Setup sends people there; it finds their data through their Apple Account.
    let pluginURL: URL

    static let claude = AIProvider(
        id: "claude", name: "Claude", company: "Anthropic",
        privacyURL: URL(string: "https://www.anthropic.com/legal/privacy")!,
        pluginURL: URL(string: "https://claude.ai/directory/krok-health-fitness")!)

    static let chatgpt = AIProvider(
        id: "chatgpt", name: "ChatGPT", company: "OpenAI",
        privacyURL: URL(string: "https://openai.com/policies/privacy-policy/")!,
        pluginURL: URL(string: "https://chatgpt.com/plugins/plugin_asdk_app_6ac03feaa2808191afca23329e9721fd")!)

    /// Shown in this order on Home (ChatGPT first: most people use it).
    static let all: [AIProvider] = [.chatgpt, .claude]
}
