# Grok plan (custom remote connector over OAuth 2.0 + PKCE)

**Status:** Built behind `GROK_ENABLED=false` (17 Dec 2026; awaiting real-account verification, SpaceXSI sensitive-health-data review, and legal approval before launch).
**Pattern:** Reuses the connected-only AI/MCP connector pattern (Antigravity, Muse, Perplexity): OAuth 2.0 + S256 PKCE + Dynamic Client Registration in `firebase/functions/src/auth/oauth.ts`, feature flag + reviewer exception in `index.ts`, and `AIProvider.connectedOnly` + `SetupSheet` disconnect in iOS without changing Home's 3-button layout.

## Technical approach
- **Official Grok OAuth callbacks (`firebase/functions/src/auth/oauth.ts`):**
  - Allowlist Grok's three verified HTTPS callback URLs (no query, fragment, or userinfo → `'grok'`):
    - `https://grok.com/connectors-oauth-exchange-code/`
    - `https://grok.com/connectors-oauth-exchange-code`
    - `https://www.cursor.com/bot/mcp/oauth/callback` (Grok Bot / web-based bot bridge)
  - Explicitly reject `cursor://` custom URI schemes and mixed-provider callback arrays.
- **Public & confidential PKCE registration, optional `resource`:**
  - `register()` allows `none`, `client_secret_basic`, and `client_secret_post` for `'grok'` while requiring S256 PKCE on `/authorize`.
  - Allow omitted RFC 8707 `resource` in `audience()` via `OPTIONAL_RESOURCE_PROVIDERS` (rejecting any mismatched `resource`, and binding issued tokens to `https://krok-1d60a.firebaseapp.com/mcp`).
- **Feature flag & gating (`GROK_ENABLED`, `GROK_TESTERS`):**
  - `GROK_ENABLED` defaults to `false` in `firebase/functions/src/index.ts` and `scripts/tasks/deploy.sh`.
  - While `false`, `finishConsent()` admits only `GROK_TESTERS` (`be6b008f`) and directory reviewer accounts (`isReviewerUid(uid)`), returning `"Grok access is currently limited to test accounts."` for ordinary accounts without consuming the pending request.
- **Consent label & analytics (`web/connect.ts`, `config.ts`, `analytics/contract.ts`):**
  - Add `'grok'` to `PROVIDERS` and `ASSISTANTS`, and map `grok: 'Grok'` in `web/connect.ts` so the consent screen shows `Connect KROK to Grok` and `Allow Grok to read your data?`.

## Data correctness
- Exposes KROK's existing canonical read-only MCP endpoint and 21 read-only health tools (Watch write tools remain gated behind `WATCH_WORKOUTS_ENABLED=false`).
- Zero changes to Apple Health syncing, Parquet storage, deduplication, or source labeling.
- Disconnecting **Grok** in iOS increments `oauthEpochs.grok` and deletes `connections.grok`, immediately blocking all Grok access and refresh tokens.

## User experience & design
- **Home layout unchanged:** `AIProvider.all` stays `[.chatgpt, .claude, .gemini]` — Home keeps its 3-button layout.
- **Connected-only row in Connections:** `AIProvider.grok` (`AIProvider.connectedOnly`) stays hidden until authorized, then appears under **Connections → AI assistants** with a `"G"` letter tile (until brand guidelines are checked), green `"On"` indicator, starter prompts, and **Disconnect Grok**.

## Legal, privacy & terms (`SpaceX Super Intelligence`)
- Grok is operated by **SpaceX Super Intelligence** (`https://spacexsi.com/legal/privacy-policy`, EU/UK addendum `https://spacexsi.com/legal/europe-privacy-policy-addendum`, `https://spacexsi.com/legal/terms-of-service`).
- SpaceX Super Intelligence's Privacy Policy §2 explicitly notes that SpaceXSI does not aim to collect sensitive personal information (specifically mentioning health) and asks users not to provide sensitive personal information; users must also review SpaceXSI's **Privacy Mode** and training opt-out controls before sending training or health context to Grok.
- Draft wording added to `docs/legal/PRIVACY_POLICY.md` (all four assistant lists), `TERMS_OF_SERVICE.md`, and `DPIA.md` awaiting owner legal review and explicit approval before flipping `GROK_ENABLED=true`.

## Ship readiness & verification
- Unit tests (`oauth.test.ts`), HTTP tests (`oauth-http.test.ts`), Playwright consent browser test (`consent.spec.ts`), analytics contract (`app-actions.test.ts`), deploy params (`deploy-params.test.ts`), Firestore integration (`firestore.test.ts`), and iOS unit + UI screenshot tests (`ConnectionsTests`, `ScreenshotUITests.testGrokConnected`).
- Pre-launch steps appended to `docs/integrations/LAUNCH_CHECKLIST.md`.
