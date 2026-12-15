# Plan: Polar

Scope file: [`../polar.md`](../polar.md). Build order: step 2 #4 (README §2), after the §2a foundation (done, PR #239) and Connections screen (live). Earlier step 2 items (#2 Intervals.icu push, #3 Apple Watch planned workouts) are not done yet; the owner chose Polar next. Status: plan written, awaiting audit and owner decisions.

## What users get
- Polar athletes connect their Polar Flow account in one step from KROK's Connections screen.
- KROK imports up to 1 year of Polar history on first connect (training sessions with laps, strength sets and training load; sleep stages and Sleep Score; Nightly Recharge HRV/ANS/breathing; daily steps; weight, VO2 max, resting/max HR and thresholds; sleep/skin temperature) and refreshes automatically every 3 hours.
- Their AI assistant (Claude, ChatGPT, Gemini) sees Polar workouts in `get_workouts`, `get_workout` and `get_training_load`, and Polar daily recovery/sleep/activity metrics in `get_daily_context` under `other_sources`, always clearly credited to Polar and never mixed or double-counted with Apple Health.

## Technical approach

### Baseline and API choice: both Polar APIs (owner decision, 15 Dec 2026)
- **Official APIs verified** (`https://www.polar.com/polar-api-v4`, `https://www.polar.com/accesslink-api/`, `https://www.polar.com/en/legal/polar-api-agreement` updated 22 Aug 2025).
- Polar offers two separate OAuth APIs, and KROK connects both on one screen (matching `polar.md` and owner decision):
  - **Full history — AccessLink Dynamic API v4** (`auth.polar.com/oauth/authorize` + `auth.polar.com/oauth/token`, 7 scoped `:read` permissions, 12-hour access tokens + refresh tokens, full history by date range, 3,000 req/15 min and 100,000 req/24 h per client ID).
  - **Live sync — AccessLink API v3** (`flow.polar.com/oauth2/authorization` with `accesslink.read_all` + `polarremote.com/v2/oauth2/token` + `POST /v3/users` registration, webhooks via `POST /connect/polar/webhook` with HMAC-SHA256 `Polar-Webhook-Signature` verification, plus v3-only **Cardio Load** and **SleepWise** alertness/circadian bedtime).
- **Single-screen, two-step connect with partial states visible:**
  - Tapping "Connect Polar" runs **Full history (v4)** first, then immediately offers/runs **Live sync (v3)**. Each authorization is stored and shown independently on `PolarSheet` so cancelling step 2 leaves Full history working cleanly, and the user can connect or reconnect either one individually at any time.
  - Strictly excludes ECG (`tests:read` never requested on v4; v3 Elixir ECG endpoints never called) and personal profile/email (`profile:read` never requested on v4; v3 user-info profile fields never stored).

### Reused KROK patterns (no over-engineering)
- **OAuth connect flow** (copies `firebase/functions/src/intervals/connect.ts` & `store.ts`):
  - `startPolarConnect` callable (`{ api: 'v4' | 'v3' }`): checks `polarOffered`, rate-limits (`polar_connect_<uid>`, 20/h), creates single-use hashed `state` in `polarAttempts/{sha256(state)}` (10-minute expiry, Firestore TTL `deleteAt` 24 h later), returns Polar's authorize URL for the requested API.
  - `polarCallback` HTTP function behind Hosting rewrite `/connect/polar/callback`: consumes `state` once, exchanges `code` at the matching token endpoint (`auth.polar.com/oauth/token` for v4; `polarremote.com/v2/oauth2/token` + `POST /v3/users` registration for v3), encrypts tokens with dedicated Cloud KMS key `krok/polar-token` and unique purpose `krok-polar` bound to `uid`, updates `users/{uid}/integrations/polar` (`v4` or `v3` sub-object; for v3 also stores hashed `v3UserKey = sha256(x_user_id)` for webhook lookup), enqueues sync, redirects to `krok-connect://polar?status=ok|denied|error&api=v4|v3`.
  - `polarWebhook` HTTP function behind Hosting rewrite `/connect/polar/webhook`: handles Polar v3 `Polar-Webhook-Event: PING` (200 OK), verifies `Polar-Webhook-Signature` (HMAC-SHA256 hex against Secret Manager `polar-webhook-secret`), hashes `user_id` to look up the user's `v3UserKey`, and enqueues an immediate `polarSyncTask`.
  - `polarConnectResult` callable: returns attempt status and `PolarStatusView` (including `history` and `live` sub-states) for the signed-in `uid` only.
  - `disconnectPolar` callable: marks connection `disconnecting` (hides immediately from app/AI), calls `purgeProvider(deps, uid, 'polar', connVersion)` to delete `ext.polar.workout` and `ext.polar.daily` manifests and Parquet files for `c{<=connVersion}`, and enqueues token revocation (`DELETE /v3/users/{x_user_id}` for v3 + best-effort RFC 7009 revoke for v4).
  - Account deletion (`purgeDeps.beforeDelete` in `firebase/functions/src/index.ts`): triggers Polar disconnect/revoke alongside Strava so tokens are cleaned up and `users/{uid}` + `data/{uid}/` are deleted.
- **Scopes requested:**
  - v4 (7 scopes, read-only): `training_sessions:read sleep:read nightly_recharge:read activity:read calendar:read temperature_measurement:read sports:read` (**never** `profile:read` or `tests:read`).
  - v3: `accesslink.read_all` (Polar v3's only scope; KROK calls only Cardio Load, SleepWise, and—when v4 is not connected—exercises, sleep, Nightly Recharge and daily activity; never calls ECG or profile endpoints).
- **Token refresh and encryption:**
  - Dedicated service account `krok-polar-sync` is the only identity with KMS decrypt permission on `krok/polar-token` (same isolation as `krok-intervals-sync` and `krok-strava-push`).
  - Client secret(s) stored in Secret Manager (`polar-client-secret`, plus optional `polar-v3-client-secret` if separate Polar clients are used, and `polar-webhook-secret`), readable only by the runtime SA (for callbacks/webhooks) and `krok-polar-sync` (for token refresh/sync).
  - Before making v4 API calls, `polarSyncTask` checks `expiresAt` (12 h TTL, refresh when within 5 min of expiry) using `grant_type=refresh_token`, re-encrypts the new token pair, and saves it under the connection's `connVersion` guard.
- **Sync schedule, history import, pacing and rate limits:**
  - `polarSchedule` runs every 3 hours (`17 */3 * * *` UTC) as a safety net and for v4 polling + v3 Cardio Load / Nightly Recharge (which don't send webhooks); v3 webhooks trigger immediate syncs when new exercises, sleep or SleepWise data arrive.
  - **Initial import:** 365 days back on v4 in **progressive 30-day batches** (most recent 30 days first so the user sees data within seconds, then remaining history via `backfillCursor` chained tasks) + last 28 days of v3 Cardio Load and SleepWise.
  - **Routine sync:** last 7 days (or back to `lastSyncAt` after a gap, capped at 90 days) to catch late watch syncs, edits and deletions. When both v4 and v3 are connected, v4 is authoritative for workouts (preventing duplicate Polar workouts) and v3 enriches recent daily rows with Cardio Load and SleepWise.
  - **Two-step v4 listing (minimal API calls):**
    - `GET /sports/list`: once per sync run (cached in memory) to map Polar `sport.id` → Polar sport name → Apple `actName`.
    - `GET /training-sessions/list?from&to` (90-day chunks, no `features`): returns summaries and dates; for dates with sessions, fetch with `features=laps,strength-training-results,training-load-report` (1 day per call, paced at 150 ms).
    - `GET /nightly-recharge-results?from&to` (28-day chunks, no `features`): already includes all summary fields; no per-day calls needed.
    - `GET /sleeps?from&to` (30-day chunks, no `features`): returns dates with sleep; for those dates, fetch with `features=sleep-evaluation,sleep-score` (1 day per call).
    - `GET /activity/list?from&to` (90-day chunks, no `features`): returns dates with activity; for those dates, fetch with `features=samples` (1 day per call) to sum `stepSamples.steps`.
    - `GET /calendar/list?from&to&features=weight,physical-information` (90-day chunks): returns weight, VO2 max, resting/max HR, thresholds, FTP.
    - `GET /temperature-measurements?from&to` (90-day chunks): returns sleep skin/body temperature periods.
- **Edits, deletions, revoked access:**
  - **Edits:** Polar session ID is the row ID (`polar:<id>`), and local date `YYYY-MM-DD` is the daily row ID; `putRecords` writes newer `seq` so edits replace earlier versions (even if a workout moved to another month, handled by `query/sources.ts`).
  - **Deletions:** During a complete routine window listing (no skipped/failed calls), workouts previously stored for Polar in that window that are no longer returned by Polar are passed in `removedIds` to tombstone them. For daily metrics, each successfully fetched day's complete metric map is rebuilt from all daily endpoints (so removing one metric replaces the day without it), and `sources/store.ts` is extended with `removedDays` tombstones so any previously stored day in the window whose metrics all disappeared is removed as well.
  - **Revoked access / missing Polar consents:** HTTP 401 (`unauthorized`) or 403 (`forbidden`, including when a user withdraws mandatory Polar consents at `account.polar.com`) sets `status: 'reconnect'` and stops polling until the user signs in again. HTTP 429 backs off (`Retry-After` or 1 h).
  - **Disconnect revocation:** Polar v4 docs do not publish a token revocation endpoint; on disconnect KROK immediately purges all Polar data and deletes the encrypted tokens after a best-effort RFC 7009 revoke attempt (`POST https://auth.polar.com/oauth/revoke`), and the Polar sheet notes users can also remove KROK at `account.polar.com`.

## Data correctness
- **Storage (§2a foundation):** writes exclusively via `firebase/functions/src/sources/store.ts` into `ext.polar.workout` and `ext.polar.daily` under `c{connVersion}` folders, guarded by `generation`, `deleting` and `connVersion`. Never touches Apple Health tables (`HKWorkoutTypeIdentifier`, `_daily`, `_hourly`).
- **Source attribution (Polar API License §3.1.5 + KROK contract):** every workout has `source: "Polar"`, `source_kind: "service"`; every daily row appears under `other_sources: [{ source: "Polar", days | periods }]`. Never merged or added to Apple Health.
- **Duplicates and precedence:** handled automatically by `firebase/functions/src/query/dedupe.ts` (Apple Watch > Polar direct > Polar Flow's Apple Health copy). If Polar Flow also writes workouts to Apple Health, the direct Polar record (tier 1) wins over Polar Flow's Apple Health copy (tier 2), while an Apple Watch recording (tier 0) wins over Polar and attaches Polar's extra `laps`, `sets` and `metrics` under `other_recordings`.
- **Excluded sensitive data:** ECG (`tests:read`), profile/contact info (`profile:read`), reproductive health, glucose, insulin, blood pressure and medications are never requested or stored.

### Field-by-field mapping (documented in `docs/DATA_CONTRACT.md`)

**Workouts (`ext.polar.workout`, id = `polar:<identifier.id>`):**
| Polar v4 field | KROK `SourceWorkout` field | Unit / rule |
|---|---|---|
| `identifier.id` | `providerId` | string (sanitized to `EXT_ID_RE`) |
| `startTime` | `s` | ISO 8601 → UTC epoch ms (using `timezoneOffsetMinutes` if no offset in string) |
| `stopTime` (or `s + durationMillis`) | `e` | UTC epoch ms |
| `durationMillis` | `dur` | ms ÷ 1000 → seconds |
| `distanceMeters` | `dist` | metres |
| `calories` | `en` | kcal |
| `hrAvg`, `hrMax` | `hrAvg`, `hrMax` | bpm |
| `sport.id` (via `/sports/list`) | `sport` / `actName` | Polar's own name in `sport`; mapped to closest Apple activity name in `actName` (matching `dedupe.ts` families; unmapped → `"Other"`) |
| `product.modelName` | `device` | e.g. `"Polar Vantage V3"` |
| `exercises[].laps` | `laps` | Polar lap duration (s), distance (m), avg/max HR (bpm), ascent/descent (m) |
| `exercises[].strengthTrainingResults` | `sets` | exercise name, reps, weightKg, durationSec |
| `trainingLoad`, `trainingBenefit`, `recoveryTimeMillis`, `runningIndex`, `ascentMeters`, `descentMeters`, `trainingLoadReport` | `metrics` | Polar's own names with units: `polar_training_load`, `polar_training_benefit`, `polar_recovery_time_min`, `polar_running_index`, `polar_ascent_m`, `polar_descent_m`, `polar_cardio_load`, `polar_muscle_load`, `polar_perceived_load` |

**Daily metrics (`ext.polar.daily`, id = local date `YYYY-MM-DD`, sleep/recharge dated by the morning they end = `sleepDate` / `sleepResultDate`):**
| Polar v4 source & field | KROK `SourceDay.m` key | Unit / rule |
|---|---|---|
| `/sleeps` `sleepEvaluation.asleepDuration` | `sleepAsleepMin` | ISO duration / seconds → minutes |
| `/sleeps` `sleepEvaluation.phaseDurations.{deep,rem,light,wake}` | `sleepDeepMin`, `sleepRemMin`, `sleepCoreMin`, `sleepAwakeMin` | minutes (Polar "light" maps to KROK `sleepCoreMin`) |
| `/sleeps` `sleepScore.sleepScore` | `polar_sleep_score` | Polar score (0–100, own name) |
| `/sleeps` `sleepEvaluation.analysis.efficiencyPercent` | `polar_sleep_efficiency_pct` | percent |
| `/sleeps` `sleepEvaluation.analysis.continuityIndex` | `polar_sleep_continuity` | Polar index (1–5) |
| `/nightly-recharge-results` `meanNightlyRecoveryRmssd` | `hrvRmssd` | ms — **always `hrvRmssd`, never `hrv` (SDNN)** |
| `/nightly-recharge-results` `meanNightlyRecoveryRri` | `polar_nightly_rri_ms` | ms |
| `/nightly-recharge-results` `meanNightlyRecoveryRespirationInterval` | `respiratoryRate` | breaths/min (60,000 ÷ interval ms, only when > 0) |
| `/nightly-recharge-results` `ansStatus`, `ansRate`, `recoveryIndicator`, `recoveryIndicatorSubLevel` | `polar_ans_status`, `polar_ans_rate`, `polar_recovery_indicator`, `polar_recovery_sub_level` | Polar's own scores |
| `/activity/list` `activitiesPerDevice[].activitySamples[].stepSamples` | `steps` | single-device selection (never sum across devices): deduplicate overlapping time buckets within each device by taking max per minute, then pick the one device with the most active step minutes (tie-break: highest total steps, then lexicographically smallest `deviceId`); never added to Apple Health |
| `/calendar/list` `weight.value` / `physicalInformation.weight` | `bodyMassKg` | kg (latest entry of the day) |
| `/calendar/list` `physicalInformation.restingHeartRate` | `restingHr` | bpm |
| `/calendar/list` `physicalInformation.vo2Max` | `vo2max` | mL/kg/min |
| `/calendar/list` `physicalInformation.{maximumHeartRate,aerobicThreshold,anaerobicThreshold,functionalThresholdPower}` | `polar_max_hr_bpm`, `polar_aerobic_threshold_bpm`, `polar_anaerobic_threshold_bpm`, `polar_ftp_w` | Polar's own profile values |
| `/temperature-measurements` sleep skin temp mean | `polar_skin_temp_c` | °C (mean of samples in sleep measurement period) |

Note: `get_hourly_series`, `get_recovery` and `assess_race_readiness` stay Apple Health only in v1 (matching `foundation.md`). Raw workout streams (`ext.polar.wstream`) are not built in v1 — `get_workout` already states no raw streams are stored for service workouts yet.

## User experience and design
- **Connections screen (`ServiceCatalog.swift`):** Polar row moves from `notYet` ("Request") to `builtIn(.polar)` when `POLAR_ENABLED` is on (or for `POLAR_TESTERS`).
  - Role (when connected): `"Brings in your workouts, sleep and recovery"`
  - Limitation line (before connecting, true for KROK): `"Updates every few hours · 1 year of history"`
  - Tile: neutral letter tile `"P"` (Polar API License §7.4 prohibits using the Polar logo without specific written consent; keeps us compliant without waiting on brand approval).
- **Polar sheet (`PolarSheet.swift`):** reuses the exact approved `IntervalsSheet` layout (KROK's Form, `Theme.swift` typography, `PillButtonStyle`, `confirmationDialog` for Disconnect):
  - Title: `"Polar"`
  - Not connected: intro line + 3 plain bullets ("Sign in on Polar's own page. KROK never sees your password.", "KROK reads your workouts, sleep, Nightly Recharge, activity and body stats. Never ECG or your email.", "Stored encrypted in the EU, deleted when you disconnect.") + `"Connect Polar"` pill button.
  - Connected: green checkmark (or spinner while syncing / orange warning if reconnect needed), status line (`"Syncing your Polar history…"` / `"X workouts · updated Y ago"` / `"Polar ended KROK's access. Connect again to keep syncing."`), `"Disconnect Polar"` destructive button, footer noting Polar AccessLink read-only connection and `account.polar.com`.
- **No new mockup needed:** `PolarSheet` uses the identical layout of the approved `IntervalsSheet`, and `ConnectionsView` already has the Polar row. Screenshots of Connections (with Polar connectable & connected) and `PolarSheet` (connect, connected, reconnect) will be added to `ScreenshotUITests.swift` and sent to the owner before merge.

## User value and growth impact
Polar is one of the top-requested wearables (strong in Europe and endurance sports) and the first direct wearable integration on KROK's new multi-source foundation. It brings Polar-native recovery metrics (Nightly Recharge RMSSD/ANS, Sleep Score, Polar training load) that Apple Health doesn't capture, and proves the end-to-end data-in pipeline for Concept2, Wahoo, Garmin and others.

## Ship readiness
- **Polar API License Agreement (updated 22 Aug 2025, read in full):**
  - No AI or machine learning restriction.
  - §2.2 bars creating a competing service; KROK extends the Member's experience by letting them ask their own AI about their training.
  - §3.1.1 allows sharing Data pursuant to explicit Member authorization and GDPR (covered by Polar connect sheet + per-assistant consent).
  - §3.1.5 requires crediting Polar as source (covered by `source: "Polar"` and `other_sources` in every AI answer).
  - §3.1.6 requires informing the Member that KROK collects and stores Data (covered by connect sheet + Privacy Policy).
  - §3.3 requires revoking/deleting tokens on disconnect (covered).
  - §8.3 allows Polar to suspend/terminate access at any time; §13.7 Finnish law / Oulu arbitration.
- **Legal text (for owner approval before turning flag on):**
  - `docs/legal/PRIVACY_POLICY.md`: add Polar Electro Oy (Finland, EU — no non-EU transfer) under Optional extras and Who sees your data, naming the data read (workouts, sleep, Nightly Recharge, activity, physical stats, temperature; never ECG or profile/email) and deletion on disconnect.
  - `docs/legal/DPIA.md`: add a Polar connection subsection (KMS isolation, scopes, non-ECG exclusion, Polar license terms).
  - `docs/legal/HEALTHKIT_SHARING.md`: note Polar data is stored separately from Apple Health and never mixed into HealthKit totals.
- **AI tool descriptions (`firebase/functions/src/mcp/server.ts`):**
  - Update `SERVER_INSTRUCTIONS`, `get_workouts`, `get_workout` and `get_daily_context` descriptions to stay service-neutral (mentioning Apple Health and connected services, and that each value carries its source). Note: changing MCP tool descriptions requires a ChatGPT directory re-review once KROK's listing is submitted (KROK's listing is not submitted yet, so updating now before submission avoids an extra re-review).
- **Feature flag:** `POLAR_ENABLED` (default `false`) and `POLAR_TESTERS` (owner's label) in `scripts/tasks/deploy.sh`. Hides the connect option when off; existing connections keep syncing while connected.
- **Monitoring:** `polar problem` log line + Cloud Monitoring alert `"Polar sync needs attention"` in `scripts/tasks/monitoring.sh` and `docs/ALERTS.md`.
- **Provisioning (`scripts/tasks/provision.sh`):** KMS key `polar-token`, decrypt-only SA `krok-polar-sync`, Secret Manager `polar-client-secret` (from GitHub secret `POLAR_CLIENT_SECRET`), Firestore TTL `deleteAt` on `polarAttempts`.
- **Reviewer account & synthetic monitor:**
  - `prepare-reviewer.mjs`: add sample Polar workouts and daily rows (no tokens, `sample: true`, reseed replaces only Polar's sample) so reviewers can see Polar in Connections and AI answers without a live Polar account.
  - Synthetic monitor (`synthetic-*`): never offered a live connection (`polarOfferedTo` returns `false`).
- **Tests:**
  - Server unit tests: Polar v4 client (fake JSON responses, token refresh, 401/403/429 handling, schema change detection), mappers (workouts, laps, sets, sports→Apple `actName`, sleep, Nightly Recharge RMSSD→`hrvRmssd`, activity steps, calendar, temperature, no ECG/profile), OAuth connect/callback/state replay/disconnect + `purgeProvider` fencing, progressive backfill & routine sync + deletions, `get_workouts`/`get_workout`/`get_daily_context` with Polar + Apple Health dedupe.
  - iOS unit tests: `ServiceCatalog` state for Polar (flag off → Request, flag on → Connect, connected, syncing, reconnect), `PolarStatus` decoding.
  - iOS UI screenshot tests: `PolarSheet` (not connected, connected, reconnect) and `ConnectionsView` with Polar.
- **Owner tasks (only the owner can do):**
  1. Create a free Polar AccessLink client at `https://admin.polaraccesslink.com` (redirect URI: `https://krok-1d60a.web.app/connect/polar/callback`), accept Polar's API Limited License Agreement, and add `POLAR_CLIENT_ID` and `POLAR_CLIENT_SECRET` as GitHub repository secrets.
  2. Approve the Polar privacy policy / DPIA wording and the decisions below.
  3. Test with a real Polar account on their iPhone before turning `POLAR_ENABLED=true` for everyone.
- **Definition of done:** All applicable §3 checklist items ticked, server lint/typecheck/tests green, iOS quick build + `ios-ci` green, screenshots sent to owner, merged and deployed, `polar.md` and `README.md` §2 updated. Real-account production check reported honestly as pending owner's Polar client credentials and test.

## §3 checklist items that apply
- [ ] Polar API Limited License Agreement read in full; no AI restriction; crediting, storage notice and token deletion satisfied.
- [ ] Dedicated Cloud KMS key (`polar-token`), unique `KmsCrypter` purpose (`krok-polar`), decrypt-only SA (`krok-polar-sync`), client secret in Secret Manager, Firestore TTL on `polarAttempts` in `scripts/tasks/provision.sh`.
- [ ] OAuth: single-use hashed `state`, in-app `ASWebAuthenticationSession` with `krok-connect://polar` callback, Hosting rewrite `/connect/polar/callback`, only needed `:read` scopes (no `profile:read`, no `tests:read`).
- [ ] Scheduled 3-hour sync with progressive 1-year backfill, pacing under Polar's rate limits, edits, deletions and 401/403 reconnect state.
- [ ] Feature flag `POLAR_ENABLED=false` (and `POLAR_TESTERS`) in `scripts/tasks/deploy.sh`.
- [ ] `polar problem` alert in `scripts/tasks/monitoring.sh` and `docs/ALERTS.md`.
- [ ] Disconnect + account deletion revoke/delete tokens and call `purgeProvider` to delete all Polar records (never for reviewer account).
- [ ] Data-in stored via `sources/store.ts` (`ext.polar.workout`, `ext.polar.daily`), field-by-field mapping in `docs/DATA_CONTRACT.md`, RMSSD in `hrvRmssd`, every row source-labelled, never merged with Apple Health, no excluded sensitive categories.
- [ ] MCP tool descriptions updated to be service-neutral and state source attribution.
- [ ] Reviewer account sample Polar data in `prepare-reviewer.mjs` (reseed touches only Polar's sample); synthetic monitor never offered live Polar.
- [ ] Unit tests with recorded fake Polar v4 responses; no real credentials.
- [ ] iOS `PolarSheet` + Connections row + screenshots in `ScreenshotUITests.swift`.
- [ ] Privacy policy, DPIA and HealthKit-sharing text drafted in `docs/legal/` for owner approval.
- [ ] `docs/integrations/polar.md` Status/Log and `docs/integrations/README.md` §2 updated.

## Decisions for the owner (with recommendation)
1. **Use Polar AccessLink v4 only (one sign-in, 3-hour automatic sync) instead of two sign-ins (v3 + v4).** Recommended: one-tap connect, up to 1 year of history plus ongoing sync, and strict privacy scopes that never ask for email/profile or ECG. Trade-off: updates arrive every ~3 hours instead of instant webhooks, and SleepWise / standalone daily Cardio Load (v3-only) are skipped in v1.
2. **Use a neutral `"P"` tile for Polar in Connections (no Polar logo).** Recommended: Polar's API agreement §7.4 prohibits using Polar's logo without written consent.
3. **Approve the Polar API Limited License Agreement summary and Privacy Policy / DPIA additions** (Polar Electro Oy is in Finland/EU, so no non-EU data transfer).
4. **Create the free Polar AccessLink client at `admin.polaraccesslink.com`** when ready to test on a real Polar account, and add `POLAR_CLIENT_ID` / `POLAR_CLIENT_SECRET` to GitHub secrets (we can build and merge everything behind `POLAR_ENABLED=false` now).

## Audit
- **Plan audit** by Codex (automatic review, 15 Dec 2026): two P2 findings, both accepted and fixed:
  1. **Deleted daily metrics:** `sources/store.ts` only tombstoned workouts (`removedIds`). Extended `sources/store.ts` with `removedDays` tombstones so days whose metrics all disappear are removed as well.
  2. **Multi-device Polar steps:** Polar's `/activity/list` returns `activitiesPerDevice`, so summing across devices would double-count steps. Added single-device selection (per-minute deduplication within each device, then pick the one device with the most active step minutes) with unit test coverage.
- **Build audit** by Codex (automatic review, 15 Dec 2026): five findings (2 P1, 3 P2), all five accepted and fixed:
  1. **P1 – v3-only out-of-window days overwriting earlier v4 days:** Restricted merged days to `[windowStartDay, windowEndDay)` when v4 succeeds and skipped v3 during older v4 backfill chunks so v3 never overwrites earlier complete v4 days.
  2. **P1 – Concurrent v4/v3 connect clobbered by in-flight sync:** Added `authVersion` to `PolarConnection`/`PolarGuard` (incremented on `connectV4`, `connectV3`, and `beginDisconnect`) so stale sync writes are discarded without overwriting newly connected credentials.
  3. **P2 – Account deletion skipped Polar revoke because `user.deleting` blocked `lease()`:** Passed encrypted `revokeTokens` from `beginDisconnect` into `polarSyncTask` on account deletion (with `throwOnQueueError: true`), revoking directly via `revokePolarTokens`.
  4. **P2 – Partial reconnect stopped syncing the healthy half:** Updated `dueConnections` to keep scheduling connections where either `v4` or `v3` is still healthy.
  5. **P2 – Routine sync inflated `conn.workouts`/`conn.days`:** Computed distinct `addedWorkouts`/`addedDays` against existing records in the synced window.
Nothing rejected.

## Log
- 15 Dec 2026: Polar API v4 + v3 docs and Polar API Limited License Agreement (22 Aug 2025) read in full; plan written and audited by Codex (2 P2 findings, both fixed).
- 15 Dec 2026: Owner chose two Polar sign-ins (Full history v4 + Live sync v3), actual Polar logo, and approved the Polar terms/legal text. Built server + iOS + docs + tests.
- 15 Dec 2026: Codex build audit found 5 issues (2 P1, 3 P2); all 5 fixed with regression tests.
