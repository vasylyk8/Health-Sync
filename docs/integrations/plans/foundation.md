# Plan: Foundation: storage and duplicates for other sources

Build order: step 2 #0 (README §2, §2a). Required before Polar, Concept2, Lyfta and every step-3 data-in build. No scope file: README §2a is the scope. Status: done, shipped with PR #239 (15 Dec 2026).

## What users get
Nothing new on screen. Two things change:
- **Today, for every user:** fewer wrong answers about workouts recorded twice. Three live bugs are fixed: a Garmin, Pixel or Withings watch counted as an Apple Watch; the same session not recognised as one when two apps name it differently ("Strength" and "Traditional Strength Training"); and a real workout dropped when one long recording overlaps two shorter ones.
- **Later, with each data-in integration:** a safe place to keep that service's data, so it can never overwrite, erase or be added to Apple Health data, and every AI answer says where each number came from.

## The problem (README §2a, checked in the code)
KROK's storage has one writer, the iPhone. Data from another source written into the same tables would be lost or wrong:
- The phone's history check (`finishReconcile`) tombstones every workout the phone didn't re-send: a provider's workouts there would be deleted.
- Daily rows are keyed by date only: reads merge every upload of a date metric by metric (the later upload wins) and compaction keeps one row per date, so a provider's day would overwrite or erase the Apple Health day.
- Hourly values are averaged or summed per hour: a provider's steps would be added on top.
- Not in §2a, found while reading: the one-off `cleanup-legacy` task deletes every data type it doesn't know (`KEEP_TYPES` in `jobs/legacy.ts`); it would delete provider data too.

Duplicate rules today (`query/dedupe.ts`, used by `get_workouts`, `compare_plan_to_actual`, `get_training_load`; and a second rule in `readiness/features.ts` for `assess_race_readiness`):
- "Apple Watch" = the source name contains "watch". A Pixel Watch, ScanWatch or "Garmin Watch" app wins over the real Apple Watch.
- Activities must have the same name. "Strength" (an app) and "Traditional Strength Training" (the Watch) are kept as two workouts, so training load counts the session twice.
- One recording that overlaps two others joins them into one group and only one survives. Example: the Watch recorded a warm-up and a run separately and a phone app recorded both as one: the run is dropped.
- The detail score ignores laps, splits and strength sets.
- The readiness rule ignores the source: two overlapping runs from the same watch (a real double session) collapse into one.

## Technical approach
Server only (`firebase/functions/`). No app change, no new provider, no new AI tool, no change to tool names, descriptions or inputs.

### F baseline
Freddy (F) keeps each source's data apart and labels it; it never adds a direct source to an Apple Health total, and treats overlapping workouts from different sources as possibly one workout. KROK does the same, and goes further on duplicates: it picks one copy by a fixed rule and says which.

### 1. A separate storage area per provider
Reuse KROK's existing Parquet store (same row shape, same writer, same read code, same compaction). What makes it separate is the **type name**: each provider gets its own types, which the phone can never write and the phone's jobs never touch.

| Kind | Type (manifest `users/{uid}/types/{type}`) | Files | Row id |
|---|---|---|---|
| Workouts | `ext.<provider>.workout` | `data/{uid}/ext.<provider>.workout/c{connVersion}/{yyyy-mm}/{batch}.parquet` | `<provider>:<provider's id>` |
| Daily rows | `ext.<provider>.daily` | `data/{uid}/ext.<provider>.daily/c{connVersion}/{yyyy-mm}/…` | the local date `YYYY-MM-DD` (unique within the provider's own type) |
| Hourly series, raw streams | `ext.<provider>.hourly`; `data/{uid}/ext.<provider>.wstream/…` and index `users/{uid}/extWorkouts/{id}` | layout fixed now, built by the first provider that brings them (Polar) | |

Why this is safe, rule by rule:
- **Reconcile:** runs only for the phone's types, started by a phone batch (`onReconcileDone`). Provider types never have a reconcile pass.
- **Daily merge and compaction:** compaction keeps the latest version of each row id within one type. A provider's daily type holds only that provider's rows, so one provider's day can only replace its own older version of that day.
- **Hourly sums:** a provider's hourly type is never read into the Apple Health hourly table.
- **The phone can't write there:** upload batch types are a fixed list (`ingest/batch.ts`); `ext.*` is not on it. Provider types are written only by server code.
- **Legacy cleanup:** `KEEP_TYPES`/`KEEP_DIRS` keep everything starting with `ext.`.
- **Consent categories:** switching a category off deletes only the phone's types of that category. Rule added to the contract: a provider build stores only core-category data (workouts, activity, sleep, recovery, body) unless it also adds its data to that category's delete-and-hide rules. Never ECG, reproductive health, glucose, insulin, blood pressure or medications.

New server module `src/sources/store.ts` (the only writer, used by every provider's sync):
- `putRecords({uid, provider, connVersion, kind, rows, removedIds, window})`: writes one Parquet file per month, tombstones for `removedIds` (gone at the provider), then publishes in one Firestore transaction that checks the account's `generation` and `deleting` (as today) **and** that `users/{uid}/integrations/{provider}.connVersion` still matches. A disconnect, reconnect or account deletion that started meanwhile wins; the file written for a discarded publish is deleted. `window` (the time range the sync listed in full) becomes the type's coverage; `checkedAt` = the sync time, so tools can say when this source was last checked.
- Each manifest records the `connVersion` its files belong to, and files sit in a folder per connection (`c{connVersion}`). The first publish of a newer connection replaces a manifest left by an older one.
- `purgeProvider(uid, provider, connVersion)`: deletes only what belongs to that connection or older ones: the `c{n}` folders with n ≤ `connVersion`, and, in a transaction, each manifest (and stream index doc) whose `connVersion` ≤ the given one. A reconnect that published meanwhile under a newer `connVersion` is untouched (same fencing as Intervals.icu's `finishDisconnect`; found by the Codex audit). Called by disconnect (each provider's build wires it after revoking its token). Account deletion already deletes all of `data/{uid}/` and `users/{uid}/…`, so it is covered without change.
- Provider workout row: the same summary keys and units as an Apple Health workout (`dur` seconds, `dist` metres, `en` kcal, `hrAvg`/`hrMax` bpm, `actName` = closest Apple activity name, for matching and the activity filter) plus `provider`, `providerId`, `sport` (the provider's own name), and when the provider has them `laps`, `sets` (strength: exercise, set type, reps, weight kg, duration s, distance m, RPE) and `metrics` (the provider's own scores, its own names and units). Each provider's build writes its field-by-field mapping into `docs/DATA_CONTRACT.md`.
- Provider daily row: KROK's metric name only when meaning and unit are identical (`restingHr`, `sleepAsleepMin`, `steps`…; RMSSD always `hrvRmssd`, never `hrv`, which is SDNN; a night dated by the morning it ends); everything else under `<provider>_<name>` with the unit in the name.

### 2. Source-labelled answers
- `get_workouts` (and so `compare_plan_to_actual`): reads Apple Health and every provider workout type the user has, labels each row's `source` (provider rows: the service name, e.g. "Polar", plus `source_kind: "service"`), then removes duplicates with the rule below. With no provider data the answer is exactly today's.
- `get_workout`: opens a provider id (`polar:123`) as well. For a kept workout with copies, the copies' extras are attached under `other_recordings` (see the field table). Raw-data tools on a provider id answer "no raw data from this source yet" instead of "not found".
- `get_training_load`: provider workouts count, through the same duplicate rule, so one session adds its load once.
- `get_daily_context`: Apple Health stays the default and unchanged; provider rows come back beside it as `other_sources: [{source, days | periods}]`, never merged into the Apple Health day or rollup.
- Not changed now: `get_recovery`, `get_hourly_series`, `assess_race_readiness` inputs stay Apple Health only (readiness needs raw splits, which provider workouts don't have yet). Each provider build decides whether to extend them.
- Coverage: each provider type present adds its own coverage entry (`polar workouts`, last checked, stale after 24 h), and `complete` is false when a provider in the range is stale.
- Tool descriptions and server instructions are not changed in this PR (no provider data exists yet, and ChatGPT's app review fixes the tool list). The first data-in build updates them ("where each value came from") and triggers the ChatGPT re-review.

### 3. One duplicate rule for every tool
One module (`query/dedupe.ts`), used by `get_workouts`, `get_training_load`, `assess_race_readiness` and the insights profile (the second rule in `readiness/features.ts` is removed).

**Same session:** different recorders, same activity family, overlapping by more than half of the shorter one.
- Recorder = the device or service: Apple Health rows by bundle id (the Watch and the iPhone have different ones), provider rows by provider. One recorder never duplicates itself: its overlapping recordings are real sessions (doubles, multisport) and are all kept.
- Activity family: a fixed table from Apple's activity names and providers' mapped names (running: Running, Track And Field, Wheelchair Run Pace; strength: Traditional Strength Training, Functional Strength Training, Core Training; cycling: Cycling, Hand Cycling; …). A recording typed "Other" (or unknown) matches any family only when the overlap is at least 80% of the shorter one.

**Which copy is kept (ranking):**
1. An Apple Watch recording: the device model is "Watch" (any app on the Watch, as the phone already decides for heart rate). Old rows without a device fall back to Apple's own bundle id plus "Watch" in the name. A name containing "watch" alone no longer counts.
2. The direct provider record (Polar, Concept2… read by KROK from the service).
3. Any other Apple Health recording (iPhone, phone apps, a provider app's copy in Apple Health).
Within a tier: more detail (heart rate, distance, energy, Apple's statistics, laps or splits, strength sets), then longer, then the lower id.

**Per field:**

| Field | From |
|---|---|
| Start, end, duration, distance, energy, avg and max heart rate, Apple's statistics, route and raw streams | The kept copy only, as one set. Never mixed between copies (pace = distance ÷ duration stays true to one recording) |
| Laps or splits | The kept copy's own; if it has none, the best-ranked copy that has them, labelled with that copy's source |
| Strength sets | Attached from the copy that has them (Apple Health never has sets), labelled; the Apple Health workout is kept and gets the sets |
| A provider's own scores (training load, recharge, RPE…) | Attached from that copy, labelled, under the provider's own names |

Copies that are not kept are listed in `also_recorded_as` (id, source, and which extras they carry) as today. Nothing is ever added together.

**One recording overlapping two:** the group's best copy decides which recorder wins; **all** of that recorder's recordings in the group are kept; another recorder's recording is dropped only when it matches a kept one, and is listed under the kept one it overlaps most. So the Watch's warm-up and run both stay when a phone app recorded them as one, and a Watch's single session stays when a provider split it in two. A recording that matches nothing kept stays.

### Push, poll, history, rate limits, edits, deletions, revoked access
None here (no provider). The store gives each provider build: edits (the provider's id is the row id, latest version wins), deletions (`removedIds` tombstones), revoked access and disconnect (`purgeProvider`, connVersion check).

## Data correctness
- Nothing lost: phone reconcile, compaction, category switches and legacy cleanup can't reach provider types (tests for each).
- Nothing double-counted: one duplicate rule everywhere; one session adds its load once; daily values from different sources are never combined.
- Nothing merged across sources: the core numbers of a workout come from one recording; extras are attached with their source; provider daily metrics stay under their source.
- Every value keeps its source: `source` on every workout, `other_sources` per provider for daily rows.
- Live change for today's Apple Health users: some answers change (a non-Apple watch no longer wins; differently named copies collapse; split sessions are no longer lost). That is the fix. Readiness may keep a different copy when the Watch's copy has fewer raw streams than a phone app's: the Watch now wins there too, as everywhere else.

## User experience and design
No screen changes, no mockup, no screenshots.

## User value and growth impact
Training load, plan-versus-actual and workout counts are right today for people who record with the Watch and a phone app. It unblocks every data-in integration (Polar, Concept2, Lyfta, Wahoo, Garmin…), which is most of the requested services.

## Ship readiness
- **Terms and legal:** none. No new provider, no new data, nothing leaves KROK. Privacy policy, DPIA and Health-sharing text unchanged (each provider build updates them).
- **Feature flag:** none. With no provider data the store is unused; the duplicate fix is a correction that should apply to everyone at once. Each provider build adds its own flag.
- **Tests:** unit tests for the duplicate rule with two and three overlapping sources (Watch + phone app; Watch + direct provider + that provider's Apple Health copy; strength on the Watch + sets from an app; one recording over two, both ways; one recorder's doubles kept; Pixel Watch and ScanWatch not ranked as Apple Watch; "Strength" vs "Traditional Strength Training"; "Other" at 79% and 80%); the store (own type, connVersion mismatch discards and deletes its file, purge removes only that provider, a reconnect that publishes while the old connection's purge runs keeps its data, reconcile, compaction, category switch-off and legacy cleanup leave provider rows alone); tools (`get_workouts`, `get_workout`, `get_training_load`, `get_daily_context` with and without provider rows; unchanged answers with none); emulator test for the publish transaction. `local-probe` before and after on the synthetic data.
- **Docs:** `docs/DATA_CONTRACT.md` gets the provider storage area and the new duplicate section; README §2 row and §2a updated.
- **Reviewer account and synthetic monitor:** unchanged (no provider data). Synthetic checks run as today; the duplicate fix must not change their known answers (checked with `local-probe`).
- **Definition of done:** the four §2a items built and tested, server checks green, merged, deploy and smoke test green, `local-probe` and `mcp-probe` answers unchanged for an account without duplicates.

## §3 checklist items that apply
- [ ] Data-in: the §2a foundation exists (this PR). New storage described in `docs/DATA_CONTRACT.md`.
- [ ] Every row keeps its source. Never add readings from different sources together; the Apple Watch keeps winning for steps, distance and energy.
- [ ] Provider values passed through with their own names and units; no invented scores (contract rule for every provider build).
- [ ] Never read or store ECG, reproductive health, glucose, insulin, blood pressure, medications (contract rule).
- [ ] MCP tool descriptions unchanged in this PR; the first data-in build updates them and triggers the ChatGPT re-review.
- [ ] Unit tests with fake provider records; no real credentials.
- [ ] Account deletion removes provider data (already covered by `purgeUserData`; test added). Reviewer account and synthetic monitor untouched.
Not applicable: credentials and KMS, OAuth, sync, feature flag, alerts, iPhone screens, legal text, listings, real-account check (no provider).

## Decisions for the owner (with recommendation)
1. **Ship the duplicate fix to everyone at once, without a flag.** Recommended: it corrects wrong answers people get today; a flag would keep them wrong longer. Checked by tests and the before/after probe.
2. Nothing else: the ranking (Apple Watch, then the direct service, then other Apple Health copies) is the rule you approved in README §2a.

## Audit
Plan audited by Codex (automatic review, 15 Dec 2026). One finding, accepted and fixed: a reconnect during a disconnect could publish and then lose its data to the old connection's purge. Storage and purge are now fenced by `connVersion` (see §1) and the interleaving is in the planned tests.

## Log
- 15 Dec 2026: plan written.
- 15 Dec 2026: plan audited (Codex, one finding fixed); owner approved the build and shipping the duplicate fix without a switch.
- 15 Dec 2026: built in PR #239. Server unit tests pass, emulator tests 57 pass; answers on the synthetic test account identical before and after for 12 tool calls.
- 15 Dec 2026: finished-PR audit (Codex): two findings accepted and fixed (a service workout moved to another month stayed in the old month; a connected service without days in the range was left out of daily completeness). Re-review clean. Owner: "ship it".
