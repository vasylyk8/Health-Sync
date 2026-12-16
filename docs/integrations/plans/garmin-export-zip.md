# Garmin Connect (export ZIP) — plan

> **Status:** Draft PR #279 opened (implementation in progress). Behind `GARMIN_EXPORT_ENABLED=false` (default off; `GARMIN_EXPORT_TESTERS=be6b008f`). Live Garmin Health & Activity API access in [`garmin.md`](../garmin.md) remains `Applied`.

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

1. `startGarminImport({})` -> verifies `GARMIN_EXPORT_ENABLED` / tester flag, reads `users/{uid}.generation`, increments `users/{uid}/integrations/garmin.connVersion` (`status: "importing"`), returns `{ connVersion }`.
2. `uploadGarminExportBatch({ connVersion, workouts?, days?, window? })` -> chunked upload (`<= 200` workouts or `<= 365` days per iPhone call; server rejects `> 500` workouts or `> 1000` days per call). Server runs `validate.ts` (strict schema, range bounds, allowlist/denylist) and calls `putRecords` with `provider: "garmin"`, `label: "Garmin Connect"`, `connVersion`, and `generation`.
3. `finishGarminImport({ connVersion, totalWorkouts, totalDays, skippedFiles, earliestDay?, latestDay? })` -> clears any leftover previous `connVersion` manifest (`meta.deleteManifestUpTo` for kinds with 0 records) and deletes old storage prefixes (`v < connVersion`), sets `users/{uid}/integrations/garmin` `status: "ready"`, and returns `GarminStatusView`.
4. `disconnectGarmin({})` -> reads `connVersion`, deletes `users/{uid}/integrations/garmin`, and calls `purgeProvider(sourceDeps, uid, "garmin", connVersion)`. `garminBeforeDelete` cleans up on account deletion.

### Storage & concurrency fencing
Re-importing an updated export bumps `connVersion`. Thanks to `sources/store.ts` `connVersion` fencing in `publish`, partial retries or cancelled imports never corrupt or orphan old-version manifests, and a completed newer `connVersion` atomically replaces any older version's `ext.garmin.*` manifests and purges `c{v}/` folders cleanly.

---

## 4. Export ZIP parsing & unit mapping (`GarminExportParser.swift`)

Optional `<uuid>_1/` top-level folder prefix is stripped; files are matched case-insensitively beneath `DI_CONNECT/`:

1. **Daily UDS (`DI-Connect-Aggregator/UDSFile_*.json`):**
   - `calendarDate` (`YYYY-MM-DD`)
   - `totalSteps` -> `steps`
   - **`currentDayRestingHeartRate`** -> `restingHr` (**CRITICAL:** NEVER use `restingHeartRate`, which is Garmin's 7-day rolling average; map `restingHeartRate` -> `garmin_rhr_7d_avg_bpm` instead)
   - `activeKilocalories` -> `activeKcal`
   - `totalKilocalories` -> `garmin_total_kcal` (`basalKcal` derived as `totalKilocalories - activeKilocalories` ONLY when both are finite non-negative and `total >= active`)
   - `totalDistanceMeters` -> `garmin_distance_m`
   - `minHeartRate` / `maxHeartRate` -> `hrMin` / `hrMax`
   - `averageSpo2` -> `spo2Avg`, `lowestSpo2` -> `spo2Min`
   - `moderateIntensityMinutes` -> `garmin_moderate_min`, `vigorousIntensityMinutes` -> `garmin_vigorous_min`
   - `allDayStress.aggregatorList[type == "TOTAL"]` -> `garmin_stress_avg`, `garmin_stress_max` (ignore negative Garmin sentinel values `< 0`)
   - `bodyBattery.bodyBatteryStatList` (`HIGHEST`/`LOWEST`) + `chargedValue`/`drainedValue` -> `garmin_body_battery_high`, `garmin_body_battery_low`, `garmin_body_battery_charged`, `garmin_body_battery_drained`

2. **Sleep (`DI-Connect-Wellness/*_sleepData.json`):**
   - Skip `UNCONFIRMED` / placeholder sleep windows (`sleepWindowConfirmationType == "UNCONFIRMED"`). Date by `calendarDate` (wake-up morning).
   - `deepSleepSeconds` ÷ 60 -> `sleepDeepMin`, `lightSleepSeconds` ÷ 60 -> `sleepCoreMin`, `remSleepSeconds` ÷ 60 -> `sleepRemMin`, `awakeSleepSeconds` ÷ 60 -> `sleepAwakeMin`, and sum of deep + light + rem -> `sleepAsleepMin`.
   - `averageRespiration` -> `respiratoryRate`
   - `averageSpO2Value` -> `spo2Avg` (if not already populated from UDS), `lowestSpO2Value` -> `spo2Min`
   - `sleepScores.overallScore` -> `garmin_sleep_score`, `avgSleepStress` -> `garmin_sleep_stress_avg`

3. **Health Status (`DI-Connect-Wellness/*_healthStatusData.json`):**
   - `metrics[]` entries:
     - `HRV` -> **`hrvRmssd`** (NEVER `hrv`, which KROK reserves strictly for SDNN ms)
     - `SPO2` -> `spo2Avg`
     - `SKIN_TEMP_C` -> `garmin_skin_temp_c`
     - `RESPIRATION` -> `respiratoryRate`

4. **Body Composition (`DI-Connect-Wellness/*_userBioMetrics.json`):**
   - Multiple entries for the same `calendarDate`: keep highest-priority source (`INDEX_SCALE > MANUAL > USER_SETTING > CHANGE_LOG`).
   - **Grams -> kg (÷ 1000):** `weight.weight` -> `bodyMassKg`, `weight.muscleMass` -> `garmin_muscle_mass_kg`, `weight.boneMass` -> `garmin_bone_mass_kg`.
   - `weight.bodyFat` -> `bodyFatPct`, `weight.bodyWater` -> `garmin_body_water_pct`, `weight.bmi` -> `bmi`.
   - `lactateThreshold.heartRate` -> `garmin_lthr_bpm`.

5. **VO2 Max & Training Load (`DI-Connect-Metrics/*MetricsMaxMetData*.json`, `*MetricsAcuteTrainingLoad*.json`):**
   - `vo2MaxValue` -> `vo2max`, `fitnessAge` -> `garmin_fitness_age`
   - `dailyTrainingLoadAcute` -> `garmin_load_acute`, `dailyTrainingLoadChronic` -> `garmin_load_chronic`, `dailyAcuteChronicWorkloadRatio` -> `garmin_acwr`, `acwrStatus` -> `garmin_acwr_status`

6. **Workouts (`DI-Connect-Fitness/*summarizedActivities*.json` + `DI-Connect-Uploaded-Files/*.zip` or `DI-Connect-Fitness-Uploaded-Files/*.zip`):**
   - JSON unit conversions: `duration` / `elapsedDuration` / `movingDuration` / `hrTimeInZone_1..5` **ms ÷ 1000 -> s**; `distance` / `elevationGain` / `elevationLoss` **cm ÷ 100 -> m**; `avgSpeed` / `maxSpeed` **cm/ms × 10 -> m/s**.
   - **Calories safety rule (DATA CORRECTNESS):** Known Garmin exports vary between kcal and kJ in `summarizedActivities.json` `calories`. Therefore, **do NOT map JSON `calories` into `en`**. Populate workout `en` (kcal) **only** from a matched decoded FIT `session.total_calories` (`file_id.type == 4` activity files only; non-activity FIT files rejected). Revisit only after checking a real Garmin GDPR ZIP export (`LAUNCH_CHECKLIST.md`).
   - **FIT matching & privacy:** Match FIT archives to summarized activities by filename activity ID or start time (`±120 s`), or emit standalone FIT activity records (`fit-<sha256_16>`). Decode ONLY `file_id`, `session`, and `lap` summary fields (handling developer-data bit `0x20` and compressed timestamps); **never extract GPS coordinates or user free-text activity titles (`activityName`)**.

---

## 5. Prohibited & safety filters (phone + server)

- Never read or accept: `*ecg*`, `*blood*pressure*` / `*BloodPressure*`, `*menstrual*`, `*pregnancy*`, `*reproductive*`, `*glucose*`, `*insulin*`, `*medication*`, PII profile JSONs (`name`, `email`, `address`, `birthDate`, `phone`), free-text titles/notes, or GPS coordinates.
- Phone counts skipped prohibited/unsupported files as an aggregate integer (`skippedFiles`) only — never logs filenames or health values.
- ZIP archive protection: streaming `FileHandle` central-directory reader; rejects `..` traversal, `> 50,000` entries, or uncompressed entry `> 64 MiB` (ZIP bomb cap); verifies CRC-32.

---

## 6. Files touched

- **Server:** `firebase/functions/src/garmin/{types,validate,store,connect}.ts`, `firebase/functions/src/index.ts`, `firebase/functions/src/analytics/contract.ts`, `scripts/tasks/{deploy,monitoring}.sh`, `docs/ALERTS.md`, `firebase/functions/scripts/{prepare-reviewer,verify-reviewer-dataset}.mjs`, `firebase/functions/test/unit/garmin-export.test.ts`
- **iOS:** `ios/HealthSync/Garmin/{ZipArchive,FITSessionDecoder,GarminExportParser,GarminExportImporter}.swift`, `ios/HealthSync/Views/{GarminSheet,ConnectionsView}.swift`, `ios/HealthSync/Support/{ServiceCatalog,Copy}.swift`, `ios/HealthSync/Backend/{Backend,FirebaseBackend}.swift`, `ios/HealthSync/App/{AppModel,Fakes,HealthSyncApp}.swift`, `ios/HealthSyncTests/{ConnectionsTests,GarminExportTests}.swift`, `ios/HealthSyncUITests/ScreenshotUITests.swift`
- **Docs:** `docs/DATA_CONTRACT.md`, `docs/legal/{PRIVACY_POLICY,DPIA}.md`, `docs/integrations/{garmin,README,LAUNCH_CHECKLIST}.md`, `docs/integrations/plans/garmin-export-zip.md`

---

## 7. Verification plan

1. Server tests (`cd firebase/functions && npm ci && npm run lint && npm run typecheck && npm test && npm run build`) including allowlist/denylist validation, chunked `connVersion` fencing & purge, MCP read isolation, `app-actions.test.ts`, and `deploy-params.test.ts`.
2. `scripts/quick-build.sh feat/garmin-export-zip HealthSyncTests HealthSyncUITests/ScreenshotUITests/testGarminSheet` covering Swift ZIP64, minimal FIT decoding (including dev fields, `file_id.type == 4`, sentinel filtering), all JSON conversions, and setup/connected UI screenshots (`view_file` verified).
3. Fresh independent reviewer subagent audit posted on PR #279 before marking ready & enabling auto-merge.
