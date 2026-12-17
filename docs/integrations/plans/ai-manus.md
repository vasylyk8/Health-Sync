# Manus plan (custom remote connector over OAuth 2.0 + PKCE)

**Status:** Built behind `MANUS_ENABLED=false` (17 Dec 2026; awaiting real-account verification and legal approval before launch).
**Pattern:** Reuses the connected-only AI/MCP connector pattern (Antigravity, Muse, Perplexity, Grok): OAuth 2.0 + S256 PKCE + Dynamic Client Registration in `firebase/functions/src/auth/oauth.ts`, feature flag + reviewer exception in `index.ts`, and `AIProvider.connectedOnly` + `SetupSheet` disconnect in iOS without changing Home's 3-button layout.

## Technical approach
- **Official Manus OAuth callback (`firebase/functions/src/auth/oauth.ts`):**
  - Allowlist Manus's verified HTTPS MCP OAuth callback URL (no query, fragment, or userinfo → `'manus'`):
    - `https://manus.im/api/webhook/mcp/callback`
  - Reject HTTP, alternate subdomains/paths, query strings, fragments, and mixed-provider callback arrays.
- **Public & confidential PKCE registration, optional `resource`:**
  - `register()` allows `none`, `client_secret_basic`, and `client_secret_post` for `'manus'` while requiring S256 PKCE on `/authorize`.
  - Allow omitted RFC 8707 `resource` in `audience()` via `OPTIONAL_RESOURCE_PROVIDERS` (rejecting any mismatched `resource`, and binding issued tokens to `https://krok-1d60a.firebaseapp.com/mcp`).
- **Feature flag & gating (`MANUS_ENABLED`, `MANUS_TESTERS`):**
  - `MANUS_ENABLED` defaults to `false` in `firebase/functions/src/index.ts` and `scripts/tasks/deploy.sh`.
  - While `false`, `finishConsent()` admits only `MANUS_TESTERS` (`be6b008f`) and directory reviewer accounts (`isReviewerUid(uid)`), returning `"Manus access is currently limited to test accounts."` for ordinary accounts without consuming the pending request.
- **Consent label & analytics (`web/connect.ts`, `config.ts`, `analytics/contract.ts`):**
  - Add `'manus'` to `PROVIDERS` and `ASSISTANTS`, and map `manus: 'Manus'` in `web/connect.ts` so the consent screen shows `Connect KROK to Manus` and `Allow Manus to read your data?`.

## Data correctness
- Exposes KROK's existing canonical read-only MCP endpoint and 21 read-only health tools (Watch write tools remain gated behind `WATCH_WORKOUTS_ENABLED=false`).
- Zero changes to Apple Health syncing, Parquet storage, deduplication, or source labeling.
- Disconnecting **Manus** in iOS increments `oauthEpochs.manus` and deletes `connections.manus`, immediately blocking all Manus access and refresh tokens.

## User experience & design
- **Home layout unchanged:** `AIProvider.all` stays `[.chatgpt, .claude, .gemini]` — Home keeps its 3-button layout.
- **Connected-only row in Connections:** `AIProvider.manus` (`AIProvider.connectedOnly`) stays hidden until authorized, then appears under **Connections → AI assistants** with an `"M"` letter tile (until brand guidelines are checked), green `"On"` indicator, starter prompts, and **Disconnect Manus**.

## Legal, privacy & terms (`Manus AI`)
- Manus is operated by **Manus AI** (`https://manus.im/privacy`, `https://manus.im/terms`).
- Data fetched through custom MCP connectors may persist in Manus conversations, task files, object storage, and agent memory even after disconnecting KROK, and may be processed internationally outside the EEA/UK under Manus AI's own terms.
- Draft wording added to `docs/legal/PRIVACY_POLICY.md` (all four assistant lists), `TERMS_OF_SERVICE.md`, and `DPIA.md` awaiting owner approval before flipping `MANUS_ENABLED=true`.

## Ship readiness & verification
- Unit tests (`oauth.test.ts`), HTTP tests (`oauth-http.test.ts`), Playwright consent browser test (`consent.spec.ts`), analytics contract (`app-actions.test.ts`), deploy params (`deploy-params.test.ts`), Firestore integration (`firestore.test.ts`), and iOS unit + UI screenshot tests (`ConnectionsTests`, `ScreenshotUITests.testManusConnected`).
- Pre-launch steps appended to `docs/integrations/LAUNCH_CHECKLIST.md`.
