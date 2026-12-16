# Lyfta: read strength workouts and sets

- **Scope file:** `docs/integrations/lyfta.md`
- **Pattern copied:** OAuth 2.0 + PKCE + Cloud KMS (`docs/INTERVALS.md`, `firebase/functions/src/intervals/`) writing into the §2a foundation (`firebase/functions/src/sources/store.ts`). No changes to shared storage, deduplication, or MCP tools — skipping separate plan audit per `BUILD_PROMPT.md` §2.1; the finished build will be audited by Codex.
- **Session note:** Built in Antigravity with access to `gh` (open PRs and `scripts/quick-build.sh`) and the private research repo, without access to Claude's mockup canvas. Approved by the owner (15 Dec 2026) to use Lyfta's official OAuth 2.0 + PKCE flow (reusing KROK's existing OAuth connect sheet layout, no new screen design).

## 1. Technical approach

### Official API and terms (verified 15 Dec 2026)
- **Developer docs:** `https://my.lyfta.app/developers`, `https://my.lyfta.app/llms.txt`, `https://my.lyfta.app/openapi.json`, `https://my.lyfta.app/community/api`.
- **Terms & AI use:** Lyfta (`Lindberg Development AS`, Norway — EEA) explicitly welcomes AI agents on its developer page (*"Lyfta is free to start for people and for agents. You do not need to contact sales. Create an account, generate an API key, or send a user through OAuth and request only the `training:read` scope."*). Its consumer terms (`https://www.lyfta.app/terms`) contain no prohibition on AI assistants or syncing a user's own workouts. No partner application is required.
- **OAuth 2.0 + PKCE (S256):**
  - Discovery: `https://api.lyftadev.com/v2/.well-known/oauth-authorization-server`
  - Authorization endpoint: `https://api.lyftadev.com/v2/oauth/authorize`
  - Token endpoint: `https://api.lyftadev.com/v2/oauth/token` (`authorization_code` + `refresh_token`, PKCE `S256`)
  - Revocation endpoint: `https://api.lyftadev.com/v2/oauth/revoke`
  - Dynamic Client Registration: `https://api.lyftadev.com/v2/oauth/register` (one-time client registration by the owner or `provision.sh`; supports public PKCE `none` or `client_secret_post`).
  - Scope requested: `training:read` only (read-only workouts, personal records, training schedule; no email or profile scope).
  - Callback: `https://krok-1d60a.web.app/connect/lyfta/callback` (Firebase Hosting rewrite → `lyftaCallback` → `krok-connect://lyfta?status=...`).
- **API base URL & rate limits:** `https://my.lyfta.app/api/v1/*` with `Authorization: Bearer <access_token>`. Free tier: 60 requests/min, 5,000 requests/day (`429 Too Many Requests`, respect `Retry-After`).
- **Known API quirks handled by client/mapper:**
  - HTTP 200 with `{"status": false}` → treated as an API error.
  - `excercise_name` (double-c spelling in live API) → read `excercise_name ?? exercise_name`.
  - Numeric values (`weight`, `reps`, `rir`, `duration`, `distance`, `total_volume`) often arrive as strings or empty strings `""` → parse safely; omit blank/NaN fields.
  - `is_completed` is frequently `false` on performed sets → never drop sets based on `is_completed`.
  - `weight_unit` is `"kg"`, `"lb"`, or `null` → convert `"lb"` to `kg` (`* 0.45359237`); default to `kg` when omitted.

### Sync, history import, edits, deletions, revoked access
- **Credentials:** Encrypted JSON `{ accessToken, refreshToken, expiresAt }` with a dedicated Cloud KMS key `lyfta-token` and unique purpose string `krok:lyfta:token:v1`, bound to `uid`, decrypted only by `krok-lyfta-sync`.
- **Initial import:** Paginates `GET /api/v1/workouts?limit=100&page=1..N` (up to 50 pages = 5,000 workouts, stopping cleanly on `page >= total_pages` or empty page, pacing well under 60 req/min).
- **Routine sync:** Scheduled every 3 hours (`lyftaSyncSchedule`, `maxInstances: 1`) plus on-demand trigger on connect.
  - Fetches recent workouts (`from` = 14 days ago in UTC `YYYY-MM-DD`, `limit=100`) to pick up new sessions and edits.
  - Reconciles deletions using `GET /api/v1/workouts/summary?limit=1000&page=1..5` (soft-deleted workouts are omitted by Lyfta; runs on routine sync when due every 24h or when initial sync completes): any previously synced ID in `knownIds` absent from live summaries is tombstoned via `removedIds` in `putRecords`.
- **Token refresh & revoked access:** Refreshes access tokens 5 minutes before expiry (persisting rotated refresh tokens immediately). `401`/`403` or `invalid_grant` marks `status: 'needs_reconnect'` and stops polling until the user reconnects. Transient `429`/`5xx` uses exponential backoff (`notBefore`) and logs `lyfta problem` on persistent failure.
- **Disconnect & account deletion:**
  - `disconnectLyfta` atomically bumps `connVersion` (fencing any in-flight sync so its `putRecords` is discarded), revokes the token at `https://api.lyftadev.com/v2/oauth/revoke` (best effort), purges `ext.lyfta.workout` via `purgeProvider`, and deletes the connection doc.
  - `purgeDeps.beforeDelete` in `index.ts` revokes and cleans up Lyfta on account deletion (never for the reviewer account).

## 2. Data correctness

- **Storage:** `ext.lyfta.workout` via `firebase/functions/src/sources/store.ts` (`putRecords`). Never touches Apple Health tables, reconcile, compaction, or daily merge.
- **Field-by-field mapping** (documented in `docs/DATA_CONTRACT.md`):
  - `id`: `lyfta:<workout.id>` (edits replace the same id; deletions tombstone it).
  - `src`: `"Lyfta"`, `dev`: `null`, `tz`: `null`.
  - `actName`: `"Traditional Strength Training"` (matches Apple Health's strength family in `query/dedupe.ts`).
  - `sport`: `workout.title` (trimmed, fallback `"Strength Training"`).
  - `s` (epoch ms): parsed `workout_perform_date` (ISO 8601 or `YYYY-MM-DD HH:MM:SS` treated as UTC).
  - `dur` (seconds): parsed `workout_duration` (`HH:MM:SS` or numeric seconds, if > 0; otherwise `null`).
  - `e` (epoch ms): `dur ? s + dur * 1000 : s`.
  - `sets`: array of per-set objects:
    - `exercise`: `excercise_name ?? exercise_name`
    - `exercise_type`: `exercise_type` (when present)
    - `set_type`: mapped from `set_type_id` (`"1"` → `"normal"`, `"2"` → `"warmup"`, `"3"` → `"dropset"`, `"4"` → `"failure"`, or raw string if other)
    - `weight_kg`: numeric weight converted from `lb` to `kg` if `weight_unit === "lb"`, rounded to 0.01 kg
    - `reps`: integer reps (when > 0)
    - `rir`: numeric reps in reserve (when present)
    - `rpe`: numeric RPE (when present)
    - `duration_s`: numeric seconds (when > 0)
    - `distance_m`: numeric metres (when > 0)
    - `pr_type` / `pr_level` / `pr_value`: Lyfta personal record markers when non-empty
    - `estimated_1rm_kg`: only if Lyfta sends an explicit estimated 1RM value (never invented by KROK)
  - `metrics`: `total_volume_kg` (from `total_volume ?? totalLiftedWeight`, converted if `lb`), `body_weight_kg` (from `body_weight`, converted if `lb`), `exercise_count`, `set_count`.
  - **Not stored:** `description` (free-text notes), `user.username` (profile identifier), or any prohibited health category (Lyfta has none).
- **Duplicates & source labels:** Handled by §2a (`query/dedupe.ts`, `query/workouts.ts`):
  - Apple Watch (tier 0) > Lyfta direct (tier 1) > Lyfta's Apple Health copy (tier 2).
  - When an Apple Watch strength workout overlaps, the Watch copy wins for duration/HR/calories and Lyfta's `sets` and `service_metrics` attach under `other_recordings` labelled `"Lyfta"`. Nothing is added together.
  - When no Apple Watch copy exists, Lyfta's workout is returned directly with `source: "Lyfta"`, `source_kind: "service"`, and `service_summary.strength_sets`.

## 3. User experience & design

- **Connections row (`ServiceCatalog.swift`):**
  - `id: "lyfta"`, `name: "Lyfta"`, `section: .dataIn`, `sheet: .lyfta`
  - Connected role: `"Brings in your strength sets"`
  - Limitation line (before connecting): `"Reads completed workouts and sets"`
- **`LyftaSheet.swift`:** Reuses the exact layout and iOS conventions of `IntervalsSheet.swift`:
  - **Not connected:** short intro, 3 bullet points (opens Lyfta's sign-in page — KROK never sees your password; read-only access to workouts and sets; syncs completed strength workouts, linked with Apple Watch sessions), primary black button `"Connect Lyfta"`.
  - **Connected:** green checkmark (or orange warning if `needs_reconnect`), workout count + `"Updated X ago"` (or `"Importing your workouts…"`), red `"Disconnect Lyfta"` button with confirmation dialog explaining immediate deletion of imported Lyfta workouts.

## 4. User value and growth impact

Strength athletes using Lyfta get every exercise, set, rep, weight, RIR and personal record in Claude and ChatGPT alongside their Apple Watch heart rate, sleep and recovery — answering questions Apple Health alone cannot. It also validates KROK's strength-sets path (`sets` in §2a) ahead of Hevy.

## 5. Ship readiness

- **Legal wording (needs owner approval before merge):** Update `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md` to name Lyfta (`Lindberg Development AS`, Norway/EEA), read-only `training:read` access to completed strength workouts and sets, EU server storage, and immediate deletion on disconnect or account deletion.
- **Feature flag:** `LYFTA_ENABLED` (default `false`) and `LYFTA_TESTERS` in `scripts/tasks/deploy.sh` (hides connect option for non-testers; existing connections keep syncing).
- **Infrastructure (`provision.sh`, `deploy.sh`, `monitoring.sh`, `ALERTS.md`, `firebase.json`, `firestore.indexes.json`):**
  - KMS key `lyfta-token`, decrypt-only SA `krok-lyfta-sync`, optional Secret Manager secret `lyfta-client-secret`, Firestore TTL on `lyftaAttempts.deleteAt`.
  - Hosting rewrite `/connect/lyfta/callback` → `lyftaCallback`.
  - Alert `"Lyfta sync needs attention"` on log line `lyfta problem` (`hs_lyfta_problem`).
- **Tests:**
  - Server unit tests (`firebase/functions/test/unit/lyfta.test.ts`): API client (`status: false` quirk, 401/429 handling, pagination, token refresh/rotation), mapper (`excercise_name`, string numbers, `lb`→`kg`, `workout_duration`, `is_completed: false` retained, PR markers, missing fields), OAuth connect/callback/PKCE/state-replay/scope check, sync (initial, routine, edits, summary-based deletions, backoff, `connVersion` disconnect fencing), MCP `get_workouts`/`get_workout` with Apple Watch + Lyfta overlap attaching `strength_sets`.
  - Reviewer dataset: sample Lyfta strength workouts in `prepare-reviewer.mjs` and checked in `verify-reviewer-dataset.mjs` (scoped only to Lyfta).
  - iPhone: `LyftaStatus` unit tests + `ScreenshotUITests` for `LyftaSheet` (not connected + connected).
- **Owner tasks to go live:**
  1. Approve the Privacy Policy & DPIA wording for Lyfta in this PR.
  2. Register KROK's Lyfta OAuth client once via `POST https://api.lyftadev.com/v2/oauth/register` with `redirect_uris: ["https://krok-1d60a.web.app/connect/lyfta/callback"]`, `token_endpoint_auth_method: "none"` (or `"client_secret_post"`), and add `LYFTA_CLIENT_ID` (and `LYFTA_CLIENT_SECRET` if issued) to GitHub Actions secrets.
  3. Test with a real Lyfta account after deploy before turning `LYFTA_ENABLED` on.
