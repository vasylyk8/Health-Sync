# Data contract (schema version 2)

This is the single source of truth shared by the iOS app (`ios/`) and the server (`firebase/functions/`).
Any change bumps `schema` and must keep the server able to read older versions of what it still accepts.

KROK syncs **workouts** (with everything Apple attaches to them), **daily context**, **hourly series** and,
for the data categories the user switched on, **event/sample logs** (§7). Nothing else is accepted: the server
rejects every other batch type and record kind, and drops batches of a category the user has not enabled.

## 1. Upload batches (phone → server)

- Path: `incoming/{uid}/{batchId}.ndjson.gz` in the default Storage bucket. `batchId` is a UUIDv4 generated on the phone.
- Storage custom metadata: `schema` (always `1`: the version of this upload envelope, checked by the Storage rules), `sha256` (hex SHA-256 of the gzipped bytes).
- Max 5 MB compressed and 200,000 records per batch. The phone splits larger results.
- Content: gzipped NDJSON. Line 1 is the **header**. Every following line is one **record**.
- Batches are immutable. Re-uploading the same `batchId` is a no-op, which makes retries safe.

### Header
```json
{"kind":"header","schema":2,"batchId":"…","type":"HKWorkoutTypeIdentifier",
 "seq":42,"device":"iPhone","appVersion":"1.0","tz":"Europe/Kyiv","createdAt":1727337600000,
 "mode":"anchored|recent|stats|reconcile|status|workoutdata",
 "window":{"start":…,"end":…}, "caughtUp":false, "checkedAt":1727337600000,
 "reconcileId":"…","reconcileDone":false, "sharedFrom":1727337600000, "perf":{"readMs":120,"uploadMs":850}}
```
- `schema`: 2 (1 is still parsed for workout batches). `_wstream` and `_daily` batches need 2.
- `type` is one of:

| type | mode | records | meaning |
|---|---|---|---|
| `HKWorkoutTypeIdentifier` | `recent`, `anchored`, `reconcile` | `w`, `d` | workout summaries and deletions |
| `_wstream` | `workoutdata` | `ws`, `wd` | raw data of workouts (streams, GPS route) |
| `_daily` | `stats` | `day` | daily context rows (core category) |
| `_daily_nutrition`, `_daily_cycle` | `stats` | `day` | daily rows of an optional category |
| `_hourly` | `stats` | `hs` | hourly heart rate, steps and HRV buckets |
| `_events_nutrition`, `_events_profile` | `anchored` | `ev`, `d` | event/sample logs of an optional category |
| `_status` | `status` | `c` | "checked, nothing new" for the types above |

- `seq`: per-type monotonic counter; the server keeps the highest `seq` per record id ("latest wins"). The app keeps its counters across upgrades, and a counter that is empty or still small (a fresh install, or an older app) starts at the current time in milliseconds, so a reinstall never numbers below what an earlier install sent.
- `window`: the time range this batch fully covers (used for coverage). For `_daily` it goes to the statistics coverage.
- `caughtUp`: true when an anchored page returned fewer results than its limit, meaning the whole history up to `checkedAt` has been sent.
- `perf`: timings only, never health data.
- `sharedFrom` (optional, epoch ms or `null`): how much history Apple Health shared with KROK when the batch was made. iOS 27 asks "How much data would you like to share?": **All Recorded Data** (`null`) or **Past 30 Days** (the earliest readable date, from `HKHealthStore.earliestAuthorizedSampleDate(for:)`; the latest date over the types KROK reads). Missing = not checked (older app, or Apple Health did not answer). Older samples are hidden from the phone, not deleted, so with a date set the server never applies a deletion (`d`) or a reconcile removal to a record it holds that starts before it (§3 Reconciliation, §5 Limited history). **The server must be deployed before an app that sends it** (the header schema is strict).

### Records
All times are **UTC epoch milliseconds**.

**`w` workout summary** (one per HealthKit workout, id = HKWorkout UUID):
`id`, `s` start, `e` end, `act` activity type (int) + `actName`, `dur` seconds (Apple's duration, excluding pauses),
`en` active kcal, `dist` metres, `hrAvg`, `hrMax`, `src`, `bid`, `dev`, `tz`, `srcVersion`,
`ev` events `[{t,type,dur,md?}]` (`type` = HKWorkoutEventType: 1 pause, 2 resume, 3 lap, 4 marker, 5 motionPaused, 6 motionResumed, 7 segment; max 2000; `md` = Apple's details of a lap or segment, such as swim stroke style and lap length),
`plan` the plan the workout was run from, when it has one (`{id, kind, desc}`; kind = goal, pacer, custom or swimBikeRun; `desc` a short description of its steps),
`acts` sub-activities `[{s,e,act,actName}]` (multi-sport),
`stats` = Apple's statistics per quantity type recorded during the workout, e.g. `{"HeartRate":{"avg":145,"min":110,"max":162,"u":"count/min"},"ActiveEnergyBurned":{"sum":310.5,"u":"kcal"}}`,
`md` metadata (weather, indoor/outdoor, elevation ascended… scalar values; quantities as text; ≤ 8 KB).
Unknown fields are kept (stored in `extra`).

**`d` deletion tombstone**: `id` (HK UUID of a deleted workout). The server also deletes that workout's raw data.

**`ws` raw stream chunk** (in a `_wstream` batch): parallel arrays, one point per index.
`wid` (workout id), `st` stream name (`[A-Za-z0-9_]{1,60}`), `gen` (epoch ms of the phone-side read), `u` unit, `t` timestamps (ms), and value columns:
- quantity streams: `v`. Stream name = HealthKit type without prefix (`HeartRate`, `ActiveEnergyBurned`, `DistanceWalkingRunning`, `RunningSpeed`, `RunningPower`, `CyclingCadence`, `StepCount`, …). Discrete types are instantaneous readings stamped with the reading time; cumulative types (distance, energy, steps) are the amount added in an interval, stamped with the interval end. The full list is `workoutQuantityTypes` in `shared/coverage.json`.
- `route` (GPS): `lat`, `lon`, `alt` (m), `spd` (m/s), `ha` (horizontal accuracy, m). Values with invalid accuracy are `null`. Older uploads also carry `crs` (course) and `va` (vertical accuracy), which the server still accepts; the app no longer sends them.
- Types marked `"stream": false` in `shared/coverage.json` (active and basal energy, exercise time, physical effort, environmental and headphone audio exposure) are not sent as streams; Apple's statistics for them stay in the workout summary (`stats`).
At most 20,000 points per record; the phone sends ≤ 5,000. Arrays must have equal length; `null` = no value.
The phone sorts and de-duplicates by `t` before counting, so `expected` below is exactly what is stored.

**Compact `ws` chunk** (`enc: 1`, in a `_wstream` batch; plain chunks above are still accepted): the same record with `n` (number of points, 1–20,000) and every column (`t`, `v`, `lat`, …) an object instead of an array:
- `{"m": M, "o": 1|2, "d": [..n integers..], "x": [null positions]}`: the value at index *i* is `X[i] / M`, where `X` is rebuilt from `d` by cumulative sums. `o: 1`: `d[0]` is `X[0]`, `d[i]` is `X[i] - X[i-1]`. `o: 2`: `d[0]` is `X[0]`, `d[1]` is `X[1] - X[0]`, and for *i* ≥ 2 `d[i]` is the change of that step, so steady motion and regular timestamps become runs of zeros. `x` (optional, increasing) lists the indexes whose value is null; the running value carries over them (the phone repeats the previous value there). `M` is an integer 1–10¹⁵ and the division is IEEE division of two exact integers, so phone and server get the identical double.
- `{"r": [..n numbers or null..]}`: plain numbers for a column that is not a whole number of 1/M for any M ≤ 10⁶ (sent as is, so nothing is lost).
- `t` must be whole milliseconds (`M` = 1, no `x`) inside the usual range.
Precision (set on the phone, the server accepts any `M`): quantity streams (`v`) are rounded to 3 decimals (`M` = 1000, far below sensor precision; this removes floating-point noise such as 61.99999999999999 that would force plain numbers); the route is rounded to about a metre: `lat`/`lon` M = 10⁵ (1.1 m), `alt` M = 10, `spd` M = 10, `ha` M = 1. The route is thinned to one point per 5 s (the first and last points are always kept; the watch records about one per second), so `n` and the `wd` marker count the points sent. The server decodes to plain arrays before anything else, so Parquet files and tools see ordinary doubles. Test vectors shared with the iOS tests: `shared/compact-fixtures.json`. **The server must be deployed before an app that sends `enc: 1`**: an older server would skip the records and the phone would believe them stored.

**`wd` completeness marker** (last record of a workout's raw data): `wid`, `gen`, `expected` = `{stream: pointCount}`. The server sets `rawComplete` once every expected stream of that `gen` has arrived in full.
Re-reading a workout uses a new `gen`: a newer generation replaces older files of that stream, an older one is ignored, and streams absent from a newer marker are dropped.

**`day` daily context row** (in a `_daily` batch): `day` (local calendar date `YYYY-MM-DD`), `m` = metrics object (numbers, strings, booleans or null). Sent for every local day with at least one metric. Keys are listed in §2.

**`hs` hourly buckets** (in a `_hourly` batch): `st` series name, `u` unit, `enc: 1`, `n`, `t` (start of each local hour as epoch ms), `v` (average, or the sum for cumulative types), optional `lo` / `hi` (minimum / maximum). Columns use the compact encoding above (plain arrays are accepted too). Hours without readings are not sent. Series: `HeartRate` (avg/min/max), `StepCount` (sum), `HeartRateVariabilitySDNN` and `HeartRateVariabilityRMSSD` (avg).

**`ev` event / sample chunk** (in an `_events_<category>` batch): `ty` event type (names in `eventTypes` of `shared/coverage.json`), `u` unit, `src` / `bid` writing app, `enc: 1`, `n`, `s` start times, optional `e` end times, `v` / `v2` values (compact columns), `c` category value (integers), `ids` (HealthKit UUIDs) and `meta` (per-event metadata, scalar values). A chunk holds the samples of one type from one source. The `Profile` event (`_events_profile`) is one entry with `meta` = `{dob, sex, wheelchair, moveMode}`.

**`c` status entry**: `t` batch type, `at` time checked, `cu` = its full history is delivered.

## 2. Daily context metrics
Computed on the phone in the user's local calendar (`dailyMetrics` in `shared/coverage.json`). A missing key means "not recorded that day", never zero.
- Recovery and readiness: `restingHr`, `hrv`, `respiratoryRate`, `sleepingWristTempC`, `spo2Avg`, `spo2Min` (percent 0–100), `walkingHrAvg`, `sleepBreathingDisturbances`, and sleep per night (dated by the morning it ends; segments ending at or after 18:00 count for the next day): `sleepAsleepMin`, `sleepInBedMin`, `sleepCoreMin`, `sleepDeepMin`, `sleepRemMin`, `sleepAwakeMin`, `sleepBedtime`, `sleepWakeTime` (local `HH:mm`). One source per night is used for asleep time and stages (the one with the most staged sleep), so overlapping sources are never double counted.
- Activity and load: `steps`, `walkRunDistanceM`, `cyclingDistanceM`, `swimDistanceM`, `flightsClimbed`, `activeKcal`, `basalKcal`, `exerciseMin`, `standMin`, `daylightMin`, `physicalEffortAvg`, rings `ringMoveKcal`, `ringMoveGoalKcal`, `ringExerciseMin`, `ringExerciseGoalMin`, `ringStandHours`, `ringStandGoalHours`.
- Fitness trends: `vo2max`, `walkingSpeedMps`, `walkingStepLengthM`, `walkingAsymmetryPct`, `walkingDoubleSupportPct`, `walkingSteadinessPct`, `stairAscentSpeedMps`, `stairDescentSpeedMps`, `sixMinuteWalkM`.
- Body: `bodyMassKg`, `bodyFatPct`, `leanMassKg`, `bmi`, `heightM`, `waistM` (latest value of the day).
- Nutrition and hydration (only if logged): `dietaryKcal`, `proteinG`, `carbsG`, `fatG`, `sugarG`, `fiberG`, `sodiumG`, `waterL`, `caffeineG`.
- Mindful minutes (core): `mindfulMin`. Cycle (optional category): `basalBodyTempC`, and menstrual-cycle category values as lists of HealthKit values (integers; the server accepted them only from December 2026 and names them for the AI, e.g. flow `light`, ovulation test `negative`) (`cycleMenstrualFlow`, `cycleIntermenstrualBleeding`, `cycleOvulationTestResult`, `cycleCervicalMucusQuality`, `cycleInfrequentMenstrualCycles`, `cycleIrregularMenstrualCycles`, `cyclePersistentIntermenstrualBleeding`, `cycleProlongedMenstrualPeriods`). Sexual activity, contraceptive, pregnancy and lactation data are deliberately **not** read.
- Heart and body extras (core): `hrAvg`, `hrMin`, `hrMax`, `hrvMin`, `hrvMax`, `hrvRmssd`, `respiratoryMin`, `respiratoryMax`, `spo2Max`, `bodyTempC`, `perfusionIndexPct`, `uvExposure`, `moveMin`, `nikeFuel`, `timesFallen`, `pushCount`, `swimStrokes`, per-sport distances (`wheelchairDistanceM`, `snowDistanceM`, `xcSkiDistanceM`, `paddleDistanceM`, `rowingDistanceM`, `skatingDistanceM`), audio exposure (`envAudioAvg/Max`, `headphoneAudioAvg/Max`, `soundReductionAvg`, `envAudioEvents`, `headphoneAudioEvents` as counts). Every metric accepts all HealthKit sources the user authorized. HealthKit's statistics remain authoritative; sparse discrete metrics use authorized raw samples only to fill buckets the statistics query omitted. `alcoholBeverages` is in the nutrition category.

## 3. What the phone sends, and when

1. **Recent** (`mode:recent`): workouts of the last 30 days, so the AI is useful within seconds.
2. **Daily context** (`_daily*`, `mode:stats`): the whole history the first time and once a week (so data added later is included), otherwise the last 3 days. One year per batch and category. A chunk whose content hash equals the last one sent is not uploaded again, and incremental reads happen at most every 15 minutes.
2b. **Hourly series** (`_hourly`, `mode:stats`): the whole history the first time (a year per batch, newest data included), then the last 3 days about once an hour. A chunk is recorded as done only when every series was read (a series that fails for a passing reason is retried; a series without permission is skipped); an app update that changes this (`hourlyVersion`) reads the whole history once more.
2c. **Event logs** (`_events_*`, `mode:anchored`): one anchored query per event type, only for categories the user switched on; pages of ≤ 5,000 samples, then change capture. Deletions are sent for non-dense types only.
3. **Workout history** (`mode:anchored`): pages of ≤ 200 workouts from `HKAnchoredObjectQuery` (nil anchor first). The same query continues forever as change capture (adds + deletions).
4. **Workout raw data** (`_wstream`): for every workout without raw data on the server, newest first, one upload per workout (split if large): every recorded quantity stream, the GPS route, then the `wd` marker. Read from HealthKit: samples associated with the workout; if heart rate is not attached, authorized heart-rate samples during the workout are used regardless of which app saved the workout.
5. **Status** (`_status`): reports the workout type as fully synced when the anchored pass found nothing new (at most once an hour).
A HealthKit background observer wakes the app when a workout is added; it runs an incremental sync (summary, raw data, recent daily rows) within ~20 s and continues in the foreground or a background processing task.

### The outbox rule (no data loss)
The results of one anchored page and its `newAnchor` are written together to a local outbox file **before** upload. The anchor is advanced **only after** the server acknowledges the batch. After a crash, unacked batches are re-sent (same `batchId`). Raw data of a workout is marked "done" locally only after all its batches are acknowledged.

### Upgrade from schema 1
The outbox state records its schema. On first launch of the new app the old state is replaced: anchors reset (every workout is re-read with full detail), queued old-format batches are dropped, and sequence numbers are kept (the server keeps the highest `seq` per record).

### Reconciliation
After 30+ days without a sync (deletion records expire in HealthKit): a full `reconcile` pass of workout summaries. The server treats it as adds, then tombstones workouts it holds that were not re-sent (and deletes their raw data). With limited history (`sharedFrom` of the last page, else the stored `healthAccess.from`) only workouts starting on or after that date can be tombstoned.

### Limited history (iOS 27 "Past 30 Days")
The phone asks Apple Health on every sync run how much history it shares, keeps the answer (`accessChecked`, `accessFrom` in its state) and sends it in every header. Home shows a line ("KROK can only see your Health data from …") that opens the steps to change it (Settings › Health › Data Access & Devices › KROK › All Recorded Data); the explanation also opens by itself once. When more history becomes readable (All Recorded Data chosen, or an earlier date), the phone reads it again: anchored queries only return what was added after their anchor and the hourly pass never goes back, so it resets the workout and event anchors and the hourly position and forces a full daily pass, without turning Home back into a first sync. The first answer of "all" on iOS 27 from an install that already synced does the same once (an older app could not tell whether only 30 days had been shared). Earlier iOS versions have no such choice and send `null`.


## 4. Server storage

- Workouts, daily rows, hourly buckets and events: Parquet (format V2, zstd), `data/{uid}/{type}/{yyyy-mm}/{batchId}.parquet`, partitioned by the **UTC month of the start**. One generic row shape (`k, id, s, e, v, v2, v3, c, u, agg, src, bid, dev, tz, extra, seq, batch, rid`); workout-specific fields are in the `extra` JSON. For `hs` rows `agg` = series name, `v` = avg/sum, `v2` = min, `v3` = max; for `ev` rows `agg` = event type. Rows without an `id` are identified by `(k, agg, s, src)`.
- Tombstones: `data/{uid}/{type}/_tombstones/{batchId}.parquet`.
- Raw streams: `data/{uid}/wstream/{workoutId}/{stream}/{gen}-{batchId}.parquet`, columns `t, v, lat, lon, alt, spd, crs, ha, va` (unused columns are NULL), zstd, sorted by time. Value columns are stored as scaled integers (`FileRef.scale` in the manifest, e.g. lat/lon × 10⁵, quantity values × 1000) with delta encoding, so a file is about the size of the upload; reads divide by the scale.
- Compaction (every 6 h): merges partitions with more than 8 files, keeping the latest version of each record and dropping tombstoned ones. Raw stream files are already one per stream and read together.

### Manifest and index (Firestore, server-owned)
- `users/{uid}/types/{type}`: manifest of Parquet files and coverage (`intervals`, `statsIntervals`, `caughtUp`, `earliest`, `latest`, `checkedAt`, `visibleAt`) for `HKWorkoutTypeIdentifier` and `_daily`.
- `users/{uid}/workouts/{workoutId}`: raw-data index `{ streams: {name: {gen, files, points, unit, cols}}, expected, expectedGen, rawComplete, updatedAt }`.
- `users/{uid}`: `{ generation, deleting, lastVisibleAt, connections, links, tz, analytics, raceGoals, healthAccess }`. `healthAccess` = `{ from, at }`: the header `sharedFrom` of the newest batch (by `createdAt`) that changed it; missing = all recorded data. `raceGoals` is an optional map `raceId -> { raceName, raceDate, goalSeconds, updatedAt }` (max 10) written by the `setRaceGoal` callable (`{ raceId, raceName, raceDate, goalSeconds | null }`; null clears) and served read-only by the MCP tool `get_race_goal`; it is deleted with the user doc. `analytics` contains one-time product milestones and app version only—never Health values or free text.
- Product analytics: `productEvents/{id}` contains an allowlisted app/sync event (name, app version, build channel, sync outcome, coarse duration, upload-file counts) and expires after 90 days; `accessLog/{id}` contains provider, tool name, outcome, coarse duration and whether the tool said its data was complete, and expires after 90 days; `analyticsDaySets/{UTC-date}` lists the account ids active or syncing that day (only for distinct 7/28-day counts; expires after 90 days, ids removed on deletion); `analyticsRollups/{UTC-date}` and `analyticsAdjustments/{UTC-date}` contain only aggregate counts and duration sums, with no account identifier. `users/{uid}/batches/{batchId}.counts` holds the record check of a processed upload (type, records sent, stored, skipped; 30-day TTL). The private operator MCP reads rollups only. See docs/ANALYTICS.md.
Publishing a batch is one Firestore transaction that checks the user's `generation` (so a deletion that started meanwhile wins).

### Final Surge training plan (not from Apple Health; docs/FINAL_SURGE.md)
- `users/{uid}/integrations/finalsurge`: `{ provider, connVersion, login, session, status, errorCode, shareWithAI, connectedAt, lastSyncAt, lastAttemptAt, initialDone, notBefore, failures, leaseUntil, planned }`. `login` (`{email,password}`) and `session` (`{token,userKey}`) are Cloud KMS ciphertexts bound to the uid; only the `finalSurgeSyncTask` identity can decrypt. `shareWithAI` is set to true on connect: connecting Final Surge is the user's choice to let their assistants read the plan (the in-app switch was removed on 9 Dec 2026; the field is kept for older records and the API).
- `users/{uid}/plannedWorkouts/{workoutKey}`: `{ key, provider?, date (calendar day, YYYY-MM-DD, never timezone-converted), listHash, rowJson, stepsJson, firstSeenAt, updatedAt, history[≤3] }`. `rowJson`/`stepsJson` are Final Surge's own JSON, kept whole; `history` holds earlier versions after coach edits. A missing `provider` means Final Surge (documents written before other services existed are not rewritten); Final Surge's sync, connect and disconnect touch only its own documents.

### Intervals.icu training plan (not from Apple Health; docs/INTERVALS.md)
- `users/{uid}/integrations/intervals`: `{ provider, connVersion, token, athleteId, scope, status, errorCode, connectedAt, lastSyncAt, lastAttemptAt, initialDone, notBefore, failures, leaseUntil, planned, readFrom, readTo, revokeAttempts?, send?: { mode, types }, sendUpdatedAt? }`. `scope` is what the person granted (`CALENDAR:READ` reads the plan, `ACTIVITY:WRITE` sends workouts). `token` is a Cloud KMS ciphertext bound to the uid; only the `intervalsSyncTask` identity can decrypt. `status` `disconnecting` is hidden from the app and the AI.
- `users/{uid}/plannedWorkouts/icu-{athleteId}-{eventId}`: as above with `provider: "intervals"`, `stepsJson: null`, plus `planHash` (the coach's prescription), `preDay` (`{seenAt, rowJson, planHash}`, the version before the plan's day) and `removedAt` (gone from Intervals.icu; hidden, kept).
- `users/{uid}/intervalsDeliveries/{workoutId}`: KROK's own record of a workout sent to Intervals.icu: `{ workoutId, connVersion, athleteId, state (claimed|processed|duplicate|already_there|failed|delivery_unknown), reason, claimedAt, handedAt, activityId, updatedAt }`. No measurements; deleted with the connection.
- `intervalsAttempts/{sha256(state)}`: `{ uid, verifier, createdAt, expiresAt, status, error, deleteAt }`, one sign-in, single use, 10 minutes; the verifier is blanked once used and Firestore TTL deletes the document a day later.
- Written only by the sync (first import: 365 days back, 42 ahead; then every 3 h: 7 back, 28 ahead). Every write is a transaction that checks the account's `generation`, `deleting` and the connection's `connVersion`, so nothing survives a disconnect, reconnect or deletion that started meanwhile. A workout is removed only after a complete listing of the window.

### Strava push (not read by any AI tool; docs/STRAVA.md)
- `users/{uid}/integrations/strava`: `{ provider, connGen, tokens, status (ok|reconnect), connectedAt, settings {mode all|types, types[], krokLine}, refreshLeaseUntil, updatedAt, athleteKey? }`. `athleteKey` is a sha256 of the Strava athlete id, kept only to match Strava's removal notice (docs/STRAVA.md). `tokens` is a Cloud KMS ciphertext (`krok/strava-token`, bound to the uid) of the access/refresh pair; only `krok-strava-push` can decrypt. No Strava athlete profile or raw athlete id is stored.
- `users/{uid}/stravaDeliveries/{workoutId}`: KROK's own delivery record `{ workoutId, connGen, state (claimed|posted|processed|duplicate|failed|delivery_unknown|handed), reason, claimedAt, handedAt, updatedAt, upload {id, at} | absent, tidyAt | absent }`. The Strava upload id is removed once settled, and by the daily cleanup after 24 h at the latest; Strava's answer (processed, duplicate, failed, reason) becomes `handed` 7 days after hand-over. No Strava activity id is stored.
- `stravaOAuthStates/{sha256(state)}`: single-use connect attempt, expires after 10 minutes (TTL `expireAt`).
- Eligibility is decided on the server from the synced workout summary (`src`, `bid`, `extra.md`, times, type) with the rules in `shared/strava-sources.json`. Workouts written by Strava (`com.strava*`) and manual Health entries are never sent. Workouts Strava wrote into Apple Health stay visible to the AI tools like any other Apple Health data (pending Strava's answer to Q4).
- Disconnect and account deletion revoke the tokens at Strava (retried task) before the documents are deleted.

### Other services read directly (not from Apple Health; foundation for Polar, Concept2, Lyfta…)
A service KROK reads itself never writes into the phone's types: the phone's history check deletes what the phone didn't re-send, compaction and the daily merge keep one row per id, and hourly values are summed. Each service gets its own area instead, written only by `firebase/functions/src/sources/store.ts`:
- Types `ext.<provider>.workout` and `ext.<provider>.daily` (manifest `users/{uid}/types/{type}`, plus `connVersion`). Files `data/{uid}/ext.<provider>.<kind>/c{connVersion}/{yyyy-mm}/{batch}.parquet`, tombstones in `…/c{connVersion}/_tombstones/`. Hourly series and raw streams (`ext.<provider>.hourly`, `data/{uid}/ext.<provider>.wstream/…`, index `users/{uid}/extWorkouts/{id}`) are built by the first service that brings them.
- The phone can't write these types (`ext.*` is not an upload type), and reconcile, category switches and legacy cleanup never touch them. Compaction keeps the latest version per id inside the type and writes next to the files it replaces (same `c{n}` folder).
- Every publish checks the account's `generation` and `deleting` **and** that `users/{uid}/integrations/{provider}.connVersion` still equals the write's; otherwise the files just written are deleted. The first publish of a newer connection replaces a manifest left by an older one. Disconnect calls `purgeProvider(uid, provider, connVersion)`: it deletes the `c{n}` folders with n ≤ that version and, in a transaction, each manifest whose `connVersion` ≤ it, so a reconnect that published meanwhile is untouched. Account deletion removes all of `data/{uid}/` and `users/{uid}/…` as before.
- Workout row: `id` = `<provider>:<provider's id>` (edits replace it, also when the start moves to another month: tools read a service's workouts from every month and keep the latest version; `removedIds` tombstone it), `src` = the service's name, `bid` = null, `dev` = the device the service reports. `extra` = `provider`, `providerId`, `sport` (the service's own name), `actName` (closest Apple activity name, for matching and the activity filter), `dur` s, `dist` m, `en` kcal, `hrAvg`/`hrMax` bpm, and when the service has them `laps`, `sets` (exercise, set type, reps, weight kg, duration s, distance m, RPE) and `metrics` (the service's own scores, its own names and units).
- Daily row: `id` = the local date (YYYY-MM-DD), `extra.m` = the day's values. KROK's metric name only when meaning and unit are identical (`restingHr`, `sleepAsleepMin`, `steps`…); RMSSD is always `hrvRmssd`, never `hrv` (SDNN); a night belongs to the morning it ends; everything else as `<provider>_<name>` with the unit in the name. The newest version of a day replaces the whole day.
- Categories: a service build stores only core data (workouts, activity, sleep, recovery, body) unless it also adds its data to that category's delete-and-hide rules. Never ECG, reproductive health, glucose, insulin, blood pressure or medications.
- Answers: workouts from a service appear in `get_workouts` with `source` = the service's name and `source_kind: "service"`, through the duplicate rule below; `get_workout` opens their ids and gives `service_summary` instead of Apple's; raw-data tools say the service has no raw data yet. `get_training_load` counts them once through the same rule. `get_daily_context` keeps Apple Health unchanged and adds `other_sources: [{source, days | periods}]`, never merged or averaged with Apple Health. Each connected service type adds its own coverage entry ("polar workouts"), also when it has nothing in the range; it is stale after 24 h without a check (then `complete` is false and a note says when KROK last checked), and it never sets `dataAsOf`, `sharedFrom` or the "open KROK" advice. `get_recovery`, `get_hourly_series` and readiness inputs stay Apple Health only until a service build extends them.
- **Lyfta (`ext.lyfta.workout`):** read-only OAuth 2.0 + PKCE (`training:read`). `id` = `lyfta:<id>`, `src` = `"Lyfta"`, `actName` = `"Traditional Strength Training"`, `sport` = workout title (or `"Strength Training"`), `s` = `workout_perform_date` (UTC), `dur` = `workout_duration` (`HH:MM:SS` → seconds, or null), `e` = `s + dur*1000` (or `s`). `sets` carries `exercise` (from `excercise_name`), `exercise_type`, `set_type` (`normal`/`warmup`/`dropset`/`failure`), `weight_kg` (`lb` converted to `kg`), `reps`, `rir`, `rpe`, `duration_s`, `distance_m`, PR markers (`pr_type`/`pr_level`/`pr_value`), and `estimated_1rm_kg` only when Lyfta provides it (never invented). `metrics` carries `total_volume_kg`, `body_weight_kg`, `exercise_count`, `set_count`. Free-text `description` and `user.username` are not stored. Overlaps with Apple Watch strength workouts keep the Watch summary and attach Lyfta's `strength_sets` under `other_recordings`.

#### Concept2 Logbook (read-only OAuth; `docs/integrations/plans/concept2.md`)
- Connection doc `users/{uid}/integrations/concept2`: `{ provider: "concept2", connVersion, tokens, scope, status, errorCode, connectedAt, lastSyncAt, lastAttemptAt, lastFullReconcileAt, initialDone, notBefore, failures, leaseUntil, workouts, knownIds, sample? }`. `tokens` is a Cloud KMS ciphertext (`krok/concept2-token`, purpose `krok-concept2`, bound to uid) of `{ accessToken, refreshToken, expiresAt }`; only `krok-concept2-sync` can decrypt. `concept2Attempts/{sha256(state)}` stores single-use sign-in states (10 min expiry, Firestore TTL `deleteAt`).
- Scope requested: `results:read` only (no `user:read`, no profile PII).
- Sync: initial 2-year import (`from=730d ago`), routine every 3 h (90-day listing + `updated_after` for older edits), plus weekly full-history reconciliation (every 7 days) so deletions of any age are tombstoned via `removedIds`. Disconnect atomically increments `connVersion`, clears `tokens` and `knownIds`, calls `purgeProvider(uid, 'concept2', oldVersion)`, and deletes the connection doc.
- Field-by-field mapping into `ext.concept2.workout` (`src = "Concept2"`, `id = "concept2:<result.id>"`):
  - Timestamps: Concept2 `date_utc` (fallback `date`) is the **end** of the workout (`e`). Total elapsed = `(time + rest_time) / 10` s (`time` and `rest_time` are tenths of a second); `s = e - elapsedMs`. `dur = time / 10` s (work duration). `tz` = validated IANA `timezone` or null. `dev` = `source` (e.g. `"ErgData"`, `"Web"`).
  - Machine `type` → `actName` (with raw `type` kept in `sport`): `rower`/`dynamic`/`slides`/`water` → `Rowing`; `skierg`/`snow`/`rollerski` → `Cross Country Skiing`; `bike` → `Cycling`; `paddle` → `Paddle Sports`; `multierg` → `Mixed Cardio`; other → `Other`.
  - Summary: `dist` = `distance` (m), `en` = `calories_total` (kcal), `hrAvg` = `heart_rate.average` (bpm), `hrMax` = `heart_rate.max` (bpm).
  - `laps`: from `workout.splits` (`kind: "split"`) and `workout.intervals` (`kind: "interval"`): `distance_m`, `duration_s`, `pace_s_per_500m` (or `pace_s_per_1000m` for `bike`), `stroke_rate_spm`, `calories_kcal`, `watt_minutes`, `hr_avg_bpm`/`hr_min_bpm`/`hr_max_bpm`/`hr_ending_bpm`/`hr_rest_bpm`/`hr_recovery_bpm`, and for intervals `interval_type`, `rest_duration_s`, `rest_distance_m`, `machine`.
  - `metrics`: `workout_type`, `stroke_rate_spm`, `stroke_count`, `drag_factor`, `watt_minutes`, `pace_s_per_500m` (or `pace_s_per_1000m` for `bike`), `rest_duration_s`, `rest_distance_m`, `hr_min_bpm`, `hr_ending_bpm`, `hr_recovery_bpm`, `weight_class`, `verified`, `ranked`, and `hr_zone_1_s`..`hr_zone_5_s` when present. Free-text `comments`, `user_id`, `privacy`, and `verification_code` are not stored.

#### Withings (read-only OAuth; `docs/integrations/plans/withings.md`)
- Connection doc `users/{uid}/integrations/withings`: `{ provider: "withings", connVersion, tokens, scope, status, errorCode, connectedAt, lastSyncAt, lastAttemptAt, lastFullReconcileAt, initialDone, notBefore, failures, leaseUntil, workouts, days, knownWorkoutIds, revokeAttempts?, sample? }`. `tokens` is a Cloud KMS ciphertext (`krok/withings-token`, purpose `krok-withings`, bound to uid) of `{ accessToken, refreshToken, expiresAt, userid }`; only `krok-withings-sync` can decrypt. `withingsAttempts/{sha256(state)}` stores single-use sign-in states (10 min expiry, Firestore TTL `deleteAt`).
- Scopes requested: `user.metrics,user.activity,user.sleepevents` only (no `user.info`, no profile PII).
- Prohibited data excluded both at request time (`meastypes` allowlist) and in the mapper: blood pressure (`9`, `10`), ECG/AFib (`135`–`139`, `Heart v2`), blood glucose (`182`), reproductive health, and medications.
- Sync: initial 2-year import and weekly full reconciliation across `Measure - Getmeas` (`category=1`), `Measure v2 - Getactivity`, `Sleep v2 - Getsummary`, and `Measure v2 - Getworkouts`; routine every 3 h (14-day daily rebuild + 90-day workouts + `lastupdate`). Disconnect atomically bumps `connVersion`, purges `ext.withings.daily` and `ext.withings.workout`, and revokes tokens at Withings (`POST /v2/oauth2` `action=revoke`, HMAC-SHA256 signed via `getnonce`); account deletion queues revoke before purge.
- Field-by-field mapping into `ext.withings.daily` (`src = "Withings"`, `id = YYYY-MM-DD`):
  - `getmeas` (`value * 10^unit`, latest reading per local day): `1` → `bodyMassKg`, `4` → `heightM`, `5` → `leanMassKg`, `6` → `bodyFatPct`, `8` → `withings_fat_mass_kg`, `11` → `withings_pulse_bpm`, `12`/`71` → `bodyTempC`, `54` → `spo2Avg`, `73` → `withings_skin_temp_c`, `76` → `withings_muscle_mass_kg`, `77` → `withings_hydration_kg`, `88` → `withings_bone_mass_kg`, `91` → `withings_pwv_mps`, `123` → `vo2max`, `155` → `withings_vascular_age_yr`, `170` → `withings_visceral_fat`, `226` → `withings_bmr_kcal`, `227` → `withings_metabolic_age_yr`.
  - `getactivity`: `steps` → `steps`, `distance` → `walkRunDistanceM` (m), `calories` → `activeKcal`, `totalcalories` → `withings_total_kcal`, `elevation` → `flightsClimbed` (floors), `active / 60` → `exerciseMin`, `hr_average`/`hr_min`/`hr_max` → `hrAvg`/`hrMin`/`hrMax`.
  - `getsummary` (dated by `series.date`, morning sleep ends; longest session wins per morning; durations converted s → min): `total_sleep_time`/`asleepduration` → `sleepAsleepMin`, `total_timeinbed` → `sleepInBedMin`, `lightsleepduration` → `sleepCoreMin`, `deepsleepduration` → `sleepDeepMin`, `remsleepduration` → `sleepRemMin`, `wakeupduration` → `sleepAwakeMin`, `rr_average`/`rr_min`/`rr_max` → `respiratoryRate`/`respiratoryMin`/`respiratoryMax`, `sleep_score` → `withings_sleep_score`, `sleep_efficiency` → `withings_sleep_efficiency_pct`, `snoring` → `withings_snoring_min`, `breathing_disturbances_intensity` → `withings_breathing_disturbances`, `hr_average`/`hr_min`/`hr_max` → `withings_sleep_hr_avg_bpm`/`withings_sleep_hr_min_bpm`/`withings_sleep_hr_max_bpm`, `sleep_latency`/`durationtosleep` → `withings_sleep_latency_min`.
- Field-by-field mapping into `ext.withings.workout` (`src = "Withings"`, `id = "withings:<w.id>"`): `s = startdate * 1000`, `e = enddate * 1000`, `dur = effduration` (fallback `enddate - startdate - pauses`), `dist = distance ?? manual_distance` (m), `en = calories ?? manual_calories` (kcal), `hrAvg`/`hrMax`, `actName` + `sport` from Withings `category`, `metrics` (`steps`, `floors_climbed`, `hr_min_bpm`, `hr_zone_0_s`..`hr_zone_3_s`, `spo2_avg_pct`, `pool_laps`, `strokes`, `pool_length_m`, `intensity`).

### Visible vs accepted
The phone's upload ack only means **accepted**. "Synced" in the app and every tool's coverage come from `visibleAt`/coverage, set only when the manifest is published.

## 5. Correctness rules used by the tools
- **Apple's numbers first.** `get_workouts` / `get_workout` return Apple's own summary (duration excludes pauses, energy, distance, average and max heart rate, statistics, metadata).
- **Raw data is never silently partial.** `raw_data` is `complete` only when `rawComplete`; tools say when raw data is still uploading. Series tools state how many points exist and how many are shown; downsampling averages per time bucket (mean/min/max); paging (`cursor`) returns every point exactly once.
- **Calculations** (`workout_*`) run on the full raw data and use moving time (pauses from workout events removed): heart rate zones (gaps over 30 s are "unmeasured"), splits per km/mile, heart rate drift and decoupling, best efforts (sliding window), elevation (smoothed, 2 m threshold). Distance comes from Apple's distance stream when present, otherwise from the GPS route.
- **Privacy default:** the first and last 300 m of a route are hidden unless `include_full_route` is set; routes too short to trim are refused without it.
- **Timezone:** local dates use the `timezone` argument (default: the phone's timezone from the latest header).
- **Limited history:** when `healthAccess.from` is set, every tool result adds a note that nothing before that date is shared (not "no workouts", not zero) with the steps to share it, each coverage item carries `sharedFrom` and `fullHistorySynced: false`, and `complete` is false when the tool reads from before that date (a date range starting earlier, the training-load warm-up, the recovery baseline, race readiness).
- **Completeness:** every response carries `coverage`, `complete` and `dataAsOf`; results larger than ~60 KB are refused with advice to narrow the request. Data older than 24 h adds a note asking the user to open KROK.

## 6. Deletion ("Delete all my data")
1. The callable sets `users/{uid}.deleting=true`, bumps `generation` and deletes all token hashes (connectors stop immediately).
2. It enqueues a Cloud Tasks job (retried until success) that deletes `incoming/{uid}/`, `data/{uid}/` (including raw streams), all Firestore docs under `users/{uid}` (manifests, workout indexes and linked analytics milestones), product events, access-log entries, the account id in analytics day sets, and finally the Auth user. Before that, when deletion begins, the account's identifier-free share of the last 40 days of aggregate counts is added to `analyticsAdjustments` so recent totals do not shift.
3. Ingestion checks `deleting`/`generation` inside its publish transaction and discards late work. The Final Surge sync does the same, and its data (encrypted login, plans) lives under `users/{uid}`, so step 2 removes it. Strava tokens are revoked at Strava first, then removed the same way. Disconnecting Final Surge alone deletes the login and every Final Surge plan at once; disconnecting Intervals.icu deletes its plans at once and the token after it is revoked; account deletion queues the Intervals.icu revoke with the encrypted token before the purge.
4. Storage soft-delete is disabled on the bucket, so deleted objects are gone. The privacy policy states deletion completes within 24 h.
5. One-off migration: `scripts/tasks/cleanup-legacy` removes the data types of the previous app version (after backing them up for 14 days).

## First-sync performance notes (app behaviour, no format change)
- Raw workout data (`workoutdata` batches) may carry several workouts (the app sends up to 24 per upload, 4 when running under a background time limit). Each workout keeps its own `wd` marker; the server already publishes per workout id.
- The app records a group of workouts as done only after every batch of that upload was accepted, so an interrupted first sync resumes without losing or duplicating data.
- Header `perf` accepts only `readMs` and `uploadMs` (strict schema); on-device timing lives in `sync-timing.json`, not in batches.

## 7. Data categories and consent
Every batch type belongs to one category (`categories` and `types[].category` in `shared/coverage.json`). `core` (workouts, activity, sleep and recovery, mindful minutes, hourly series) is always on. The others start on (`default` in `categories`): `nutrition` (nutrition, alcohol), `cycle` (menstrual cycle) and `profile` (date of birth, sex, wheelchair use, move mode). The phone requests only types of categories that are on. In October 2026 the `devices` (glucose, insulin, blood pressure), `heart` (heart alerts, lung function), `mind` (state of mind, symptoms) and `medications` categories were removed: the server acknowledges and drops batches of the retired types `_events_heart`, `_events_devices`, `_events_mind`, `_events_medications` and `_daily_mind` from old app builds, and the `purgeRetiredTypes` job deletes data stored earlier.
- The phone asks HealthKit for the types of the categories that are on; Apple's sheet lets the user deny single types.
- The `setCategories` callable stores the choice (`users/{uid}.categories`, `core` always included). The app calls it **before** it starts syncing a newly enabled category. Switching a category off deletes its Parquet files, manifests and coverage on the server and resets the phone's anchors for it, so switching it on again resends everything.
- The server drops (acknowledges but does not store) batches of a category that is not enabled, and tools never serve a disabled category.
- `getStatus` returns the enabled `categories`; a reinstalled app adopts them.
- Sensitive categories (`cycle`, `profile`) never appear in logs or analytics, and tools that return them tell the AI to describe data and trends only, with no diagnosis and no medication or dosing advice.

## 8. Staying in sync after the first upload
- **App opens or comes to the foreground:** a full catch-up (workouts, recent daily rows, hourly series, event logs and profile).
- **New workout saved** (background delivery, immediately): the workout, its raw data, and the daily rows.
- **New heart rate, steps or event readings** (nutrition of the groups that are on): HealthKit background delivery wakes the app, at most about once an hour per type (iOS decides); the wake sends events, the hourly series and the daily rows.
- **Periodic refresh:** the app asks iOS for a background refresh about hourly; iOS runs it when it sees fit (often a few times a day, less if the phone is unused or low on power).
- Background work only runs while the phone is unlocked (HealthKit data is encrypted when it locks) and is limited to about 20-25 s per wake; unfinished work resumes next time. Daily rows are re-read at most every 15 minutes and the last 3 days are always refreshed; the whole history is re-read weekly. Hourly series refresh at most hourly (last 3 days).
- **Workout zones:** on iOS 27 the workout summary carries Apple's own zone boundaries and time in each zone (`zones`).
- **Daily rows are all-or-nothing per chunk:** if a HealthKit query for a metric fails for a passing reason (Apple Health busy or locked), the chunk is not sent and is retried on the next run; only permanent failures (no permission for that type) leave a metric out. A newer app version can ask for a full re-read (`dailyVersion`).

## One workout recorded by several sources (server, read time)
The same session can be stored more than once: an Apple Watch and a phone app both write it to Apple Health, and a service KROK reads directly (below) has it too. All copies are stored. At read time `get_workouts` (and so `compare_plan_to_actual`), `get_training_load`, `assess_race_readiness` and the insights profile keep one with the same rule (`firebase/functions/src/query/dedupe.ts`):
- **Same session:** different recorders, same activity family, overlapping by more than half of the shorter one. A recorder is the Apple Health bundle id (the Watch and the iPhone differ), or the service for a directly read workout. One recorder never duplicates itself (doubles, multisport and warm-ups all stay). Activity families: running, walking (with hiking), cycling, strength (traditional, functional, core, cross training), snow sports, stairs, dance; any other activity matches only its own name. A recording typed "Other" or unknown matches any family only when the overlap is at least 80% of the shorter one.
- **Which copy is kept:** 1. an Apple Watch recording (device model "Watch"; rows without a device: Apple's own bundle id and "Watch" in the source name; a name containing "watch" alone does not count); 2. a service KROK reads directly; 3. any other Apple Health recording. Within a tier: more detail (heart rate, distance, energy, Apple's statistics, laps or splits +5, strength sets +5), then the longer one, then the lower id.
- **One recording overlapping two:** in a group of overlapping recordings the best one decides which recorder wins and all of that recorder's recordings are kept; another recorder's recording is dropped only when it is the same session as a kept one, and is listed under the kept one it overlaps most. What is left is checked again the same way.
- **Per field:** start, end, duration, distance, energy, heart rate, Apple's statistics, route and raw streams come from the kept copy only, as one set. Dropped copies are listed in `also_recorded_as` (`id`, `source`, `has`: which extras they carry). `get_workout` on the kept workout lists them again under `other_recordings` with their strength sets, laps and the service's own scores, each labelled with its source. Nothing is ever added together.
Stored data is unchanged; `get_workout` still opens every id.
