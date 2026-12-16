# Plan: Google Health (incl. Fitbit, Pixel Watch)

Built behind `GOOGLE_HEALTH_ENABLED` (off by default), 16 Dec 2026, during the owner's overnight queue ("build it; skip mockups, screenshot and legal sign-off; draft the wording; keep it behind its flag"). Copies KROK's existing OAuth + PKCE data-in pattern (Lyfta, Withings), so no separate plan audit; the finished build was reviewed (see the PR).

## What users get
Fitbit and Pixel Watch users connect Google Health once; their AI then sees their Google Health workouts, sleep, resting heart rate, HRV, SpO2, weight and daily steps, every value labelled "Google Health" and never added to Apple Health's numbers.

## Technical approach
Official Google Health API v4 (`https://developers.google.com/health`, read 16 Dec 2026). Same shape as the Lyfta and Withings connectors:
- **Sign-in:** Google OAuth 2.0 with PKCE (S256), `access_type=offline`, `prompt=consent` (so Google always returns a refresh token), web client with a client secret (kept in Secret Manager). Scopes, all read-only: `googlehealth.activity_and_fitness.readonly`, `googlehealth.health_metrics_and_measurements.readonly`, `googlehealth.sleep.readonly`. Nutrition, ECG, location, profile and settings scopes are not requested.
- **Granular consent:** Google lets people untick scopes. KROK keeps only the granted Google Health scopes, reads only those data types, and the app says when only part was allowed (with "Connect again"). A grant with none of the three is refused and revoked.
- **Linked account check:** after the code exchange, `GET /v4/users/me/identity`; Google answers `ACCOUNT_NOT_LINKED` when the Google account has no Google Health account. KROK revokes the grant and tells the user to set up the Google Health or Fitbit app first.
- **Tokens:** encrypted with a dedicated Cloud KMS key (`googlehealth-token`, purpose `krok:googlehealth:token:v1`, bound to the uid). The runtime account can only encrypt; only `krok-googlehealth-sync` (the `googleHealthSyncTask` function) can decrypt.
- **Sync: polling every 3 hours.** Google's notifications are best-effort and need a signed subscriber endpoint, so KROK polls (simplest approach that is complete). First sync and a weekly full listing cover the last 2 years; routine syncs cover 14 days of daily values and 30 days of exercise.
  - `exercise` (pageSize 25), `sleep` (pageSize 25), `daily-resting-heart-rate`, `daily-heart-rate-variability`, `daily-oxygen-saturation`, `weight` (pageSize 100), each with an AIP-160 date filter; daily steps from `steps/dataPoints:dailyRollUp` (1-day windows, 90 days per call).
  - Each type is listed in 90-day windows (a busy Fitbit history has many short auto-detected walks); a window that does not finish within 60 pages fails the sync and writes nothing (no partial days).
  - Daily steps: a day with no steps gets no value (never an invented 0, e.g. before the user owned the device).
- **Edits and deletions:** every local date in the listed window is rewritten as one complete row; dates KROK stored before that Google no longer has are removed. Exercise IDs missing from a complete listing of the window are removed (never older ones).
- **Revoked access:** a refused refresh token, 401, or a refused permission (403) → status `needs_reconnect`, parked until the user connects again; the app shows "Connect again". KROK-side problems (missing client secret, `invalid_client`, API disabled, quota) are retried with backoff and alert the owner, never pushed onto the user. Testing-mode refresh tokens expire after 7 days at Google; that shows the same way until Google verifies the app.
- **Disconnect / account deletion:** connVersion bump (fences any running sync), purge of `ext.googlehealth.*`, then the revoke at Google (`oauth2.googleapis.com/revoke`) from the sync identity, retried by the task queue.

## Data correctness
Stored in the §2a provider area only: `ext.googlehealth.daily` and `ext.googlehealth.workout`, label `"Google Health"`. Field mapping (also in `docs/DATA_CONTRACT.md`):

| Google Health | KROK | Notes |
|---|---|---|
| `exercise.interval.startTime/endTime` | workout `s`, `e` | epoch ms |
| `exercise.activeDuration` | `dur` | seconds; falls back to end − start |
| `exercise.metricsSummary.distanceMillimeters` | `dist` | ÷ 1000 → metres |
| `exercise.metricsSummary.averageHeartRateBeatsPerMinute` | `hrAvg` | bpm |
| `exercise.metricsSummary.caloriesKcal` | `metrics.calories_kcal` | **not** `en`: Google doesn't say active vs total |
| `exercise.metricsSummary.steps`, `elevationGainMillimeters`, `activeZoneMinutes` | `metrics.steps`, `metrics.elevation_gain_m`, `metrics.active_zone_min` | |
| `exercise.exerciseType`, `displayName` | `actName` (Apple name, shared Polar mapper), `sport` | |
| steps daily roll-up `countSum` | `steps` | per local date |
| `dailyRestingHeartRate.beatsPerMinute` | `restingHr` | |
| `dailyHeartRateVariability.averageHeartRateVariabilityMilliseconds` | `hrvRmssd` | RMSSD, never `hrv` (Apple's `hrv` is SDNN) |
| `dailyOxygenSaturation.averagePercentage` / lower / upper | `spo2Avg` / `googlehealth_spo2_low_pct` / `googlehealth_spo2_high_pct` | % |
| `weight.weightGrams` | `bodyMassKg` | ÷ 1000; latest reading of the local day |
| `sleep` (main sleep, else the longest session of 3 h or more, by the local date it ends) | `sleepAsleepMin`, `sleepAwakeMin`, `sleepInBedMin`, `sleepCoreMin` (LIGHT), `sleepDeepMin`, `sleepRemMin` | naps are never added to the night |

Duplicates: the Google Health / Fitbit iPhone app can also write to Apple Health. Daily rows are only ever returned under `other_sources` (never merged into Apple Health days); workouts go through the §2a duplicate rule (Apple Watch first, then the direct provider, then a provider's Apple Health copy). Every value keeps the "Google Health" source label.

Not verified yet (no Google Health account or OAuth client in this session): exact filter syntax, page-size limits and field names on live data. They follow the official reference; the launch checklist has a real-account check before the flag is turned on.

## User experience
Connections → Google Health → one sheet (same pattern as Withings/Lyfta): three short points, **Connect Google Health** → Google's consent page → back in KROK, connected with "N days, N workouts · updated …". Errors in plain words: declined, nothing allowed, no Google Health account linked, timed out. Row line (true for KROK): "Brings in Fitbit sleep, HRV & workouts"; limitation "Needs the Google Health or Fitbit app set up". No logo is bundled yet (the row shows a "G" letter tile): adding Google's mark needs a check of Google's brand rules (noted for the owner).

Small choices made overnight (simplest safe option, KROK's existing patterns): no separate disclosure screen before Google's consent; the sheet's points serve as the in-app disclosure (Google's verification may ask for a fuller one; listed in the launch checklist). Polling instead of notifications. 2-year history like Withings.

## Rollout notes
- Like every connector: turning `GOOGLE_HEALTH_ENABLED` off hides the row from people not yet connected; existing test connections keep syncing until disconnected. Before verification, only the owner's own account goes in `GOOGLE_HEALTH_TESTERS`.
- The directory reviewer account is never offered Google Health, so no sample data was added for it (it can be added if a directory review needs to see the row).
- Provider-only metrics (`googlehealth_spo2_low_pct`, `googlehealth_spo2_high_pct`) are not in `shared/coverage.json`, the same as Withings' `withings_*` metrics: they appear only under `other_sources`.

## User value and growth impact
Fitbit and Pixel Watch are the largest wearables outside Apple and Garmin; their sleep, HRV and resting heart rate are what users ask the AI about most. Low conversion risk: one tap plus Google's own consent.

## Ship readiness (owner items, also in `LAUNCH_CHECKLIST.md`)
- **Blocking: Google verification**, including the Limited Use review. Google's API Services User Data Policy allows transfers only to provide user-facing features the user asked for; KROK passing data to the user's own AI assistant at their request must be accepted in Google's review. Until then: testing mode, at most 100 test users, refresh tokens expire after 7 days (users would have to reconnect weekly).
- **Cost decision:** restricted health scopes need a yearly CASA security assessment (about $500–4,500 a year). Owner's call.
- **OAuth client:** Google Cloud → APIs & Services: enable the Google Health API, create a Web OAuth client with redirect `https://krok-1d60a.web.app/connect/googlehealth/callback`, add the three scopes to the consent screen, add GitHub secrets `GOOGLE_HEALTH_CLIENT_ID` and `GOOGLE_HEALTH_CLIENT_SECRET`.
- **Legal text (drafted, needs the owner's approval):** privacy policy paragraph and recipient line, the Limited Use statement Google requires, DPIA entry. Drafts are in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md`, marked draft.
- Tests: `firebase/functions/test/unit/googlehealth.test.ts` (mapping, PKCE connect, granular consent, unlinked account, sync, edits/deletions, partial-scope reads, truncated listings, disconnect purge and revoke), `ios/HealthSyncTests/GoogleHealthStatusTests.swift`, screenshot test `testGoogleHealthSheet`.
- Rollout: `GOOGLE_HEALTH_TESTERS` (sha256 label list) first, then `GOOGLE_HEALTH_ENABLED=true`, both only by the owner.
