# Muse plan (Meta Muse OAuth connector & iOS disconnect)

**Status:** Built behind `MUSE_ENABLED=false` (PR #287, 17 Dec 2026; awaiting post-deploy reviewer re-test on `platform.muse.ai` and legal approval before launch).
**Pattern:** Copies the established connected-only AI/MCP connector pattern introduced for Google Antigravity in PR #284 (OAuth 2.0 + PKCE + DCR in `firebase/functions/src/auth/oauth.ts`, feature flag + reviewer exception in `index.ts`, and `AIProvider.connectedOnly` + `SetupSheet` disconnect in iOS without altering Home's 3-button layout).

## Technical approach
- **Verified Muse OAuth callbacks (`firebase/functions/src/auth/oauth.ts`):**
  - From production `oauth-diag` logs (17 Dec 2026), Muse's reviewer registration failed `POST /register` because its redirect URIs were rejected by `callbackProvider()`.
  - Allowlist Muse's two verified HTTPS callbacks (exact origin + pathname, no query/fragment/credentials → `'muse'`):
    - `https://platform.muse.ai/oauth/credential-test/callback` (Muse directory credential test)
    - `https://muse.ai/api/hatch/oauth/callback` (Muse production runtime callback)
  - Note: community references sometimes mention legacy routes (`muse.ai/connect/oauth-callback`, `agent.meta.ai/api/hatch/oauth/callback`); KROK strictly allowlists only the two verified callbacks above unless another official callback is observed in logs or documentation.
- **Public PKCE, omitted `resource`, and 2-hour access tokens:**
  - `register()` keeps `'muse'` strictly public PKCE (`token_endpoint_auth_method: 'none'`), matching Muse's DCR metadata (`authorization_code` + `refresh_token`, `response_type: 'code'`, scopes `health:daily:read health:routes:read health:workouts:read offline_access`).
  - Muse omits the RFC 8707 `resource` parameter, so `audience()` allows omitted `resource` for `'muse'` via a shared `OPTIONAL_RESOURCE_PROVIDERS` set (matching `'gemini'` and `'antigravity'`), while rejecting any mismatched `resource` value and binding issued tokens to `https://krok-1d60a.firebaseapp.com/mcp`.
  - Muse requires access tokens lasting at least 1 hour even with refresh tokens (`platform.muse.ai` credential test failure, 17 Dec 2026); `mintTokenPair()` uses `MUSE_ACCESS_MS = 2 * 60 * 60_000` (`expires_in: 7200`, clamped to `grant.expires`) when `grant.provider === 'muse'`, leaving all other providers at 15 minutes (`ACCESS_MS`) while keeping immediate revocation via `oauthEpochs.muse` / `activeGrant`.
- **Feature flag, testers, and directory reviewer continuity (`MUSE_ENABLED`, `MUSE_TESTERS`):**
  - `MUSE_ENABLED` defaults to `false` in `firebase/functions/src/index.ts` and `scripts/tasks/deploy.sh`.
  - While `false`, `finishConsent()` allows only `MUSE_TESTERS` (`be6b008f`) and directory reviewer accounts (`isReviewerUid(uid)`, covering `krok-reviewer-directory` / `directory-reviewer@krok.invalid`) so Meta's reviewer test on `platform.muse.ai` can succeed immediately after server deploy without opening Muse to general users before legal approval.
  - Generalize `finishConsent()`'s gate error using `PROVIDER_DISPLAY_NAME` so blocked users see `"Muse access is currently limited to test accounts."` instead of an Antigravity-branded message.
- **Web consent & analytics (`web/connect.ts`, `firebase/functions/src/config.ts`, `analytics/contract.ts`):**
  - Add `'muse'` to `PROVIDERS` (`config.ts`) and `ASSISTANTS` (`analytics/contract.ts`), and map `muse: 'Muse'` in `web/connect.ts` so KROK's consent page shows `Connect KROK to Muse` and `Allow Muse to read your data?`.

## Data correctness
- Exposes KROK's existing canonical read-only MCP endpoint and 21 read-only health tools (Watch write tools remain gated behind `WATCH_WORKOUTS_ENABLED=false`).
- Zero changes to Apple Health reading, Parquet storage, deduplication, or source labeling.
- Disconnecting **Muse** in the iPhone app increments `oauthEpochs.muse` and removes `connections.muse`, immediately invalidating all Muse access and refresh tokens.

## User experience & design
- **Home layout unchanged:** `AIProvider.all` stays `[.chatgpt, .claude, .gemini]` — Home's 3-button layout is untouched.
- **Connected-only row in Connections:** `AIProvider.muse` lives in `AIProvider.connectedOnly`, remaining hidden for unconnected users and appearing at the top of **Connections → AI assistants** once authorized (`"M"` letter tile until Meta brand rules are checked, green `"On"` status, tap to view details or **Disconnect Muse**, plus `AskHero` / workout reminder support when connected).

## Legal, provider terms & Meta connector rules
- **Privacy & AI training:** Meta's Muse Privacy Policy (`https://muse.ai/privacy`; EU: `https://muse.ai/privacy-eu`) states that AI model training is **on by default** and can be turned off in Muse `Settings → Data controls → Help improve our AI models`, and data retrieved from connectors can persist in Muse conversation history or memories (`MEMORY.md`) after disconnecting KROK. Data may be processed in the United States.
- **Muse Connector Guidelines (`https://platform.muse.ai/docs`):** Require read-only access (met — KROK's Muse connection is read-only), honest tool descriptions, zero secrets/health data in logs or URLs, and retaining the active directory reviewer test account (`krok-reviewer-directory`, never delete/modify).
- Draft wording added to `docs/legal/PRIVACY_POLICY.md` (including the 2-hour Muse access token exception), `TERMS_OF_SERVICE.md`, and `DPIA.md` awaiting owner approval before flipping `MUSE_ENABLED=true`.

## Ship readiness & verification
- **Unit & HTTP tests:** `oauth.test.ts` and `oauth-http.test.ts` verify exact Muse callbacks, public-only PKCE enforcement, optional `resource` + mismatched `resource` rejection, Muse reviewer-test DCR payload (`health:daily:read health:routes:read health:workouts:read offline_access`), `MUSE_ENABLED` gating, 2-hour access token TTL / refresh / clamping / non-Muse 15-minute parity, and `oauthEpochs.muse` disconnect revocation.
- **Contract & integration tests:** `app-actions.test.ts`, `deploy-params.test.ts`, and `firestore.test.ts` cover `'muse'` across iOS/server analytics contracts, deploy params, and `getStatus`.
- **Browser test (`consent.spec.ts`):** Verifies Muse consent branding (`Connect KROK to Muse`, `Allow Muse to read your data?`) and redirect with `code` + `state`.
- **iOS tests (`ConnectionsTests`, `ScreenshotUITests.testMuseConnected`):** Verifies Muse is excluded from Home (`AIProvider.all`), included in `AIProvider.known`, visible in Connections with disconnect sheet when connected, and hidden when unconnected.
- **Pre-launch steps:** Listed in `docs/integrations/LAUNCH_CHECKLIST.md` (tap **Sign in again** on `platform.muse.ai` after deploy, verify real Muse account + iPhone disconnect, approve legal wording, flip `MUSE_ENABLED=true`).
