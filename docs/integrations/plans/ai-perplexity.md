# Perplexity plan (custom remote connector over OAuth 2.0 + PKCE)

**Status:** Built behind `PERPLEXITY_ENABLED=false` (PR #288, 17 Dec 2026; awaiting real-account verification and legal approval before launch).
**Pattern:** Copies the established connected-only AI/MCP connector pattern (PR #284 Antigravity, PR #287 Muse): OAuth 2.0 + S256 PKCE + Dynamic Client Registration in `firebase/functions/src/auth/oauth.ts`, feature flag + reviewer exception in `index.ts`, and `AIProvider.connectedOnly` + `SetupSheet` disconnect in iOS without changing Home's 3-button layout.

## Technical approach
- **Official Perplexity OAuth callbacks (`firebase/functions/src/auth/oauth.ts`):**
  - Per Perplexity's official Remote Connectors guide (`https://www.perplexity.ai/help-center/en/articles/13915507-adding-custom-remote-connectors`, updated 12 Dec 2026), allowlist Perplexity's two exact HTTPS callback URLs (no query, fragment, or userinfo → `'perplexity'`):
    - `https://www.perplexity.ai/rest/connections/oauth_callback` (consumer Pro/Max)
    - `https://enterprise.perplexity.ai/rest/connections/oauth_callback` (Enterprise workspaces)
- **Public & confidential PKCE registration, optional `resource`:**
  - Perplexity remote connectors support Dynamic Client Registration and have historically registered either as public (`token_endpoint_auth_method: 'none'`) or confidential (`client_secret_basic` / `client_secret_post`) clients; `register()` allows all three methods for `'perplexity'` while keeping S256 PKCE mandatory on `/authorize`.
  - Allow omitted RFC 8707 `resource` in `audience()` via `OPTIONAL_RESOURCE_PROVIDERS` (rejecting any mismatched `resource`, and binding issued tokens to `https://krok-1d60a.firebaseapp.com/mcp`).
- **Feature flag & gating (`PERPLEXITY_ENABLED`, `PERPLEXITY_TESTERS`):**
  - `PERPLEXITY_ENABLED` defaults to `false` in `firebase/functions/src/index.ts` and `scripts/tasks/deploy.sh`.
  - While `false`, `finishConsent()` admits only `PERPLEXITY_TESTERS` (`be6b008f`) and directory reviewer accounts (`isReviewerUid(uid)`), returning `"Perplexity access is currently limited to test accounts."` for ordinary accounts without consuming the pending request.
- **Consent label & analytics (`web/connect.ts`, `config.ts`, `analytics/contract.ts`):**
  - Add `'perplexity'` to `PROVIDERS` and `ASSISTANTS`, and map `perplexity: 'Perplexity'` in `web/connect.ts` so the consent screen shows `Connect KROK to Perplexity` and `Allow Perplexity to read your data?`.

## Data correctness
- Exposes KROK's existing canonical read-only MCP endpoint and 21 read-only health tools (Watch write tools remain gated behind `WATCH_WORKOUTS_ENABLED=false`).
- Zero changes to Apple Health syncing, Parquet storage, deduplication, or source labeling.
- Disconnecting **Perplexity** in iOS increments `oauthEpochs.perplexity` and deletes `connections.perplexity`, immediately blocking all Perplexity access and refresh tokens.

## User experience & design
- **Home layout unchanged:** `AIProvider.all` stays `[.chatgpt, .claude, .gemini]` — Home keeps its 3-button layout.
- **Connected-only row in Connections:** `AIProvider.perplexity` (`AIProvider.connectedOnly`) stays hidden until authorized, then appears under **Connections → AI assistants** with an `"P"` letter tile (until brand guidelines are checked), green `"On"` indicator, starter prompts, and **Disconnect Perplexity**.

## Legal, privacy & terms (`Perplexity AI, Inc.`)
- Perplexity's Privacy Notice (`https://www.perplexity.ai/hub/legal/privacy-notice`, updated 23 Oct 2026) explicitly covers consumer health / health-related information, notes that consumer prompts and retrieved content may be used to train/improve AI models unless opted out or using Incognito mode (Enterprise workspaces exclude customer data from training), and discloses US processing with EU SCCs and VeraSafe as EU/UK Art. 27 representative & DPO.
- Custom remote connectors require Perplexity Pro, Max, or Enterprise (with Enterprise admin toggle enabled).
- Draft wording added to `docs/legal/PRIVACY_POLICY.md` (all four assistant lists), `TERMS_OF_SERVICE.md`, and `DPIA.md` awaiting owner approval before flipping `PERPLEXITY_ENABLED=true`.

## Ship readiness & verification
- Unit tests (`oauth.test.ts`), HTTP tests (`oauth-http.test.ts`), Playwright consent browser test (`consent.spec.ts`), analytics contract (`app-actions.test.ts`), deploy params (`deploy-params.test.ts`), Firestore integration (`firestore.test.ts`), and iOS unit + UI screenshot tests (`ConnectionsTests`, `ScreenshotUITests.testPerplexityConnected`).
- Pre-launch steps appended to `docs/integrations/LAUNCH_CHECKLIST.md`.
