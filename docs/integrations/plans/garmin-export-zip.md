# Garmin Connect (export ZIP) — plan

> **Status:** Implemented behind `GARMIN_EXPORT_ENABLED=false` (PR #279; `GARMIN_EXPORT_TESTERS=be6b008f`). Live Garmin Health & Activity API access in [`garmin.md`](../garmin.md) remains `Applied`.

---

## 1. Goal and non-goals

- **Goal:** Give Garmin users a clean, fast, privacy-safe way to bring their full historical Garmin Connect training, sleep, HRV, resting heart rate, body composition, VO2 max, and training load into KROK today by importing a Garmin GDPR account export `.zip` directly on their iPhone (`GarminSheet`), without scraping `connect.garmin.com` credentials or waiting on Partner API approval.
- **Non-goals:**
  - Never asks for a Garmin Connect username/password or runs unofficial `garminconnect` cookies/APIs (banned by Garmin Connect Terms).
  - Never sends raw `.zip` archives, `.fit` files, raw GPS tracks, or prohibited health/identity categories off the iPhone.
  - Never changes `shared/coverage.json` or `Apple Health` Parquet tables — writes strictly into `ext.garmin.workout` and `ext.garmin.daily` via `firebase/functions/src/sources/store.ts` (`label: "Garmin Connect"`).
  - Keeps `GARMIN_EXPORT_ENABLED=false` in production until real-export verification, legal wording review, and real-iPhone testing are signed off in `docs/integrations/LAUNCH_CHECKLIST.md`.

---

## 2. Pattern & first-of-kind note

This is KROK's **first on-device archive importer** (all prior Step 2/3 data-in integrations call cloud OAuth APIs from Cloud Functions). Because Garmin's official GDPR account export is a single user-downloaded `.zip` file containing nested `.fit.zip` workout archives and personal JSON summaries:
1. The iPhone reads the security-scoped `.zip` locally using pure Swift (`ZipArchive`, `FITSessionDecoder`, `GarminExportParser`) with **zero new third-party SPM dependencies** (reusing Apple `Compression` `COMPRESSION_ZLIB`).
2. Strict allowlist + denylist filtering happens **on the iPhone before any network call**, and the server re-validates every submitted field and metric key against an explicit allowlist + denylist before writing to `sources/store.ts`.

---

## 3. Data flow & backend callables

1. On-device parse & validate first: the iPhone streams the `.zip`, enforces safety limits, filters out prohibited entries, merges daily metrics per `calendarDate` and matches FIT sessions to summarized activities in memory, and confirms `workouts.length + days.length > 0` **before** contacting the server. (A corrupt, empty, or non-Garmin archive aborts locally without bumping `connVersion` or touching any previously imported data.)
2. `startGarminImport({})` -> verifies `GARMIN_EXPORT_ENABLED` / tester flag, reads `users/{uid}.generation`, increments `users/{uid}/integrations/garmin.connVersion` (`status: "importing"`, resetting counters for the new connection version), returns `{ connVersion }`.
3. `uploadGarminExportBatch({ connVersion, workouts?, days?, window? })` -> chunked upload bounded by BOTH item count and serialized JSON byte ceiling (`<= 150` workouts or `<= 365` days and `<= 256 KiB` JSON per iPhone call; server rejects `> 500` workouts or `> 1000` days per call). Server runs `validate.ts` (strict schema, range bounds, allowlist/denylist) and calls `putRecords` with `provider: "garmin"`, `label: "Garmin Connect"`, `connVersion`, and `generation`, returning `{ writtenWorkouts, writtenDays }`. Track which kinds (`workouts`, `days`) received records under this `connVersion`.
4. `finishGarminImport({ connVersion, skippedFiles })` -> runs a Firestore transaction verifying `users/{uid}` exists (`!deleting`, `generation` unchanged) and `integrations/garmin` still has `connVersion === req.connVersion && status === "importing"`. Computes `earliestDay`/`latestDay` from uploaded batches, clears prior `v < connVersion` manifests only for any kind (`workout` or `daily`) that had 0 batches uploaded in `connVersion` (`meta.deleteManifestUpTo(uid, type, connVersion - 1)`), deletes storage folders for `v < connVersion`, sets `status: "ready"`, `lastSyncAt: now`, and returns `GarminStatusView`.
5. `disconnectGarmin({})` -> **ungated by `GARMIN_EXPORT_ENABLED`** so users can always delete imported data (`PRIVACY_POLICY.md`). Transitions `users/{uid}/integrations/garmin` to `status: "disconnecting"` (or falls back to listing `data/{uid}/ext.garmin.*/c*` prefixes if the doc was already partially removed), calls `purgeProvider(sourceDeps, uid, "garmin", purgeVersion)`, and deletes `users/{uid}/integrations/garmin` only after `purgeProvider` succeeds so retries remain idempotent. `garminBeforeDelete` cleans up on account deletion.

### Storage & concurrency fencing & archive staleness
- Re-importing an updated export bumps `connVersion` only after local ZIP parsing succeeds with `> 0` records. In `sources/store.ts`, `connVersion` fencing replaces the prior version's manifest for each kind on its first batch of the new `connVersion`; failed or abandoned imports in `status: "importing"` transition to `status: "error"` after 10 minutes so the UI never hangs indefinitely and prompts the user to re-import cleanly.
- In `firebase/functions/src/query/common.ts`, static `ext.garmin.*` archives older than 24 h emit an accurate note explaining that `ext.garmin.*` comes from a Garmin Connect export archive (and newer workouts won't appear until the user imports a newer export), rather than claiming KROK polls Garmin Connect every few hours.

---

## 4. Export ZIP parsing, merge precedence & unit mapping (`GarminExportParser.swift`)

Optional `<uuid>_1/` top-level folder prefix is stripped; files are matched case-insensitively beneath `DI_CONNECT/`. All 6 daily JSON families are merged **per `calendarDate` on-device** BEFORE chunking `days` into batches (`DATA_CONTRACT.md`: *"The newest version of a day replaces the whole day"*), using deterministic precedence independent of ZIP entry order:

1. **Daily UDS (`DI-Connect-Aggregator/UDSFile_*.json`):**
   - `calendarDate` (`YYYY-MM-DD`)
   - `totalSteps` -> `steps`
   - **`currentDayRestingHeartRate`** -> `restingHr` (**CRITICAL:** NEVER use `restingHeartRate`, which is Garmin's 7-day rolling average; map `restingHeartRate` -> `garmin_rhr_7d_avg_bpm` instead)
   - `activeKilocalories` -> `activeKcal`
   - `bmrKilocalories` -> `basalKcal` (ONLY when directly present and non-negative; never derived by arithmetic); `totalKilocalories` -> `garmin_total_kcal`
   - `totalDistanceMeters` -> `garmin_distance_m`
   - `minHeartRate` / `maxHeartRate` -> `hrMin` / `hrMax`
   - `averageSpo2` -> `spo2Avg`, `lowestSpo2` -> `spo2Min`
   - `moderateIntensityMinutes` -> `garmin_moderate_min`, `vigorousIntensityMinutes` -> `garmin_vigorous_min`
   - `allDayStress.aggregatorList[type == "TOTAL"]` -> `garmin_stress_avg`, `garmin_stress_max` (ignore negative Garmin sentinel values `< 0`)
   - `bodyBattery.bodyBatteryStatList` (`HIGHEST`/`LOWEST`) + `chargedValue`/`drainedValue` -> `garmin_body_battery_high`, `garmin_body_battery_low`, `garmin_body_battery_charged`, `garmin_body_battery_drained`

2. **Sleep (`DI-Connect-Wellness/*_sleepData.json`):**
   - Skip `UNCONFIRMED`, `OFF_WRIST`, `NO_DATA`, and zero-duration placeholders (`deep + light + rem + awake <= 0`). When multiple confirmed sessions share `calendarDate` (wake-up morning), keep the main/longest sleep (`deep + light + rem`).
   - `deepSleepSeconds` ÷ 60 -> `sleepDeepMin`, `lightSleepSeconds` ÷ 60 -> `sleepCoreMin`, `remSleepSeconds` ÷ 60 -> `sleepRemMin`, `awakeSleepSeconds` ÷ 60 -> `sleepAwakeMin`, and sum of deep + light + rem -> `sleepAsleepMin`.
   - `averageRespiration` -> `respiratoryRate` (takes precedence over Health Status)
   - `averageSpO2Value` -> `spo2Avg` (only if not already set from UDS); `lowestSpO2Value` -> `spo2Min` (only if not already set from UDS)
   - `sleepScores.overallScore` -> `garmin_sleep_score`, `avgSleepStress` -> `garmin_sleep_stress_avg`

3. **Health Status (`DI-Connect-Wellness/*_healthStatusData.json`):**
   - `metrics[]` entries (deterministic lowest precedence behind UDS/Sleep for shared metrics):
     - `HRV` -> **`hrvRmssd`** (NEVER `hrv`, which KROK reserves strictly for SDNN ms)
     - `SPO2` -> `spo2Avg` (only if not set by UDS or Sleep)
     - `SKIN_TEMP_C` -> `garmin_skin_temp_c` (document in `LAUNCH_CHECKLIST.md` to confirm absolute °C vs baseline offset on a real ZIP)
     - `RESPIRATION` -> `respiratoryRate` (only if not set by Sleep)

4. **Body Composition (`DI-Connect-Wellness/*_userBioMetrics.json`):**
   - Separate weight entries from `lactateThreshold.heartRate` so a scale weigh-in never drops an independent threshold entry for the same `calendarDate`.
   - Weight precedence per `calendarDate`: `INDEX_SCALE > MANUAL > USER_SETTING > CHANGE_LOG`, breaking ties by latest timestamp (`metaData.calendarDate` / `timestampGMT` / `samplePk`).
   - **Grams -> kg (÷ 1000):** `weight.weight` -> `bodyMassKg`, `weight.muscleMass` -> `garmin_muscle_mass_kg`, `weight.boneMass` -> `garmin_bone_mass_kg`.
   - `weight.bodyFat` -> `bodyFatPct`, `weight.bodyWater` -> `garmin_body_water_pct`, `weight.bmi` -> `bmi`.
   - `lactateThreshold.heartRate` -> `garmin_lthr_bpm`.

5. **VO2 Max & Training Load (`DI-Connect-Metrics/*MetricsMaxMetData*.json`, `*MetricsAcuteTrainingLoad*.json`):**
   - `vo2MaxValue` -> `vo2max`, `fitnessAge` -> `garmin_fitness_age`
   - `dailyTrainingLoadAcute` -> `garmin_load_acute`, `dailyTrainingLoadChronic` -> `garmin_load_chronic`, `dailyAcuteChronicWorkloadRatio` -> `garmin_acwr`, `acwrStatus` -> `garmin_acwr_status`

6. **Workouts (`DI-Connect-Fitness/*summarizedActivities*.json` + `DI-Connect-Uploaded-Files/*.zip` or `DI-Connect-Fitness-Uploaded-Files/*.zip`):**
   - JSON unit conversions: `duration` / `elapsedDuration` / `movingDuration` / `hrTimeInZone_1..5` **ms ÷ 1000 -> s**; `distance` / `elevationGain` / `elevationLoss` **cm ÷ 100 -> m**; `avgSpeed` / `maxSpeed` **cm/ms × 10 -> m/s**. Map Garmin `activityType.typeKey` & FIT `sport`/`sub_sport` to canonical Apple `actName` strings (`Running`, `Cycling`, `Pool Swim` / `Swimming`, `Walking`, `Hiking`, `Traditional Strength Training`, etc.) so `dedupe.ts` deduplicates against Garmin Connect's Apple Health copy.
   - **Calories safety rule (DATA CORRECTNESS):** Known Garmin exports vary between kcal and kJ in `summarizedActivities.json` `calories`. Therefore, **do NOT map JSON `calories` into `en`**. Populate workout `en` (kcal) **only** from a matched single-session decoded FIT `session.total_calories` (`file_id.type == 4` activity files only; non-activity FIT files skipped). If a FIT file contains multiple `session` messages (multisport), do not attach a single leg's calories to the parent summary; emit/match safely per leg or leave `en` unset and verify on a real ZIP (`LAUNCH_CHECKLIST.md`).
   - **FIT matching & privacy:** Match FIT archives 1-to-1 to summarized activities by filename activity ID first, else unique closest **UTC** start time within `±120 s` (`FIT epoch 631065600 + start_time` vs `startTimeGmt`), or emit standalone FIT activity records (`fit-<sha256_16>`). Decode ONLY `file_id`, `session`, and `lap` summary fields using per-definition endianness, valid base-type sentinel filtering (`0xFF`/`0xFFFF`/`0xFFFFFFFF`/`0x7F`/`0x7FFF`/`0x7FFFFFFF`), compressed-timestamp rollover, and clean byte-skipping of developer fields (`0x20`) without emitting developer-field payloads. **Explicitly drop FIT `start_position_*`/`end_position_*`/`nec_*`/`swc_*`, JSON coordinates (`startLatitude/Longitude`, `endLatitude/Longitude`, `locationName`), and user free-text `activityName`.**

---

## 5. Prohibited & safety filters (phone + server)

- Never read or accept: `*ecg*`, `*blood*pressure*` / `*BloodPressure*`, `*menstrual*`, `*pregnancy*`, `*reproductive*`, `*glucose*`, `*insulin*`, `*medication*`, PII profile JSONs (`name`, `email`, `address`, `birthDate`, `phone`), free-text titles/notes, or GPS coordinates/locations.
- Phone counts skipped prohibited/unsupported files as an aggregate integer (`skippedFiles`) only — never logs filenames or health values. Server re-validates all workouts/days against strict allowlist + denylist regexes and numeric bounds.
- ZIP archive protection: streaming `FileHandle` central-directory reader; rejects traversal (`..`, `\`, leading `/`), nesting depth `> 1` (only 1-level inner `.zip` under `DI-Connect-*Uploaded-Files/*.zip`), `> 50,000` entries, **actual inflated bytes `> 64 MiB` per entry** or `> 512 MiB` cumulative archive inflated bytes; verifies CRC-32; releases per-entry buffers immediately.

---

## 6. Files touched

- **Server:** `firebase/functions/src/garmin/{types,validate,store,connect}.ts`, `firebase/functions/src/query/common.ts`, `firebase/functions/src/index.ts`, `firebase/functions/src/analytics/contract.ts`, `scripts/tasks/{deploy,monitoring}.sh`, `docs/ALERTS.md`, `firebase/functions/scripts/{prepare-reviewer,verify-reviewer-dataset}.mjs`, `firebase/functions/test/unit/garmin-export.test.ts`
- **iOS:** `ios/HealthSync/Garmin/{ZipArchive,FITSessionDecoder,GarminExportParser,GarminExportImporter}.swift`, `ios/HealthSync/Views/{GarminSheet,ConnectionsView}.swift`, `ios/HealthSync/Support/{ServiceCatalog,Copy}.swift`, `ios/HealthSync/Backend/{Backend,FirebaseBackend}.swift`, `ios/HealthSync/App/{AppModel,Fakes,HealthSyncApp}.swift`, `ios/HealthSyncTests/{ConnectionsTests,GarminExportTests}.swift`, `ios/HealthSyncUITests/ScreenshotUITests.swift`
- **Docs:** `docs/DATA_CONTRACT.md`, `docs/legal/{PRIVACY_POLICY,DPIA}.md`, `docs/integrations/{garmin,README,LAUNCH_CHECKLIST}.md`, `docs/integrations/plans/garmin-export-zip.md`

---

## 7. Verification plan

1. Server tests (`cd firebase/functions && npm ci && npm run lint && npm run typecheck && npm test && npm run build`) including allowlist/denylist validation, transacted `connVersion` fencing & purge, `dedupe.ts` test (Apple Watch > Garmin Connect direct > Garmin Connect Apple Health copy), `query/common.ts` static archive note, `app-actions.test.ts`, and `deploy-params.test.ts`.
2. `scripts/quick-build.sh feat/garmin-export-zip HealthSyncTests HealthSyncUITests/ScreenshotUITests/testGarminSheet` covering Swift ZIP64, actual inflated-size bomb checks, minimal FIT decoding (including dev fields, `file_id.type == 4`, endianness, sentinels), all JSON merges/precedence/conversions, and setup/connected UI screenshots (`view_file` verified).
3. Fresh independent reviewer subagent audit posted on PR #279 before marking ready & enabling auto-merge (mockups, screenshots, and legal wording waived for autonomous build per owner instructions; review checklist added to `LAUNCH_CHECKLIST.md` before `GARMIN_EXPORT_ENABLED` is turned on).
