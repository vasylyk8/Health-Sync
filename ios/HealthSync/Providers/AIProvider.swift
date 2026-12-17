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
    /// Set when the assistant can only add KROK in a browser on a computer (Gemini): setup then shows this short link to
    /// open there instead of opening the listing on the phone.
    var computerLink: URL? = nil

    static let claude = AIProvider(
        id: "claude", name: "Claude", company: "Anthropic",
        privacyURL: URL(string: "https://www.anthropic.com/legal/privacy")!,
        pluginURL: URL(string: "https://claude.ai/directory/krok-health-fitness")!)

    static let chatgpt = AIProvider(
        id: "chatgpt", name: "ChatGPT", company: "OpenAI",
        privacyURL: URL(string: "https://openai.com/policies/privacy-policy/")!,
        pluginURL: URL(string: "https://chatgpt.com/plugins/plugin_asdk_app_6ac03feaa2808191afca23329e9721fd")!)

    /// Gemini adds custom apps only in its web app on a computer; once added, KROK also works in the Gemini phone app.
    /// The short link (/gemini on our site) opens Gemini's add-app page with KROK's address filled in.
    static let gemini = AIProvider(
        id: "gemini", name: "Gemini", company: "Google",
        privacyURL: URL(string: "https://support.google.com/gemini/answer/13594961")!,
        pluginURL: URL(string: "https://gemini.google.com/customize/connectors")!,
        computerLink: Theme.privacyURL.deletingLastPathComponent().appendingPathComponent("gemini"))

    /// Desktop/web AI agent (Google Antigravity). Shown under AI assistants in Connections only once connected, so the
    /// person can see it and disconnect it without cluttering setup for everyday iPhone users.
    static let antigravity = AIProvider(
        id: "antigravity", name: "Antigravity", company: "Google",
        privacyURL: URL(string: "https://policies.google.com/privacy")!,
        pluginURL: URL(string: "https://antigravity.google/docs/marketplace/")!)

    /// Meta Muse. Shown under AI assistants in Connections only once connected, so users can see and disconnect it
    /// without cluttering Home or Connections setup.
    static let muse = AIProvider(
        id: "muse", name: "Muse", company: "Meta",
        privacyURL: URL(string: "https://muse.ai/privacy")!,
        pluginURL: URL(string: "https://muse.ai/")!)

    /// Perplexity custom remote connector. Shown in Connections only while connected so Home stays unchanged.
    static let perplexity = AIProvider(
        id: "perplexity", name: "Perplexity", company: "Perplexity AI",
        privacyURL: URL(string: "https://www.perplexity.ai/hub/legal/privacy-notice")!,
        pluginURL: URL(string: "https://www.perplexity.ai/")!)

    /// Grok custom connector (incl. Grok Bot). Shown in Connections only while connected so Home stays unchanged.
    static let grok = AIProvider(
        id: "grok", name: "Grok", company: "SpaceX Super Intelligence",
        privacyURL: URL(string: "https://spacexsi.com/legal/privacy-policy")!,
        pluginURL: URL(string: "https://grok.com/connectors")!)

    /// Manus custom connector. Shown in Connections only while connected so Home stays unchanged.
    static let manus = AIProvider(
        id: "manus", name: "Manus", company: "Manus AI",
        privacyURL: URL(string: "https://manus.im/privacy")!,
        pluginURL: URL(string: "https://manus.im/")!)

    /// Notion Custom Agents MCP connector. Shown in Connections only while connected so Home stays unchanged.
    static let notion = AIProvider(
        id: "notion", name: "Notion", company: "Notion Labs",
        privacyURL: URL(string: "https://www.notion.com/trust/privacy-policy")!,
        pluginURL: URL(string: "https://www.notion.so/")!)

    /// Terminal, IDE, and self-hosted developer agents (connected via loopback PKCE, Cloud Agents, or device code).
    static let codex = AIProvider(
        id: "codex", name: "Codex", company: "OpenAI",
        privacyURL: URL(string: "https://openai.com/policies/privacy-policy/")!,
        pluginURL: URL(string: "https://developers.openai.com/codex/mcp")!)

    static let claudecode = AIProvider(
        id: "claudecode", name: "Claude Code", company: "Anthropic",
        privacyURL: URL(string: "https://www.anthropic.com/legal/privacy")!,
        pluginURL: URL(string: "https://code.claude.com/docs/en/mcp")!)

    static let cursor = AIProvider(
        id: "cursor", name: "Cursor", company: "Anysphere",
        privacyURL: URL(string: "https://cursor.com/privacy")!,
        pluginURL: URL(string: "https://cursor.com/docs/context/mcp")!)

    static let geminicli = AIProvider(
        id: "geminicli", name: "Gemini CLI", company: "Google",
        privacyURL: URL(string: "https://policies.google.com/privacy")!,
        pluginURL: URL(string: "https://geminicli.com/docs/tools/mcp-server/")!)

    static let openclaw = AIProvider(
        id: "openclaw", name: "OpenClaw", company: "OpenClaw",
        privacyURL: URL(string: "https://openclaw.ai/privacy")!,
        pluginURL: URL(string: "https://docs.openclaw.ai/tools/mcp")!)

    static let hermes = AIProvider(
        id: "hermes", name: "Hermes Agent", company: "Nous Research",
        privacyURL: URL(string: "https://portal.nousresearch.com/privacy")!,
        pluginURL: URL(string: "https://hermes-agent.nousresearch.com/")!)

    static let devagent = AIProvider(
        id: "devagent", name: "Developer Agent", company: "Your local or self-hosted agent",
        privacyURL: Theme.privacyURL,
        pluginURL: URL(string: "https://krok-1d60a.firebaseapp.com/setup")!)

    /// Shown in this order on Home (ChatGPT first: most people use it).
    static let all: [AIProvider] = [.chatgpt, .claude, .gemini]

    /// Assistants connected outside the iPhone app that appear in Connections only while connected.
    static let connectedOnly: [AIProvider] = [
        .antigravity, .muse, .perplexity, .grok, .manus, .notion,
        .codex, .claudecode, .cursor, .geminicli, .openclaw, .hermes, .devagent,
    ]

    /// Every assistant the server can report in `setUp`.
    static let known: [AIProvider] = all + connectedOnly
}
