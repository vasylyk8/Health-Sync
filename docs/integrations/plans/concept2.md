# Plan: Concept2 Logbook

Scope file: [`../concept2.md`](../concept2.md). Build order: step 2 #5 (README §2; prerequisites #0 Foundation and #1 Connections screen are live). Read-only access needs no Concept2 approval.

## What users get
- Connect their Concept2 Online Logbook from Connections in two taps (official Concept2 sign-in; KROK never sees their password).
- RowErg, SkiErg, BikeErg, Dynamic, Slides, on-water, paddle, snow, rollerski and MultiErg results appear in their AI answers with **distance, work time, split pace (per 500 m, or per 1,000 m for BikeErg), stroke rate, drag factor, calories, heart rate, heart-rate zones, and per-split or per-interval breakdowns**.
- If the same session was also recorded on Apple Watch or written to Apple Health by ErgData, KROK counts it once (Apple Watch wins, then Concept2 directly, then ErgData's Apple Health copy) and attaches Concept2's splits and erg metrics to the kept workout, labelled with their source.

## Technical approach
Server (`firebase/functions/src/concept2/`) + iPhone (`ios/HealthSync/Views/Concept2Sheet.swift` + `ServiceCatalog` + `AppModel`). Follows KROK's existing OAuth pattern (`src/intervals/connect.ts`, `src/strava/client.ts` token refresh) and writes through the §2a foundation (`src/sources/store.ts`). Concept2 is KROK's **first data-in integration** on §2a, so this plan is audited before building.

### Baseline (private research §3.11) and official API
Verified against Concept2's official Logbook API docs (`https://log.concept2.com/developers/documentation/`):
- **Live URL:** `https://log.concept2.com`, version header `Accept: application/vnd.c2logbook.v1+json`. Read-only apps develop and run directly against production (no Concept2 approval required; approval is only for write access).
- **OAuth2 Authorization Code + Refresh Token:**
  - Authorize: `GET https://log.concept2.com/oauth/authorize?client_id=...&scope=results:read&response_type=code&redirect_uri=...&state=...`
  - Token exchange & refresh: `POST https://log.concept2.com/oauth/access_token` (`application/x-www-form-urlencoded`, always passing `scope=results:read`).
  - **Scope minimalism (corrects scope file):** Request **`results:read` only** — NOT `user:read`. Every endpoint we need uses `/api/users/me/results`, so we never ask for or see profile PII (email, name, date of birth, country, body weight). This satisfies README §3 and KROK's App Store privacy answers.
  - **Security:** Single-use random `state` stored hashed (`sha256`) for 10 minutes in `concept2Attempts/{hash}` with Firestore TTL (`deleteAt`), bound to the signed-in `uid`, consumed once in the callback (`/connect/concept2/callback` Hosting rewrite → `concept2Callback`). Return to app via `krok-connect://concept2?status=ok|denied|error` (no secrets in redirect URL). Concept2's OAuth server does not document PKCE; KROK is a confidential server-side client authenticating with `client_secret` stored in Secret Manager (`concept2-client-secret`).
  - **Token storage & rotation:** Access tokens expire (~7 days, `expires_in: 604800`); refresh tokens last 1 year and rotate on every refresh (refresh returns a new `access_token` and new `refresh_token`). Encrypt `{ accessToken, refreshToken, expiresAt }` with dedicated Cloud KMS key `krok/concept2-token` (purpose `'krok-concept2'`, AAD bound to `uid`), decryptable only by the dedicated `krok-concept2-sync` service account. Per-user sync lease (`leaseUntil`) serializes token refresh so two syncs never race on a rotating refresh token.
- **Push vs. Poll:**
  - Concept2's docs mention webhooks (`result-added`, `result-updated`, `result-deleted`), but do not document a webhook signing/verification mechanism, and read-only apps would also need user-id lookup (`user:read`) to route webhook payloads without a separate mapping.
  - **Choice: scheduled polling** (`concept2Schedule` every 3 hours, enqueueing `concept2SyncTask` on a dedicated Cloud Tasks queue), matching Intervals.icu and Final Surge. Concept2 supports `number=250` per page and `updated_after` (GMT). For most users, a routine sync is 1 API call.
- **History import, routine sync, edits, deletions:**
  - **Initial import:** Paginate `GET /api/users/me/results?number=250&page=1..N` for the last 2 years (`from=YYYY-MM-DD`, 730 days back), with 250 ms spacing between pages and a hard safety cap (20 pages / 5,000 results). Track all imported IDs in `knownIds` (on the connection doc, along with `lastFullReconcileAt`) and write through `putRecords` with `window: { start: fromMs, end: now }`.
  - **Routine sync (every 3 hours):**
    - Fast path: list the last 90 days (`from=90d ago`, `number=250`) to catch new results, edits, and deletions in the last 90 days immediately, plus `updated_after=<lastSyncAt - 1 day>` (in GMT) to catch edits to workouts older than 90 days.
    - Full-history deletion reconciliation: every 7 days (`now - lastFullReconcileAt >= 7 days`), run a paced full listing of the 2-year window (`from=730d ago`, `number=250`, 250 ms spacing). When the full listing completes without hitting the page cap or errors, diff every returned ID against `knownIds` and pass every missing ID (of any age) as `removedIds` to `putRecords` so deleted workouts never linger.
    - Edits automatically replace the prior row because `putRecords` uses `id = concept2:<result.id>` and DuckDB keeps the latest `seq` per row id across all months.
  - **Rate limits & errors:** Concept2 states "not currently rate limited; abuse will result in rate limits or removal of access." KROK paces all multi-page calls (250 ms spacing), honors HTTP 429/503 with exponential backoff (`notBefore`), and logs `concept2 problem` on schema changes (`changed`), KMS/crypto errors, secret failures, or enqueue failures.
  - **Revoked access:** HTTP 401/403 on API call or `invalid_grant` / `invalid_credentials` on refresh marks the connection `status: 'reconnect'`, stops polling, and shows "Sign in again" in Connections and `Concept2Sheet`.
  - **Disconnect & account deletion:** Concept2's API has no documented OAuth revoke endpoint (users can also revoke in Logbook → Edit Profile → Applications). `disconnectConcept2` atomically increments `connVersion` (`oldVersion -> oldVersion + 1`), sets `status: 'disconnecting'`, clears encrypted tokens and `knownIds` in one Firestore transaction — immediately fencing off any in-flight sync because `FirestoreMetaStore.publish` checks `connVersion` — then calls `purgeProvider(deps, uid, 'concept2', oldVersion)` to delete every imported workout and manifest up to `oldVersion` (leaving any concurrent reconnect at `oldVersion + 2` untouched), and finally deletes the disconnecting doc (`finishDisconnect`). Account deletion (`purgeUserData`) already deletes all `users/{uid}/…` and `data/{uid}/…`.

## Data correctness
- **Storage:** Uses the §2a foundation (`src/sources/store.ts`), type `ext.concept2.workout`, files `data/{uid}/ext.concept2.workout/c{connVersion}/{yyyy-mm}/{batch}.parquet`, tombstones in `_tombstones/`. Never touches Apple Health tables, phone reconcile, daily rows, or hourly rows.
- **Timestamps (critical Concept2 quirk):** Concept2's `date` / `date_utc` is the **END of the workout**, not the start.
  - `e` (epoch ms): parsed from `date_utc` (`"YYYY-MM-DD HH:MM:SS"` as UTC); if `date_utc` is null (e.g. manual web entry), falls back to `date` parsed as UTC.
  - `totalElapsedSec`: `(time + (rest_time ?? 0)) / 10` (Concept2 `time` and `rest_time` are in tenths of a second; `time` is work time only).
  - `s` (epoch ms): `e - Math.round(totalElapsedSec * 1000)` (clamped `<= e`).
  - `dur` (seconds): `time / 10` (work duration, matching KROK's "duration excludes pauses").
- **Machine `type` → `actName` (Apple activity name for matching & filtering) + `sport` (Concept2's own name):**
  | Concept2 `type` | `actName` | `sport` |
  |---|---|---|
  | `rower`, `dynamic`, `slides`, `water` | `Rowing` | raw `type` (e.g. `rower`) |
  | `skierg`, `snow`, `rollerski` | `Cross Country Skiing` | raw `type` (e.g. `skierg`) |
  | `bike` | `Cycling` | `bike` |
  | `paddle` | `Paddle Sports` | `paddle` |
  | `multierg` | `Mixed Cardio` | `multierg` |
  | anything else | `Other` | raw `type` |
- **Field-by-field mapping (documented in `docs/DATA_CONTRACT.md`):**
  - Summary: `id = concept2:<id>`, `src = "Concept2"`, `dev = result.source` (e.g. `"ErgData"`, `"Web"`, `"Utility"`), `tz = result.timezone` (validated IANA, else null), `dur = time / 10` (s), `dist = distance` (m, work distance), `en = calories_total` (kcal, if > 0), `hrAvg = heart_rate.average` (bpm, if > 0), `hrMax = heart_rate.max` (bpm, if > 0).
  - `laps` (from `workout.splits` or `workout.intervals`): array of `{ kind: 'split' | 'interval', distance_m, duration_s, pace_s_per_500m | pace_s_per_1000m, stroke_rate_spm?, calories_kcal?, watt_minutes?, hr_avg_bpm?, hr_min_bpm?, hr_max_bpm?, hr_ending_bpm?, hr_rest_bpm?, hr_recovery_bpm?, interval_type?, rest_duration_s?, rest_distance_m?, machine? }`. Pace is exact (`duration_s * 500 / distance_m`, or `* 1000` for `bike`, rounded to 0.1 s) only when both distance and duration > 0.
  - `metrics` (Concept2's own fields, own names and units): `workout_type`, `stroke_rate_spm`, `stroke_count`, `drag_factor`, `watt_minutes`, `pace_s_per_500m` (or `pace_s_per_1000m` for `bike`), `rest_duration_s`, `rest_distance_m`, `hr_min_bpm`, `hr_ending_bpm`, `hr_recovery_bpm`, `weight_class`, `verified`, `ranked`, and `hr_zone_1_s`..`hr_zone_5_s` when `heart_rate.zones.time` is present.
  - Not stored: `comments` (free text), `user_id`, `privacy`, `verification_code`, and any prohibited categories (ECG, glucose, blood pressure, etc. — Concept2 has none).
- **Duplicates & source labels:** Handled by §2a `query/dedupe.ts` and `query/workouts.ts`:
  - Apple Watch (tier 0) > Concept2 direct (tier 1) > ErgData's Apple Health copy (tier 2).
  - When Apple Watch wins, Concept2's `laps` and `service_metrics` attach under `other_recordings` labelled `"Concept2"`. Never added together.
  - When Concept2 wins over ErgData's Apple Health copy, Concept2's full splits and erg metrics are kept directly.
- **AI tool descriptions (`firebase/functions/src/mcp/server.ts`):** Update `SERVER_INSTRUCTIONS`, `get_workouts`, and `get_workout` descriptions to be service-neutral (mentioning Apple Health and connected services, each labelled with its source), as planned in `foundation.md` §2. ChatGPT's directory listing is not submitted yet, so no live re-review is affected.

## User experience
- **Connections row (`ServiceCatalog.swift`):**
  - `id: "concept2"`, `name: "Concept2"`, `section: .dataIn`, `sheet: .concept2`
  - Role (connected): `"Brings in your erg workouts"`
  - Limitation line (before connecting, true for KROK): `"Reads workouts in your Online Logbook"` (reflects that workouts on the PM5 must be synced to the Online Logbook via ErgData or Utility first).
  - Tile: letter tile initially (or Concept2 logo if approved later; same as other services when first built).
- **`Concept2Sheet.swift`:** Reuses the exact layout and conventions of `IntervalsSheet.swift`:
  - **Not connected:**
    ```
    [ Concept2 Logbook                      Done ]
    ----------------------------------------------
    Connect your Concept2 Online Logbook so your
    AI can see your RowErg, SkiErg and BikeErg
    workouts with splits, pace and stroke rate.

    • Opens Concept2's own sign-in page — KROK
      never sees your password.
    • Read-only access to your Logbook results
      (no profile or contact details).
    • Syncs workouts already in your Online
      Logbook (via ErgData or Concept2 Utility).
      Summaries and splits, not stroke-by-stroke.

    [            Connect Concept2                ]
    ```
  - **Connected:**
    ```
    [ Concept2 Logbook                      Done ]
    ----------------------------------------------
    ✓  Connected
       42 workouts · Updated 12 min ago
       (or: Importing your workouts… / Sign in again)

    [           Disconnect Concept2              ]
    Official Concept2 connection. KROK is not
    affiliated with Concept2.
    ```
  - Disconnect confirmation dialog: explains that KROK will delete all imported Concept2 workouts immediately, and notes they can also remove KROK in Concept2 Logbook → Edit Profile → Applications.

## User value and growth impact
RowErg, SkiErg and BikeErg athletes get real erg data — 500 m split paces, stroke rate, drag factor, and interval splits — that Apple Health drops or flattens, without manual exports. It is also KROK's first live data-in integration on the §2a foundation, validating the full end-to-end pattern for Polar, Wahoo, Garmin and the rest of Step 2–3.

## Ship readiness
- **Terms and legal:**
  - Concept2 Logbook Terms (`https://log.concept2.com/terms`) contain no prohibition on API users relaying their own workouts to an AI assistant; prohibited uses are standard security/abuse rules.
  - **Owner approval required for legal wording** (drafted in PR for `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md`): names Concept2, Inc. (United States), states read-only access to Logbook workout results (`results:read` only, no profile info), notes data is stored in KROK's EU server and deleted on disconnect/account deletion, and notes KROK is not affiliated with Concept2.
- **Feature flag:** `CONCEPT2_ENABLED` (default `false`) and `CONCEPT2_TESTERS` in `scripts/tasks/deploy.sh`. Flag hides the connect option for non-testers; existing connections keep syncing while connected (same as Intervals.icu).
- **Infrastructure (`provision.sh`, `deploy.sh`, `monitoring.sh`, `ALERTS.md`, `firebase.json`):**
  - KMS key `concept2-token`, decrypt-only SA `krok-concept2-sync`, Secret Manager secret `concept2-client-secret`, Firestore TTL on `concept2Attempts.deleteAt`.
  - Hosting rewrite `/connect/concept2/callback` → `concept2Callback`.
  - Alert `"Concept2 sync needs attention"` on log line `concept2 problem` (`hs_concept2_problem`).
- **Tests:**
  - Server unit tests: Concept2 API client & result mapper (end-time → start-time math with work+rest time, tenths-of-seconds, all machine types, splits & intervals, pace math, HR zones, missing/null fields, malformed items skipped), OAuth connect/callback/state-replay/scope check, token refresh + rotation + 401 reconnect, sync (initial, routine, edits, 90-day deletions, older >90-day deletions on weekly full-history reconciliation, `updated_after`, backoff), concurrent sync + disconnect fencing (`connVersion` bump discards in-flight publish before `purgeProvider`), MCP `get_workouts` / `get_workout` / `get_training_load` with Concept2 + Apple Watch + ErgData overlap.
  - Reviewer dataset: add sample Concept2 workouts in `firebase/functions/scripts/prepare-reviewer.mjs` (scoped only to Concept2, without wiping other providers) and verify in `verify-reviewer-dataset.mjs`. Synthetic monitor is never offered a live connection.
  - iPhone: unit tests for `Concept2Status` / `ServiceCatalog` state mapping; UI screenshots of `Concept2Sheet` (not connected + connected) in `ScreenshotUITests.swift`.
- **Owner tasks to go live (can happen in parallel with build):**
  1. Approve the Privacy Policy & DPIA wording for Concept2 and the `Concept2Sheet` layout above.
  2. Register a Concept2 API client at `https://log.concept2.com/developers/keys` (redirect URI `https://krok-1d60a.web.app/connect/concept2/callback`) and add `CONCEPT2_CLIENT_ID` and `CONCEPT2_CLIENT_SECRET` to GitHub Actions secrets.
  3. After deploy, test with a real Concept2 Logbook account before switching `CONCEPT2_ENABLED` on.
- **Definition of done:** All applicable §3 checklist items ticked, server lint/typecheck/tests green, iPhone quick build + `ios-ci` green, screenshots OK'd by owner, merged, deploy & smoke test green, TestFlight uploaded, scope file and README §2 updated, and real-account verification steps handed to owner.

## §3 checklist items that apply
- [ ] Provider terms read in full; AI use allowed; no upstream third-party data restriction.
- [ ] Dedicated KMS key (`concept2-token`), unique purpose `'krok-concept2'`, bound to uid, decrypt-only SA (`krok-concept2-sync`), client secret in Secret Manager, TTL on `concept2Attempts`.
- [ ] OAuth: single-use hashed `state`, `krok-connect` callback, Hosting rewrite in `firebase/firebase.json`, scope `results:read` only (no profile/email).
- [ ] Scheduled poll with backoff, paced pagination, edits, deletions (recent + weekly full-history reconciliation), revoked access (`reconnect`).
- [ ] Feature flag `CONCEPT2_ENABLED` (default `false`) in `scripts/tasks/deploy.sh`.
- [ ] Alert `concept2 problem` in `scripts/tasks/monitoring.sh` and `docs/ALERTS.md`.
- [ ] Disconnect atomically bumps `connVersion`, clears tokens, and calls `purgeProvider`; account deletion already removes all user data.
- [ ] Field-by-field mapping in `docs/DATA_CONTRACT.md`; every row keeps its source; never merged with Apple Health; no prohibited data categories.
- [ ] MCP tool descriptions service-neutral (`get_workouts`, `get_workout`, `SERVER_INSTRUCTIONS`).
- [ ] Reviewer account sample Concept2 data (reseed only Concept2); synthetic monitor never offered live connection.
- [ ] Unit tests with fake Concept2 responses; no real credentials.
- [ ] iPhone `Concept2Sheet`, `ServiceCatalog`, analytics `BUILT_SERVICES`, `ScreenshotUITests.swift` screenshots sent to owner.
- [ ] Privacy policy & DPIA updated in `docs/legal/` (owner approval).
- [ ] Scope file `docs/integrations/concept2.md` and `docs/integrations/README.md` §2 updated.
- [ ] Real-account production verification steps given to owner.

## Audit
- **Plan audit (Codex, 15 Dec 2026, PR #243):** two P1 findings, both accepted and fixed:
  1. Deletions of workouts older than 90 days were missed because `recentIds` only covered 90 days and `updated_after` omits deletions. Fixed: track `knownIds` across the 2-year window and run a paced weekly full-history reconciliation to tombstone any missing ID of any age.
  2. Changing only `status` on disconnect did not fence an in-flight sync because `FirestoreMetaStore.publish` checks `connVersion`. Fixed: atomically increment `connVersion` in `beginDisconnect` before calling `purgeProvider` on the captured old version, and add a concurrent sync/disconnect test.
- **Finished-PR audit (Codex, 15 Dec 2026, PR #243):** five findings (3 P1, 2 P2), all accepted and fixed:
  1. Deleting the connection doc in `finishDisconnect` let a reconnect restart `connVersion` at 1. Fixed: keep a minimal `status: 'disconnected'` tombstone doc so `connVersion` stays monotonically increasing across disconnects and reconnects.
  2. Computing routine 90-day deletions before processing `updated_after` could tombstone a recent workout whose date was edited to >90 days ago. Fixed: run `updated_after` before computing `removedIds` and exclude IDs present in `byId`.
  3. Unreadable/malformed items in a mixed response could still trigger deletion tombstones. Fixed: disable deletion reconciliation whenever any item was skipped or failed mapping.
  4. `prepare-reviewer.mjs` imported `GcsBlobs` from `../lib/store/gcs.js` instead of `../lib/store/firestore.js`. Fixed.
  5. `Concept2Sheet` checked `lastSyncDate == nil` before `status == "error"`, hiding initial sync failures behind "Importing your workouts…". Fixed.

