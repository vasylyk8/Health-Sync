# Antigravity Marketplace listing package — draft (not submitted)

> **Status (16 Dec 2026):** Prepared for owner review only. **Nothing has been submitted** to the Antigravity Marketplace (per `AGENTS.md` red lines).

---

## Plugin & endpoint details (for the partner interest form)

- **Publisher / Organization:** `2ndOp Inc`
- **Plugin ID (`name`):** `krok`
- **Display Name (`displayName`):** `KROK`
- **Version:** `1.0.0` (matches `McpServer` in `firebase/functions/src/mcp/server.ts`)
- **Suggested Shelf / Category:** `Science` or `Productivity` (note: Antigravity Marketplace currently has no dedicated Health & Fitness shelf)
- **Short Description (135 chars):**
  > Query your synced Apple Health workouts, splits, heart-rate drift, sleep, recovery, and training load from KROK (EU-hosted, read-only).
- **Plugin Location in Public Repository:**
  - Repository URL: `https://github.com/vasylyk8/Health-Sync`
  - Plugin path: `plugins/antigravity/krok`
  - Direct install URL: `https://github.com/vasylyk8/Health-Sync/tree/main/plugins/antigravity/krok`
- **Manifest & Icon:**
  - `plugins/antigravity/krok/plugin.json` (`https://antigravity.google/schemas/v1/plugin.json`)
  - `plugins/antigravity/krok/mcp_config.json`
  - `plugins/antigravity/krok/assets/logo.png` (1024×1024 PNG)
  - `plugins/antigravity/krok/README.md`
- **Homepage / Docs URL:** `https://krok-1d60a.web.app/setup`
- **Privacy Policy URL:** `https://krok-1d60a.web.app/privacy`
- **Terms of Service URL:** `https://krok-1d60a.web.app/terms`
- **Support URL / Contact Email:** `https://krok-1d60a.web.app/support` · `support@2ndopinions.ai`
- **iPhone Companion App:** `https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913`

---

## MCP & OAuth details

- **Remote MCP Endpoint:** `https://krok-1d60a.firebaseapp.com/mcp` (Streamable HTTP, POST)
- **Discovery Metadata:**
  - `https://krok-1d60a.firebaseapp.com/.well-known/oauth-protected-resource/mcp`
  - `https://krok-1d60a.firebaseapp.com/.well-known/oauth-authorization-server`
- **Authentication:** OAuth 2.0 with PKCE (`S256` required) and RFC 7591 Dynamic Client Registration (`/register`).
- **Pre-registered credentials needed?** **No.** KROK supports Dynamic Client Registration out of the box for both Antigravity surfaces:
  - Local surfaces (Antigravity App, CLI, IDE): `https://antigravity.google/oauth-callback` (public PKCE client, `token_endpoint_auth_method: "none"`)
  - Remote Agents (`antigravity.google.com`): `https://antigravity.google.com/oauth/callback` (public PKCE or confidential `client_secret_basic` / `client_secret_post`)
  - No credentials, API keys, or `variables` are stored in `mcp_config.json`.
- **Example prompts (`suggestedPrompts`):**
  1. `What were my kilometre splits and heart-rate drift in my latest run?`
  2. `Compare my sleep, HRV, and resting heart rate this week against my baseline`
  3. `Summarize my training load and workouts from the last 14 days`

---

## Security & marketplace commitments

- **No default-on, unscoped data egress:** The plugin contains zero hooks, custom agents, rules, or sidecars. The only network traffic goes to KROK's hosted MCP server when the user explicitly invokes tools after OAuth consent.
- **No override of user customizations:** No workspace rules, prompt overrides, or local instruction hooks are bundled. Server instructions apply strictly to KROK's own read-only health tools.
- **No silent host changes:** `mcp_config.json` points solely to `https://krok-1d60a.firebaseapp.com/mcp`; no local binaries or scripts are downloaded or executed.
- **Explicit consent & revocability:** Users must sign in with Apple on `https://krok-1d60a.firebaseapp.com/connect` and click **Allow access**. Every OAuth-exposed tool is read-only (`readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: false`). Users can disconnect Antigravity anytime in the KROK iPhone app (**Connections → Antigravity → Disconnect Antigravity**).
- **Privacy & safety:** EU-hosted (`europe-west1` / `eur3`), GPS routes hide the first and last 300 m by default, and KROK is not a medical device (describes recorded measurements only without diagnosis or medical advice).

---

## Validation, direct testing & submission steps (owner action)

1. **Validate locally with `agy` (on a machine with Antigravity CLI installed):**
   ```bash
   agy plugin validate --strict ./plugins/antigravity/krok
   ```
2. **Test direct installation from GitHub before Marketplace approval:**
   ```bash
   agy plugin install https://github.com/vasylyk8/Health-Sync/tree/main/plugins/antigravity/krok
   ```
3. **Submit to Google:**
   - Open the official **Antigravity Marketplace** partner interest form linked from `https://antigravity.google/docs/marketplace/`.
   - **Important:** Wait until draft legal wording is approved/published and `ANTIGRAVITY_ENABLED=true` is enabled (or confirm the synthetic reviewer account `krok-reviewer-directory` works for Google's review).
   - **Reviewer test account:** Only share `krok-reviewer-directory` credentials privately inside the form or upon direct reviewer request — never post reviewer credentials publicly.
