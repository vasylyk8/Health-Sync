# Daily wellness to coach platforms plan

**Status:** Built for Intervals.icu behind `WELLNESS_EXPORT_ENABLED=false` (off by default).
**Owner pre-decisions (15 Dec 2026):** Include resting heart rate, HRV, and SpO2, **all off by default per platform**.

## Technical approach
- **First coach platform:** **Intervals.icu** (the first approved coach platform; `Needs first: Intervals.icu`). Future coach platforms (Final Surge, TrainingPeaks, Runalyze, TrainAsONE) will plug into the same per-metric off-by-default model once approved.
- **Feature flag:** `WELLNESS_EXPORT_ENABLED=false` (allowlist `WELLNESS_EXPORT_TESTERS`) in `scripts/tasks/deploy.sh` and `firebase/functions/src/index.ts`.
  - When off for an account: OAuth does not ask for `WELLNESS:WRITE`, `IntervalsSheet` does not show the Daily wellness section, and no wellness data is sent.
  - When on for an account: OAuth asks for `CALENDAR:READ,ACTIVITY:WRITE,WELLNESS:WRITE`. The athlete may untick `WELLNESS:WRITE` on Intervals.icu's consent screen; if unticked, the wellness section explains it is off and offers **Connect again**.
- **Provider API (Intervals.icu):** `PUT https://intervals.icu/api/v1/athlete/0/wellness/{YYYY-MM-DD}?localDate={YYYY-MM-DD}` with `Authorization: Bearer <token>` and JSON body containing ONLY the enabled metrics present for that day (never `null`, so existing manual/other-app entries on Intervals.icu are never overwritten).
- **Execution & security:** Runs inside the existing `intervalsSyncTask` on the decrypt-only service account (`krok-intervals-sync`, KMS key `intervals-token`, purpose `krok-intervals`), scheduled every 3 hours (and triggered immediately when a user turns on a wellness toggle). Memory bumped to `1GiB` for DuckDB Parquet reads. No new KMS keys, service accounts, or Cloud Tasks queues needed.
- **Idempotency:** Tracks `wellnessSent: Record<string, string>` (date → deterministic SHA-256 hash of sent payload, capped at 14 days) on `users/{uid}/integrations/intervals`. Reads the last 3 local calendar days of Apple Health `daily` rows and `PUT`s only days whose enabled metrics changed since the last send.

## Data correctness
- **Source:** Apple Health `daily` rows only (`type: 'daily'`, `core` category). Never merges or sends data imported from other external services (`ext.*`).
- **Field-by-field mapping:**
  - `restingHr` (bpm) → `restingHR` (rounded integer bpm, sanity-checked `20..220`)
  - `hrv` (Apple Health SDNN in ms) → `hrvSDNN` (rounded to 1 decimal place ms, sanity-checked `1..500`). **Never** mapped to Intervals.icu's `hrv` field, which expects RMSSD.
  - `spo2Avg` (percentage `0–100`, already scaled ×100 from HealthKit's `0–1` fraction on upload) → `spO2` (rounded to 1 decimal place %, sanity-checked `50..100`).
- **Privacy exclusions:** Never reads or sends glucose, insulin, ECG, blood pressure, reproductive health, or medications.

## User experience & design
- Per-metric switches live inside `IntervalsSheet` under a **Daily wellness** section (only visible when `WELLNESS_EXPORT_ENABLED` is offered):
  - **Resting heart rate** (off by default)
  - **HRV (SDNN)** (off by default)
  - **Blood oxygen (SpO2)** (off by default)
- Changes save atomically through `IntervalsSheet`'s existing Save / Cancel toolbar.

## User value and growth impact
Gives athletes and coaches on Intervals.icu daily recovery context (resting HR, HRV SDNN, SpO2) alongside their Apple Watch workouts without needing a separate sync app or Apple Shortcut.

## Ship readiness
- Feature flag: `WELLNESS_EXPORT_ENABLED=false` in `scripts/tasks/deploy.sh`.
- Draft Privacy Policy and DPIA wording added in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md`.
- Pre-launch verification steps added to `docs/integrations/LAUNCH_CHECKLIST.md`.
- Unit tests in `firebase/functions/test/unit/intervals-wellness.test.ts` and `ios/HealthSyncTests/IntervalsWellnessTests.swift`; screenshot test `testIntervalsWellnessSheet` in `ScreenshotUITests.swift`.
