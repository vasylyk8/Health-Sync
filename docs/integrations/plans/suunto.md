# Suunto integration plan (read/data-in)

**Status:** Speculative read/data-in build behind `SUUNTO_ENABLED=false` (off by default). **Launch still waits for 2ndOp Inc partner approval**, signed API agreement (confirming AI use), real Developer/Production API credentials & Secret Manager secrets, and first live-response schema/unit verification. Send queue (`suunto_out`) is untouched here and deferred until open send-queue work and partner write approval settle.
**Pattern copied:** KROK's official OAuth data-in pattern ([Withings](withings.md), PR #257; [Wahoo](wahoo.md), PR #270; HMAC-SHA256 webhook verification from [Polar](polar.md)), storing exclusively in the §2a provider store (`firebase/functions/src/sources/store.ts`).

## Technical approach
- **Official API:** Suunto Cloud API (`https://cloudapi.suunto.com`, OAuth at `https://cloudapi-oauth.suunto.com`, documented at `https://apizone.suunto.com`). Partner application submitted 14 Dec 2026 (`docs/integrations/APPLICATIONS.md` §4).
- **OAuth 2.0 (confidential server client + APIM subscription key):**
  - Authorize: `https://cloudapi-oauth.suunto.com/oauth/authorize` (`response_type=code`, `client_id`, `redirect_uri`, `state` — `scope=` intentionally omitted per Suunto docs so Suunto grants the app's configured permissions). Single-use `state` is stored SHA-256 hashed in `suuntoAttempts/{sha256(state)}` with 10-minute expiry and Firestore TTL `deleteAt`.
  - Token exchange & refresh: `POST https://cloudapi-oauth.suunto.com/oauth/token` with HTTP Basic Auth (`client_id:client_secret`) for `grant_type=authorization_code` and `grant_type=refresh_token`. Access tokens (`expires_in: 86400`, 24h) are refreshed before expiry (within 10 minutes) and rotated tokens are persisted immediately.
  - Provider user identifier: extract the custom `user` claim from the JWT access token (or top-level `user` field fallback) without trusting signature, and store ONLY `sha256('suunto:' + username.trim().toLowerCase())` as `providerUserId` for webhook routing. Raw Suunto usernames and emails are never stored or logged.
  - Data API dual headers: every request to `https://cloudapi.suunto.com` sends `Authorization: Bearer <access_token>` and `Ocp-Apim-Subscription-Key: <suunto-subscription-key>`.
- **Error classification (never mark user reconnect on app-key errors):**
  - APIM subscription-key `401` (`Access Denied due to invalid subscription key` / invalid key header): classify as `unavailable`, log `suunto problem`, keep connection active with exponential backoff (NEVER `reconnect`).
  - Bearer token `401` or refresh `401` / `400 invalid_grant`: set status `reconnect` (`errorCode: 'auth'`).
  - `429` or `403` mentioning `"Out of call volume quota"`: classify as `rate_limit` with `Retry-After` or `15m / 1h / 6h` backoff (Suunto Development tier is ~10 calls/min and ~200 calls/week).
  - Non-quota `403` / `404` on optional `/v3/workouts/{workoutKey}/fit` or `/247samples/*` / `/247/daily-activity-statistics`: skip gracefully without failing workout sync.
- **Workouts + capped FIT enrichment + 24/7 polling:**
  - `GET /v3/workouts/?since=<ms>&until=<ms>&limit=100&offset=<n>&filter-by-modification-time=true` (paged up to 50 pages; initial sync uses `since=0` + weekly 7-day full reconciliation; routine sync uses a 90-day lookback).
  - Best-effort FIT download (`GET /v3/workouts/{workoutKey}/fit`), capped at `MAX_FIT_PER_SYNC = 15` newest workouts within the last 90 days to preserve Development API quota. Decoded server-side via `@garmin/fitsdk` (`Decoder` / `Stream`) to enrich `laps[]`, `pauseCount`, and session totals ONLY; **GPS coordinates (`position_lat`, `position_long`, `nec_*`, `swc_*`) and developer fields are strictly never extracted or stored.**
  - Best-effort 24/7 endpoints (chunked `<= 28` days for `/247samples/sleep` and `/247samples/recovery`, `<= 14` days for `/247/daily-activity-statistics`; 90-day initial window, 14-day routine window; marked speculative pending first live partner API response).
- **Webhooks (`POST /connect/suunto/webhook` -> `suuntoWebhook`):**
  - Verifies `X-HMAC-SHA256-Signature` against `req.rawBody` using dedicated Secret Manager secret `suunto-webhook-secret` (`timingSafeEqual`, hex case-insensitive with optional `sha256=` prefix or base64). Fails closed (`401`) if secret is missing/empty or signature mismatches.
  - Accepts both JSON (`{ type, username, workout }`) and URL-encoded (`username=...&workoutid=...`) payloads, ignores `ROUTE_CREATED` with `200`, hashes `username`, looks up `(provider: 'suunto', providerUserId)`, enqueues `suuntoSyncTask`, and responds `200` immediately (< 2s timeout). Never ingests inline webhook payloads directly.
- **Disconnect & account deletion:**
  - `disconnectSuunto` atomically increments `connVersion`, nulls `providerUserId`, sets `status: 'disconnecting'`, purges `ext.suunto.workout` and `ext.suunto.daily` via `purgeProvider`, and queues `suuntoRevokeTask` (best-effort `GET https://cloudapi-oauth.suunto.com/oauth/deauthorize?client_id=...`), then zeroes tokens and sets `status: 'disconnected'`. `suuntoBeforeDelete` runs the same flow on account deletion.
- **Credentials & security:** Dedicated Cloud KMS key `krok/suunto-token` (`purpose: 'krok-suunto'`), decrypt-only service account `krok-suunto-sync`, Secret Manager secrets `suunto-client-secret`, `suunto-subscription-key`, and `suunto-webhook-secret`. Never `defineSecret`.

## Data correctness & field mapping
- **Storage:** `ext.suunto.workout` and `ext.suunto.daily` via `sources/store.ts` (`src = "Suunto"`, `id = "suunto:<workoutKey>"`).
- **Workout fields (`ext.suunto.workout`):**
  - `activityId` mapped to canonical Apple Health `actName` and snake_case `sport`; `suunto_activity_id` kept in `metrics`.
  - Heart rate: `hrAvg = hrdata.workoutAvgHR ?? hrdata.avg`, `hrMax = hrdata.workoutMaxHR ?? hrdata.hrmax` (**NEVER `hrdata.max`**, which is user's profile HR max setting). Bounded `[20, 260]`.
  - Energy `en` (kcal): prefer FIT `session.total_calories` (`0 < v <= 100_000`) when FIT was fetched; else fallback to JSON `energyConsumption` ONLY when `0 < v <= 20_000` (protects against joules values > 50,000 until verified on first live partner workout).
  - Duration `dur` (`totalTime` s), `dist` (`totalDistance` m when `> 0`), `tz` (UTC offset from `timeOffsetInMinutes`), `laps` (from FIT, capped at 500 laps, bounds-checked, zero GPS), `metrics` (`suunto_ascent_m`, `suunto_speed_avg_mps`, `suunto_power_avg_w`, `suunto_cadence_avg`, `suunto_tss`, `suunto_epoc`, `suunto_feel`, `suunto_recovery_time_h`, `suunto_pauses`, `suunto_activity_id`, `suunto_indoor`).
- **Daily fields (`ext.suunto.daily`, speculative schemas until live partner sample):**
  - `/247samples/sleep`: skip naps (`IsNap`/`isNap === true`); date night by wake-up morning (`BedtimeEnd` else timestamp UTC day); longest main sleep per day wins. Duration seconds `÷ 60` (`sleepAsleepMin`, `sleepDeepMin`, `sleepCoreMin`, `sleepRemMin`, `sleepAwakeMin`), `AvgHRV` -> `hrvRmssd` (NEVER `hrv`), `MaxSpo2` (`<= 1 ? *100 : v`) -> `spo2Max`, `HRAvg` -> `suunto_sleep_hr_avg_bpm`, `HRMin` -> `suunto_sleep_hr_min_bpm` (NEVER `restingHr`), `SleepQualityScore` -> `suunto_sleep_quality_score`, `Feeling` -> `suunto_sleep_feeling`.
  - `/247samples/recovery`: latest sample per day; `Balance` (`<= 1 ? *100 : v`) -> `suunto_recovery_balance_pct`, `StressState` -> `suunto_stress_state`.
  - `/247/daily-activity-statistics`: `stepcount`/`stepCount` -> `steps`; `energyconsumption`/`energyConsumption` documented in joules (`÷ 4184`) -> `suunto_daily_energy_kcal` (NOT `activeKcal`, because daily energy includes basal expenditure).
- **Deletions & duplicates:** `knownWorkoutIds` tombstones (`removedIds`) are emitted ONLY on clean full scans (`since=0` without page cap truncation or partial error). Precedence stays handled by `dedupe.ts` (Apple Watch > Suunto direct > Suunto Apple Health copy; never summed).
- **Excluded data:** Never reads or stores GPS coordinates/routes, ECG, blood pressure, reproductive/menstrual data, glucose, insulin, medications, or raw usernames/emails.

## User experience & launch readiness
- Follows KROK's Connections hub + OAuth sheet pattern (`WahooSheet` / `WithingsSheet`, `.suunto` sheet only; `suunto_out` stays untouched).
- Flagged off (`SUUNTO_ENABLED=false`, testers allowlist `SUUNTO_TESTERS`) in `scripts/tasks/deploy.sh`.
- Draft privacy policy and DPIA wording in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md`; pre-launch verification checklist in `docs/integrations/LAUNCH_CHECKLIST.md`; `docs/integrations/suunto.md` and `README.md` §2 explicitly record speculative status waiting for 2ndOp Inc partner approval.
