# Google Antigravity plan (OAuth support, plugin bundle, and Marketplace draft)

**Status:** Built behind `ANTIGRAVITY_ENABLED=false` (16 Dec 2026; not submitted to the Marketplace).
**Pattern:** Extends KROK's existing OAuth 2.0 + PKCE + Dynamic Client Registration (`firebase/functions/src/auth/oauth.ts`) and `AIProvider` / `SetupSheet` disconnect flow, paired with a standalone Antigravity plugin package under `plugins/antigravity/krok/`.

## Technical approach
- **Official Antigravity OAuth callbacks (`firebase/functions/src/auth/oauth.ts`):**
  - Allowlist Antigravity's two official Google-owned redirect URIs in `callbackProvider()`:
    - Local surfaces (Antigravity App, CLI, IDE): `https://antigravity.google/oauth-callback` (strictly public PKCE, `token_endpoint_auth_method: 'none'`).
    - Remote Agents (`antigravity.google.com`): `https://antigravity.google.com/oauth/callback` (supports public PKCE `'none'`, and also accepts confidential PKCE `client_secret_basic` / `client_secret_post` only when all registered callbacks use the Remote Agents URL, matching Google's documented Marketplace/Remote Agents behavior).
  - Require S256 PKCE for all clients and allow Antigravity clients (like Gemini) to omit RFC 8707 `resource` on `/authorize` and `/token` (while rejecting any mismatched `resource`, and still binding every issued token to `https://krok-1d60a.firebaseapp.com/mcp`).
- **Rollout feature flag & tester gate (`ANTIGRAVITY_ENABLED`, `ANTIGRAVITY_TESTERS`):**
  - `ANTIGRAVITY_ENABLED` defaults to `false` in `firebase/functions/src/index.ts` and `scripts/tasks/deploy.sh`.
  - While `false`, `finishConsent` allows only reviewer accounts (`krok-reviewer-*`) and accounts in `ANTIGRAVITY_TESTERS` (`be6b008f` by default) to approve an Antigravity connection, refusing ordinary accounts cleanly without burning the pending request or storing a grant.
  - Note: dynamic client registration (`/register`) and `/authorize` stay open so `agy` / Marketplace validation probes do not stall before login, while actual health-data authorization stays gated until legal wording is approved and `ANTIGRAVITY_ENABLED=true` is switched on by the owner.
- **Consent screen & analytics (`web/connect.ts`, `firebase/functions/src/analytics/contract.ts`):**
  - Label `antigravity` as `Antigravity` on `https://krok-1d60a.firebaseapp.com/connect`.
  - Include `'antigravity'` in `PROVIDERS` (`config.ts`) and `ASSISTANTS` (`analytics/contract.ts`) so connection state, disconnect, and funnel events work identically to Claude, ChatGPT, and Gemini.
- **Antigravity plugin package (`plugins/antigravity/krok/`):**
  - `plugin.json` conforming to `https://antigravity.google/schemas/v1/plugin.json` (`name: "krok"`, `displayName: "KROK"`, `version: "1.0.0"` matching `McpServer`, `logo: "assets/logo.png"`, 3 starter prompts, `2ndOp Inc` author, `https://krok-1d60a.web.app/setup` homepage).
  - `mcp_config.json` pointing to `https://krok-1d60a.firebaseapp.com/mcp` with zero embedded credentials or `variables` (browser OAuth triggers automatically via DCR).
  - `assets/logo.png` copied from `firebase/hosting/icon.png` (1024×1024 PNG).
  - `README.md` with pre-install Marketplace documentation (capabilities, iPhone prerequisites, OAuth steps, privacy/safety notes, links).
  - No lifecycle hooks, rules, custom agents, or sidecars.

## Data correctness
- Uses KROK's canonical remote MCP endpoint (`https://krok-1d60a.firebaseapp.com/mcp`) and existing 21 read-only OAuth tools (Watch write tools remain gated behind `WATCH_WORKOUTS_ENABLED=false`).
- Zero changes to Apple Health sync, Parquet storage, deduplication, source labeling, or tool responses.
- Disconnecting Antigravity in the iPhone app increments `oauthEpochs.antigravity` and removes `connections.antigravity`, immediately blocking existing access and refresh tokens.

## User experience & design
- **Home and unconnected Connections stay untouched:** Everyday iPhone users do not see Antigravity cluttering Home or the AI assistants setup list.
- **Connected-only visibility in Connections:** Once a user authorizes Antigravity over OAuth, `status.setUp.antigravity` becomes `true`, and `ConnectionsView` renders an `Antigravity` row at the top of **AI assistants** (with an `"A"` letter tile until brand rules are checked, and `"On"` green dot).
- **Disconnect & Ask support:** Tapping the connected row opens KROK's existing `SetupSheet` connected state with **Disconnect Antigravity** (`disconnect` action) and example prompts; `AskHero` and workout reminders also recognize Antigravity when connected.

## User value and growth impact
Lets developers and Knowledge Work users connect their synced Apple Health workouts, recovery, and training load directly inside Google Antigravity (desktop, CLI, IDE, and Remote Agents) via `agy plugin install` from GitHub immediately for testers, and prepares KROK for official Antigravity Marketplace listing once the owner submits.

## Ship readiness
- **Draft legal text:** Prepared in `docs/legal/PRIVACY_POLICY.md`, `docs/legal/TERMS_OF_SERVICE.md`, and `docs/legal/DPIA.md` (marked draft; live `firebase/hosting/privacy.html`, `terms.html`, and `setup.html` stay untouched until owner approval).
- **Marketplace submission copy:** Prepared in `docs/submission/ANTIGRAVITY_MARKETPLACE_DRAFT.md` (nothing submitted per `AGENTS.md` red lines).
- **Automated checks:** Unit tests cover `callbackProvider`, `KrokOAuth` public/confidential registration, `resource` omission, `ANTIGRAVITY_ENABLED` gating, token revocation, `ANTIGRAVITY_MARKETPLACE_DRAFT` & plugin manifest/README validation, `app-actions.test.ts`, `deploy-params.test.ts`, `firestore.test.ts`, Playwright consent browser flow (`consent.spec.ts`), and iOS unit + UI screenshot tests (`ConnectionsTests`, `ScreenshotUITests.testAntigravityConnected`).
- **Pre-launch owner steps:** Recorded in `docs/integrations/LAUNCH_CHECKLIST.md` (`agy plugin validate --strict`, legal text approval, TestFlight + Antigravity real-account check, enabling `ANTIGRAVITY_ENABLED=true`, and submitting the Marketplace form).
