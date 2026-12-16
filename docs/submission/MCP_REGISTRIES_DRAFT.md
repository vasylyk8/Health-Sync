# MCP registries listing package — draft (not submitted)

> **Status (16 Dec 2026):** Prepared for owner review only. **Nothing has been published or submitted** to any registry or directory (per `AGENTS.md` red lines).

---

## Target details (shared across all registries)

- **Publisher:** 2ndOp Inc
- **Server name / title:** KROK — Apple Health & Training MCP
- **Official Registry ID (`server.json`):** `io.github.vasylyk8/krok`
- **Remote MCP URL:** `https://krok-1d60a.firebaseapp.com/mcp` (Streamable HTTP, POST)
- **OAuth discovery:** `https://krok-1d60a.firebaseapp.com/.well-known/oauth-protected-resource/mcp` and `https://krok-1d60a.firebaseapp.com/.well-known/oauth-authorization-server`
- **OAuth flow:** OAuth 2.0 + PKCE S256 + Dynamic Client Registration (`/register`)
- **Version:** `1.0.0` (matches `McpServer` in `firebase/functions/src/mcp/server.ts`)
- **Setup / Docs URL:** `https://krok-1d60a.web.app/setup`
- **Privacy Policy URL:** `https://krok-1d60a.web.app/privacy`
- **Terms of Service URL:** `https://krok-1d60a.web.app/terms`
- **Support URL / Email:** `https://krok-1d60a.web.app/support` · `support@2ndopinions.ai`
- **Icon (1024×1024 PNG):** `https://krok-1d60a.web.app/icon.png`
- **Repository:** `https://github.com/vasylyk8/Health-Sync`
- **iPhone companion app:** `https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913`

### Important OAuth DCR allowlist note before publishing anywhere
KROK's Dynamic Client Registration (`/register` in `firebase/functions/src/auth/oauth.ts`) only allows redirect URIs belonging to:
- Claude (`https://claude.ai/api/mcp/auth_callback`)
- ChatGPT (`https://chatgpt.com/connector_platform_oauth_redirect` and `/connector/oauth/...`)
- Gemini (`https://oauth-redirect[-sandbox|-test].googleusercontent.com/{r,a}/...`)
- Native loopback clients (`http://localhost|127.0.0.1|[::1]` on `/callback` or `/auth/callback`)

Any third-party hosted inspector, registry health-check OAuth client, or hosted agent client whose redirect URI is not on that allowlist is rejected with `invalid_client_metadata` during `/register`. Do **not** widen `callbackProvider()` without an explicit owner security review.

---

## 1. Official MCP Registry (`registry.modelcontextprotocol.io`)

- **Manifest:** Root [`server.json`](../../server.json), conforming to schema `https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json`.
- **Namespace choice:** `io.github.vasylyk8/krok`. KROK does not currently serve from a custom domain (production runs on `krok-1d60a.firebaseapp.com` / `krok-1d60a.web.app`). GitHub namespace ownership requires zero DNS changes and proves control of `vasylyk8/Health-Sync` via `mcp-publisher login github`. If KROK later moves to a custom domain (e.g. `krok.app`), a new namespace (`app.krok/krok`) can be published via DNS TXT or `/.well-known/mcp-registry-auth`.
- **86-character description (schema limit ≤ 100 chars):**
  > Read-only Apple Health and training analytics for AI assistants. EU-hosted, OAuth 2.0.
- **Publish commands (owner only, when ready):**
  ```bash
  brew install mcp-publisher   # or download binary from github.com/modelcontextprotocol/registry/releases
  mcp-publisher validate
  mcp-publisher login github
  mcp-publisher publish
  ```
- **Verify command:**
  ```bash
  curl -s "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.vasylyk8/krok&version=latest"
  ```

---

## 2. Glama (`glama.ai`)

- **How Glama indexes KROK:** Glama syncs remote `streamable-http` servers directly from the Official MCP Registry roughly every hour without manual review. No separate Glama submission form is required once `server.json` is published to the Official MCP Registry.
- **Ownership manifest:** Root [`glama.json`](../../glama.json) naming `vasylyk8` in `maintainers`. Once imported on Glama, the owner signs in with GitHub and claims ownership (or adds a `.well-known/glama.json` domain claim token if requested).
- **Auth badge & health-check behaviour:** Because `/mcp` returns HTTP `401` with `WWW-Authenticate: Bearer resource_metadata=...` for unauthenticated requests, Glama auto-detects `auth:oauth2`. If the owner later wants Glama's hourly Inspector health check to pass `tools/list`, either Glama's OAuth callback URL must be explicitly reviewed/allowlisted by the owner, or Glama must be kept as metadata-only OAuth discovery.
- **Draft Glama listing copy:**
  - **Display Name:** `KROK`
  - **Tagline (≤ 120 chars):** `Query your synced Apple Health workouts, splits, heart-rate drift, sleep, and training load over OAuth 2.0.`
  - **Category:** Health & Fitness / Personal Data / Analytics
  - **Description:**
    > KROK lets you ask any OAuth-capable AI assistant questions about your training, workouts, sleep, and recovery backed by the KROK iPhone app.
    >
    > **Key capabilities (21 read-only tools for OAuth clients):**
    > - **Workout analysis:** List workouts across Apple Health and connected services (`get_workouts`, `get_workout`), compute exact pace/km/mile splits (`workout_splits`), 5-zone heart-rate breakdown (`workout_hr_zones`), aerobic decoupling / HR drift (`workout_hr_drift`), best efforts (`workout_best_efforts`), elevation profile (`workout_elevation`), raw streams (`get_workout_series`), and privacy-trimmed GPS routes (`get_workout_route`).
    > - **Recovery & training load:** Compare sleep, HRV, resting HR, breathing rate, SpO2, and wrist temperature against personal baselines (`get_recovery`), inspect 42-day CTL / 7-day ATL / TSB (`get_training_load`), daily/weekly/monthly summaries (`get_daily_context`), and hourly series (`get_hourly_series`).
    > - **Training plans & race readiness:** Read synced training plans (`get_planned_workouts`), compare plan vs actual (`compare_plan_to_actual`, `compare_workout_intervals`), inspect race goals (`get_race_goal`), and estimate marathon finish-time readiness (`assess_race_readiness`).
    > - **Opt-in nutrition, profile & account:** Read timed nutrition logs (`get_nutrition_log`), profile age/sex (`get_profile`) only when enabled in the KROK app, and account identity/enabled scopes (`get_account`).
    >
    > **Privacy & security:**
    > - Hosted in the EU (Google Cloud `europe-west1` / `eur3`).
    > - OAuth 2.0 with PKCE S256 and per-category consent.
    > - Route start/end points are hidden within 300 m by default.
    > - Read-only access (KROK never modifies Apple Health). Not a medical device; describes recorded data only without diagnosis or medical advice.
  - **Support contact:** `support@2ndopinions.ai`
  - **Publisher:** `2ndOp Inc`

---

## 3. PulseMCP (`pulsemcp.com`)

- **Current status (checked 16 Dec 2026):** PulseMCP's manual submission page (`https://www.pulsemcp.com/submit`) paused direct submissions and edits in September 2026; PulseMCP ingests listings from the Official MCP Registry and directory crawling. Once `server.json` is published to the Official MCP Registry, verify whether PulseMCP picks it up automatically at `https://www.pulsemcp.com/servers?q=krok`.
- **Draft copy (if manual submission or claiming reopens):**
  - **Product Name:** `KROK`
  - **Website / URL:** `https://krok-1d60a.web.app/setup`
  - **MCP Endpoint:** `https://krok-1d60a.firebaseapp.com/mcp`
  - **Category:** Health & Fitness
  - **Short description:**
    > Read-only MCP server for your Apple Health and training history. Connect your KROK iPhone sync via EU-hosted OAuth 2.0 + PKCE to query exact splits, heart-rate drift, best efforts, sleep, HRV, and training load.
  - **Logo:** `https://krok-1d60a.web.app/icon.png`

---

## 4. Smithery (`smithery.ai`) — checked & skipped

- **Current status (verified 16 Dec 2026 on `https://www.smithery.ai/future`):**
  Smithery shut down its MCP Proxy, managed identity/OAuth, `run.tools` and `server.smithery.ai` URLs, API, CLI, user accounts, and SDKs on **31 October 2026**. `smithery.ai` now serves only as a curated non-proxied public directory powered by Arcade.dev with no self-serve submission form.
- **Recommendation:** **Skip Smithery.** Do not build any Smithery proxy integration or package configuration.
