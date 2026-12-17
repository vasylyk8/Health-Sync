# Notion Custom Agents plan (custom MCP connector over OAuth 2.0 + public PKCE)

**Status:** Built behind `NOTION_ENABLED=false` (17 Dec 2026; awaiting live Business/Enterprise Custom Agent verification and legal approval before launch).
**Pattern:** Reuses the connected-only AI/MCP connector pattern (Antigravity, Muse, Perplexity, Grok, Manus): OAuth 2.0 + public S256 PKCE + Dynamic Client Registration in `firebase/functions/src/auth/oauth.ts`, feature flag + reviewer exception in `index.ts`, and `AIProvider.connectedOnly` + `SetupSheet` disconnect in iOS without changing Home's 3-button layout.

## Technical approach
- **Official Notion Custom Agents OAuth callback (`firebase/functions/src/auth/oauth.ts`):**
  - Allowlist Notion's verified HTTPS Custom Agents MCP callback URL (no query, fragment, or userinfo → `'notion'`):
    - `https://app.notion.com/workflows/mcp/oauth/callback`
  - Reject HTTP, alternate hosts/paths, query strings, fragments, and mixed-provider callback arrays.
- **Public PKCE only, optional `resource`, extra authorize query parameters:**
  - `register()` permits only public PKCE (`token_endpoint_auth_method: 'none'`) for `'notion'`; confidential registration attempts (`client_secret_basic` / `client_secret_post`) are rejected.
  - Allow omitted RFC 8707 `resource` in `audience()` via `OPTIONAL_RESOURCE_PROVIDERS` (rejecting any mismatched `resource`, and binding issued tokens to `https://krok-1d60a.firebaseapp.com/mcp`).
  - `/authorize` accepts extra workspace/client query parameters (`nonce`, `prompt=consent`, `notion_user_id`) and completes consent and token exchange cleanly.
  - Preserve existing single-use refresh-token replay revocation (`oauth.ts`); add a live concurrent-refresh test item to `docs/integrations/LAUNCH_CHECKLIST.md` before launch rather than weakening replay protection.
- **Feature flag & gating (`NOTION_ENABLED`, `NOTION_TESTERS`):**
  - `NOTION_ENABLED` defaults to `false` in `firebase/functions/src/index.ts` and `scripts/tasks/deploy.sh`.
  - While `false`, `finishConsent()` admits only `NOTION_TESTERS` (`be6b008f`) and directory reviewer accounts (`isReviewerUid(uid)`), returning `"Notion access is currently limited to test accounts."` for ordinary accounts without consuming the pending request.
- **Consent label & analytics (`web/connect.ts`, `config.ts`, `analytics/contract.ts`):**
  - Add `'notion'` to `PROVIDERS` and `ASSISTANTS`, and map `notion: 'Notion'` in `web/connect.ts` so the consent screen shows `Connect KROK to Notion` and `Allow Notion to read your data?` (while scope/legal copy refers to Notion Custom Agents).

## Data correctness & shared-agent access control
- Exposes KROK's existing canonical read-only MCP endpoint and 21 read-only health tools (Watch write tools remain gated behind `WATCH_WORKOUTS_ENABLED=false`).
- Zero changes to Apple Health syncing, Parquet storage, deduplication, or source labeling.
- **Shared workspace risk:** In Notion Business/Enterprise workspaces, custom MCP tools added to a shared Custom Agent run under the creator's OAuth credentials for anyone allowed to run or interact with that agent. Users must keep any KROK-connected Custom Agent **private to themselves** and never share it inside workspace channels or with teammates.
- Disconnecting **Notion** in iOS increments `oauthEpochs.notion` and deletes `connections.notion`, immediately blocking all Notion access and refresh tokens.

## User experience & design
- **Home layout unchanged:** `AIProvider.all` stays `[.chatgpt, .claude, .gemini]` — Home keeps its 3-button layout.
- **Connected-only row in Connections:** `AIProvider.notion` (`AIProvider.connectedOnly`, compact name `"Notion"`, company `"Notion Labs"`) stays hidden until authorized, then appears under **Connections → AI assistants** with an `"N"` letter tile (until brand guidelines are checked), green `"On"` indicator, starter prompts, and **Disconnect Notion**.

## Legal, privacy & terms (`Notion Labs`)
- Notion Custom Agents are operated by **Notion Labs** (`https://www.notion.com/trust/privacy-policy`, `https://www.notion.com/help/notion-ai-security-practices`).
- Custom MCP connectors in Notion require a workspace admin to enable custom MCP integrations on Business/Enterprise plans, and responses retrieved into Notion pages, agent logs, or workspace context remain in Notion under Notion's terms after disconnecting KROK.
- Draft wording added to `docs/legal/PRIVACY_POLICY.md` (all four assistant lists), `TERMS_OF_SERVICE.md`, and `DPIA.md` awaiting owner approval before flipping `NOTION_ENABLED=true`.

## Ship readiness & verification
- Unit tests (`oauth.test.ts` including rejection of confidential DCR), HTTP tests (`oauth-http.test.ts` including extra `/authorize` params `nonce`, `prompt=consent`, `notion_user_id`), Playwright consent browser test (`consent.spec.ts`), analytics contract (`app-actions.test.ts`), deploy params (`deploy-params.test.ts`), Firestore integration (`firestore.test.ts`), and iOS unit + UI screenshot tests (`ConnectionsTests`, `ScreenshotUITests.testNotionConnected`).
- Pre-launch steps appended to `docs/integrations/LAUNCH_CHECKLIST.md`.
