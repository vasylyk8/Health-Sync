# Plan: Withings

Scope file: [`../withings.md`](../withings.md). Build order: step 4 #2 (README §2; prerequisites #0 Foundation and #1 Connections screen are live). Built behind `WITHINGS_ENABLED` (off by default) at the owner's direction; **must not be enabled in production until Withings gives written agreement for AI use** (see Ship readiness).

Pattern copied: KROK's existing OAuth data-in pattern from [`concept2.md`](concept2.md) (`src/concept2/` + `Concept2Sheet.swift` + `src/sources/store.ts`) and token revocation on disconnect/account deletion from [`intervals-icu.md`](intervals-icu.md) (`beforeDelete` + task-based revoke). Does not change how data is stored, matched, or deduplicated, so plan audit is skipped per `BUILD_PROMPT.md` §2.1; the finished PR is audited in step 4.

## What users get
- Connect their Withings account from Connections in two taps (official Withings sign-in; KROK never sees their password).
- Body composition from Withings scales (weight, body fat %, lean mass, muscle mass, bone mass, water/hydration, visceral fat, BMR, metabolic age, pulse wave velocity, vascular age), sleep summaries (stages, duration, respiratory rate, snoring, sleep score, breathing disturbances), daily activity (steps, distance, active/total calories, elevation, heart rate), body/skin temperature, SpO2, VO2 max, and Withings workouts appear in their AI answers, clearly labelled `"Withings"`.
- Shared scales: only measurements assigned to the connected Withings person profile arrive (stated clearly in the app).
- Never reads or stores blood pressure, ECG, glucose, reproductive health, or medications (excluded both at the API request level and in the mapper).
- Never merged with or added to Apple Health totals: daily values appear under `other_sources` (`"Withings"`), and overlapping workouts use KROK's §2a duplicate rule (Apple Watch > Withings direct > Withings Apple Health copy).

## Technical approach
Server (`firebase/functions/src/withings/`) + iPhone (`ios/HealthSync/Views/WithingsSheet.swift` + `ServiceCatalog` + `AppModel`). Writes through the §2a foundation (`src/sources/store.ts`) into `ext.withings.daily` and `ext.withings.workout`.

### Official API (verified against `developer.withings.com`)
- **Base URLs:**
  - Authorize: `GET https://account.withings.com/oauth2_user/authorize2`
  - API & OAuth2: `POST https://wbsapi.withings.net/v2/oauth2`, `/v2/signature`, `/measure`, `/v2/measure`, `/v2/sleep`
- **OAuth2 Authorization Code + Refresh Token:**
  - Authorize query: `response_type=code`, `client_id`, `redirect_uri` (`https://krok-1d60a.web.app/connect/withings/callback`), `scope=user.metrics,user.activity,user.sleepevents`, `state`.
  - **Scope minimalism:** Request **`user.metrics,user.activity,user.sleepevents` only** — skip `user.info` so KROK never asks for or sees profile PII (name, email, date of birth). Satisfies README §3 and App Store privacy answers.
  - **Code lifetime:** Withings authorization codes expire in 30 seconds; the callback exchanges immediately.
  - **Token exchange & refresh:** `POST https://wbsapi.withings.net/v2/oauth2` (`application/x-www-form-urlencoded`) with `action=requesttoken`, `client_id`, `client_secret`, `grant_type=authorization_code|refresh_token`, and `code`+`redirect_uri` or `refresh_token`.
  - **Response envelope:** Withings returns HTTP 200 with `{ "status": 0, "body": { "userid", "access_token", "refresh_token", "expires_in" (10800s / 3h), "scope", "token_type" } }`. Non-zero `status` is an API error: `401`/`100`/`101`/`102`/`200`/`250`/`2555` or `invalid_token`/`invalid_grant` → `unauthorized` (`reconnect`); `601` → `rate_limited`; `500`/`503`/`2554` → `unavailable`.
  - **Security:** Single-use random `state` stored hashed (`sha256`) for 10 minutes in `withingsAttempts/{hash}` with Firestore TTL (`deleteAt`), bound to `uid`, consumed once in `/connect/withings/callback` → `withingsCallback`. Redirects to `krok-connect://withings?status=ok|denied|error` (no secrets in URL).
  - **Token storage & rotation:** Access tokens expire every 3 hours; refresh tokens last ~1 year and rotate on refresh. Encrypt `{ accessToken, refreshToken, expiresAt, userid }` with dedicated Cloud KMS key `krok/withings-token` (purpose `'krok-withings'`, AAD bound to `uid`), decryptable only by `krok-withings-sync`. `userid` is never stored in plaintext Firestore. Per-user sync lease (`leaseUntil`) serializes token refresh so two syncs never race on a rotating refresh token.
- **Push vs. Poll:**
  - Withings supports webhook notifications (`Notify - Subscribe`), which require a public callback URL, per-category subscriptions (`appli=1,2,16,44`), and a user-id lookup table in plaintext.
  - **Choice: scheduled polling** (`withingsSchedule` every 3 hours, enqueueing `withingsSyncTask` on its own Cloud Tasks queue), matching Concept2, Intervals.icu, and Final Surge. Withings' `lastupdate` parameter returns only new/updated records since the last sync, keeping routine syncs to 4 lightweight calls when active, and avoiding storing plaintext Withings `userid` mappings or exposing an unauthenticated webhook endpoint.
- **History import, routine sync, edits, deletions:**
  - **Initial import & weekly full reconciliation (every 7 days):** Fetch the last 2 years (730 days) across 4 endpoints:
    1. `POST /measure` (`action=getmeas`, `category=1`, `meastypes=<allowlist>`, `startdate`/`enddate`, paginated via `more`/`offset`, 250 ms spacing, max 20 pages).
    2. `POST /v2/measure` (`action=getactivity`, `startdateymd`/`enddateymd`, `data_fields=...`, paginated via `more`/`offset`).
    3. `POST /v2/sleep` (`action=getsummary`, `startdateymd`/`enddateymd`, `data_fields=...`, paginated via `more`/`offset`).
    4. `POST /v2/measure` (`action=getworkouts`, `startdateymd`/`enddateymd`, `data_fields=...`, paginated via `more`/`offset`).
  - **Routine sync (every 3 hours):**
    - Fetch last 14 days for daily metrics (`getmeas`, `getactivity`, `getsummary`) so each affected day is rebuilt completely from all 3 sources (since a new day row replaces the whole day in `ext.withings.daily`).
    - Fetch last 90 days for `getworkouts` (catches new, edited, and deleted workouts in the last 90 days), plus `lastupdate` (`lastSyncAt - 1 day`) to catch older workout edits.
    - Weekly full reconciliation (every 7 days) lists the full 2-year workout window and tombstones any workout ID in `knownWorkoutIds` that disappeared (only when pagination completed cleanly with zero unreadable items).
- **Rate limits & errors:** Withings Public API limits ~120 requests/minute. KROK paces multi-page calls (250 ms spacing), honors HTTP 429 and Withings `status: 601` with exponential backoff (`notBefore`, minimum 1 hour on rate limit), and logs `withings problem` on `changed`, `crypto`, `client_secret`, `enqueue_failed`, or `revoke` failures.
- **Revoked access:** `unauthorized` / `forbidden` (HTTP 401/403 or Withings error status `401`/`100`/`101`/`102`/`200`/`250`/`2555` / invalid refresh token) marks `status: 'reconnect'`, stops polling, and prompts "Sign in again" in Connections and `WithingsSheet`.
- **Disconnect & account deletion (with provider token revocation):**
  - Withings provides `POST /v2/oauth2` (`action=revoke`, `client_id`, `nonce`, `signature`, `userid`), signed via `POST /v2/signature` (`action=getnonce`, `client_id`, `timestamp`, `signature = HMAC-SHA256(client_secret, "getnonce,<client_id>,<timestamp>")`), then `signature = HMAC-SHA256(client_secret, "revoke,<client_id>,<nonce>")`. Revoking invalidates access + refresh tokens and unsubscribes any notifications.
  - `disconnectWithings`: atomically bumps `connVersion` (`oldVersion -> oldVersion + 1`), sets `status: 'disconnecting'` (preserving encrypted `tokens` briefly for the revoke task while clearing `knownWorkoutIds`/counts), purges `ext.withings.workout` and `ext.withings.daily` via `purgeProvider(deps, uid, 'withings', oldVersion)`, and enqueues a revoke task on `withingsSyncTask` (which runs as `krok-withings-sync`, the only identity that can decrypt `tokens`). The task decrypts `userid`, calls Withings `revoke`, and calls `finishDisconnect` to clear `tokens` and leave a minimal `status: 'disconnected'` tombstone (keeping `connVersion` monotonic across reconnects).
  - Account deletion (`beforeDelete` in `index.ts`): enqueues the revoke task carrying the encrypted `tokens` blob (same pattern as Intervals.icu) before `purgeUserData` deletes `users/{uid}/…` and `data/{uid}/…`.

## Data correctness
- **Storage:** §2a foundation (`src/sources/store.ts`):
  - `ext.withings.daily` (`src = "Withings"`, `id = YYYY-MM-DD`): body composition, sleep, daily activity, temperature, SpO2, VO2 max.
  - `ext.withings.workout` (`src = "Withings"`, `id = "withings:<workout.id>"`): Withings workouts.
  - Never touches Apple Health tables, phone reconcile, Apple daily rows, or hourly rows.
- **Prohibited data strictly excluded (privacy policy):**
  - Never request or store blood pressure (`meastype` 9 diastolic, 10 systolic), ECG (`Heart v2`, `meastype` 135–139), blood glucose (`meastype` 182), reproductive health, or medications. `getmeas` always sends an explicit allowlist of `meastypes` and the mapper ignores any type outside that allowlist.
- **Field-by-field mapping (`ext.withings.daily`):**
  - `Measure - Getmeas` (`category=1` real measurements only; value = `measure.value * 10 ** measure.unit`; local date from `grp.date` + `grp.timezone`, latest reading of the day wins per metric):
    - `1` Weight (kg) → `bodyMassKg`
    - `4` Height (m) → `heightM`
    - `5` Fat Free Mass (kg) → `leanMassKg`
    - `6` Fat Ratio (%) → `bodyFatPct`
    - `8` Fat Mass Weight (kg) → `withings_fat_mass_kg`
    - `11` Heart Pulse (bpm, scale/tracker) → `withings_pulse_bpm`
    - `12` Temperature (°C) / `71` Body Temperature (°C) → `bodyTempC`
    - `54` SpO2 (%) → `spo2Avg`
    - `73` Skin Temperature (°C) → `withings_skin_temp_c`
    - `76` Muscle Mass (kg) → `withings_muscle_mass_kg`
    - `77` Hydration / Body Water (kg) → `withings_hydration_kg`
    - `88` Bone Mass (kg) → `withings_bone_mass_kg`
    - `91` Pulse Wave Velocity (m/s) → `withings_pwv_mps`
    - `123` VO2 max (ml/min/kg) → `vo2max`
    - `155` Vascular Age (yr) → `withings_vascular_age_yr`
    - `170` Visceral Fat (index) → `withings_visceral_fat`
    - `226` Basal Metabolic Rate (kcal) → `withings_bmr_kcal`
    - `227` Metabolic Age (yr) → `withings_metabolic_age_yr`
  - `Measure v2 - Getactivity` (dated by `activity.date` `YYYY-MM-DD`):
    - `steps` → `steps`
    - `distance` (m) → `walkRunDistanceM`
    - `calories` (active kcal) → `activeKcal`
    - `totalcalories` (kcal) → `withings_total_kcal` (and `basalKcal` not invented)
    - `elevation` (m) → `withings_elevation_m`
    - `active` (s, moderate+intense) → `exerciseMin` (`active / 60`)
    - `hr_average` / `hr_min` / `hr_max` (bpm) → `hrAvg` / `hrMin` / `hrMax`
  - `Sleep v2 - Getsummary` (dated by `series.date` `YYYY-MM-DD`, which is the morning the sleep ends; if multiple summaries exist for the same morning, keep the longest sleep session):
    - `total_sleep_time` (fallback `asleepduration`, s) → `sleepAsleepMin` (`/ 60`)
    - `total_timeinbed` (s) → `sleepInBedMin` (`/ 60`)
    - `lightsleepduration` (s) → `sleepCoreMin` (`/ 60`)
    - `deepsleepduration` (s) → `sleepDeepMin` (`/ 60`)
    - `remsleepduration` (s) → `sleepRemMin` (`/ 60`)
    - `wakeupduration` (s) → `sleepAwakeMin` (`/ 60`)
    - `rr_average` / `rr_min` / `rr_max` (breaths/min) → `respiratoryRate` / `respiratoryMin` / `respiratoryMax`
    - `sleep_score` → `withings_sleep_score`
    - `sleep_efficiency` (0–1 ratio or 0–100%) → `withings_sleep_efficiency_pct` (normalized to 0–100%)
    - `snoring` (s) → `withings_snoring_min` (`/ 60`)
    - `breathing_disturbances_intensity` → `withings_breathing_disturbances`
    - `hr_average` / `hr_min` / `hr_max` (bpm) → `withings_sleep_hr_avg_bpm` / `withings_sleep_hr_min_bpm` / `withings_sleep_hr_max_bpm`
    - `sleep_latency` / `durationtosleep` (s) → `withings_sleep_latency_min` (`/ 60`)
- **Field-by-field mapping (`ext.withings.workout`):**
  - `id = "withings:<w.id>"`, `src = "Withings"`, `s = startdate * 1000`, `e = enddate * 1000`, `tz = validated IANA timezone ?? null`, `dev = model name if known`.
  - `dur`: `data.effduration` (s) if > 0, else `(enddate - startdate) - (pause_duration + algo_pause_duration)` clamped >= 0.
  - `dist`: `data.distance ?? data.manual_distance` (m, if > 0).
  - `en`: `data.calories ?? data.manual_calories` (kcal, if > 0).
  - `hrAvg` / `hrMax`: `data.hr_average` / `data.hr_max` (bpm, if > 0).
  - `category` → `actName` (closest Apple Health activity name) + `sport` (Withings' own category name): Walking (`1` → `Walking`), Running (`2` → `Running`), Hiking (`3` → `Hiking`), Skating (`4` → `Skating Sports`), BMX/Cycling/Indoor Cycling (`5,6,18` → `Cycling`), Swimming (`7` → `Swimming`), Surfing (`8` → `Surfing Sports`), Rowing (`20,187` → `Rowing`), Yoga (`188` → `Yoga`), Pilates (`190` → `Pilates`), Strength/Weights/CrossFit (`16,192,193` → `Traditional Strength Training`), Elliptical (`30` → `Elliptical`), Skiing/Snowboarding (`25,26,27` → `Downhill Skiing` / `Cross Country Skiing` / `Snowboarding`), Tennis (`12` → `Tennis`), Soccer (`21` → `Soccer`), Basketball (`19` → `Basketball`), Boxing (`22` → `Boxing`), Golf (`14` → `Golf`), Dancing (`29` → `Dance`), fallback `Other`.
  - `metrics`: `steps`, `elevation_m`, `hr_min_bpm`, `hr_zone_0_s`..`hr_zone_3_s`, `spo2_avg_pct`, `pool_laps`, `strokes`, `pool_length_m`, `intensity`.
- **Duplicates & source labels:** Handled by §2a `query/dedupe.ts`, `query/workouts.ts`, and `query/health.ts`. Apple Health remains the default; Withings daily rows appear under `other_sources: [{ source: "Withings", days }]`; Withings workouts are deduplicated against Apple Watch / Apple Health copies and never summed.

## User experience
- **Connections row (`ServiceCatalog.swift`):**
  - `id: "withings"`, `name: "Withings"`, `section: .dataIn`, `sheet: .withings`
  - Role (connected): `"Brings in body, sleep & workouts"`
  - Limitation line (before connecting, true for KROK): `"Only measurements assigned to your profile"` (shared-scale caveat from scope file).
- **`WithingsSheet.swift`:** Matches the exact approved layout of `Concept2Sheet.swift` / `IntervalsSheet.swift` (no new screen design):
  - Not connected: intro text explaining weight, body composition, sleep, activity and workouts (explicitly noting blood pressure and ECG are not read), 3 bullets (official Withings sign-in, read-only with no profile/contact details, shared scales only sync measurements assigned to your profile), pill button `Connect Withings`.
  - Connected: green check / orange reconnect / spinner status row showing days + workouts synced and last updated time, destructive `Disconnect Withings` button with confirmation dialog, footer `"Official Withings connection. KROK is not affiliated with Withings."`.

## User value and growth impact
Withings scale and ScanWatch/Sleep Analyzer users get detailed body composition (muscle, bone, water, visceral fat, pulse wave velocity), sleep mat metrics, and workouts directly from Withings without manual exports, even for metrics Withings does not write to Apple Health.

## Ship readiness
- **Provider terms & AI use (BLOCKER before turning on in production):**
  - Withings updated its API Terms of Use on **October 12, 2026** (`https://oauth.withings.com/api-terms-of-use/`). **Section 11.2** prohibits prompting or providing Withings API data as input to any AI model/LLM *"unless explicitly agreed by Withings"* (even with user consent, Section 8.16).
  - **Section 5.5–5.7** caps new apps at **10 Active Users** until Withings reviews and approves the app via `https://www.withings.com/en-us/pages/withings-api-plans-form` (which explicitly asks about AI use and may involve a paid plan).
  - **`WITHINGS_ENABLED` stays `false` by default** until the owner obtains Withings' written agreement on AI use and adds `WITHINGS_CLIENT_ID` / `WITHINGS_CLIENT_SECRET`.
- **Legal text (owner approval required before launch):** Drafted in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md` naming Withings SAS (France, EU), the read-only data types, explicit exclusion of blood pressure and ECG, EU storage, and immediate deletion + Withings token revocation on disconnect/account deletion.
- **Infrastructure (`provision.sh`, `deploy.sh`, `monitoring.sh`, `ALERTS.md`, `firebase.json`):**
  - KMS key `withings-token`, decrypt-only SA `krok-withings-sync`, Secret Manager secret `withings-client-secret`, Firestore TTL on `withingsAttempts.deleteAt`.
  - Hosting rewrite `/connect/withings/callback` → `withingsCallback`.
  - Alert `"Withings sync needs attention"` on log line `withings problem` (`hs_withings_problem`).
- **Tests:**
  - Server unit tests: Withings API client (non-zero status codes, `601` rate limit, `401`/`2555` reconnect, token refresh, HMAC-SHA256 `getnonce` + `revoke` signing), mapper (all allowed `meastypes` with `10^unit` scaling, strict dropping of BP/ECG/glucose, activity, sleep summary seconds→minutes, workout categories & duration), OAuth connect/callback/state-replay/scope check, sync (initial, routine, edits, deletions, backoff, concurrent sync/disconnect fencing), disconnect & account-deletion revoke, MCP `get_daily_context` (`other_sources`) + `get_workouts` dedupe with Apple Watch.
  - Reviewer dataset: sample Withings daily + workout records in `prepare-reviewer.mjs` (scoped only to Withings) and verified in `verify-reviewer-dataset.mjs`. Synthetic monitor never offered a live connection.
  - iPhone: unit tests for `WithingsStatus` / `ServiceCatalog` mapping; UI screenshots of `WithingsSheet` (setup + connected) in `ScreenshotUITests.swift`.

## §3 checklist items that apply
- [ ] Provider terms read in full; October 12, 2026 §11.2 AI restriction & 10-user cap documented; flag stays off until Withings gives written AI OK.
- [ ] Dedicated KMS key (`withings-token`), unique purpose `'krok-withings'`, bound to uid, decrypt-only SA (`krok-withings-sync`), client secret in Secret Manager, TTL on `withingsAttempts`.
- [ ] OAuth: single-use hashed `state`, `krok-connect` callback, Hosting rewrite in `firebase/firebase.json`, scopes `user.metrics,user.activity,user.sleepevents` only (no `user.info`).
- [ ] Scheduled poll with backoff, paced pagination, edits, deletions (recent + weekly full-history workout reconciliation), revoked access (`reconnect`).
- [ ] Feature flag `WITHINGS_ENABLED` (default `false`) in `scripts/tasks/deploy.sh`.
- [ ] Alert `withings problem` in `scripts/tasks/monitoring.sh` and `docs/ALERTS.md`.
- [ ] Disconnect atomically bumps `connVersion`, purges provider data (`ext.withings.daily` + `ext.withings.workout`), and revokes tokens at Withings; account deletion queues revoke before purge.
- [ ] Field-by-field mapping in `docs/DATA_CONTRACT.md`; every row keeps its source; never merged with Apple Health; BP, ECG, glucose, reproductive health, and medications strictly excluded.
- [ ] Reviewer account sample Withings data (reseed only Withings); synthetic monitor never offered live connection.
- [ ] Unit tests with fake Withings responses; no real credentials.
- [ ] iPhone `WithingsSheet`, `ServiceCatalog`, analytics `BUILT_SERVICES`, `ScreenshotUITests.swift` screenshots.
- [ ] Privacy policy & DPIA updated in `docs/legal/` (owner approval).
- [ ] Scope file `docs/integrations/withings.md` and `docs/integrations/README.md` §2 updated.
- [ ] Real-account production verification steps given to owner.

## Audit
- **Finished-PR audit (Codex, 15 Dec 2026, PR #257):** seven P1 findings, all accepted and fixed:
  1. `getMeasures` started at the exact sync timestamp while `getActivity`/`getSleepSummary` fetched the whole boundary calendar day, risking partial-day replacement of morning weigh-ins. Fixed: start `getMeasures` 24 h before `dailyStartYmd` 00:00Z and filter emitted days to `day >= dailyStartYmd`.
  2. Weekly full workout reconciliation compared all `knownWorkoutIds` against the rolling 730-day listing, which would tombstone workouts older than 730 days. Fixed: bound full-reconcile deletion detection to `endMs >= workoutStartMs + DAY`.
  3. Truncated daily pagination (`complete: false`) was ignored when publishing replacement daily rows. Fixed: increased `maxPages` to 50 and reject/fail before publishing if any daily endpoint is truncated (`daily_truncated`).
  4. Withings workout category IDs from 11 onward were off by one. Fixed: rebuilt `WORKOUT_CATEGORIES` against Withings' exact IDs (11 Bodyboard, 12 Tennis, 16 Lift Weights, 18 Elliptical, 19 Pilates, 20 Basketball, etc.) and added Apple Watch dedupe regression tests.
  5. Withings `elevation` is floors climbed, not vertical metres. Fixed: mapped daily `elevation` to `flightsClimbed` and workout `elevation` to `metrics.floors_climbed`.
  6. Zero-valued daily activity counters (`steps: 0`, `distance: 0`, `calories: 0`, `active: 0`) were dropped by `pos()`, skewing `rollupDays` averages. Fixed: use `nonNeg()` for daily activity counters/durations while keeping `pos()` for physiological readings.
  7. `revokeWithingsUser` skipped Withings revocation and finalized disconnect when `clientSecret` was temporarily unavailable from Secret Manager. Fixed: throw a retryable error when `conn.tokens` is present and client credentials are missing, matching `revokeWithingsToken`.
