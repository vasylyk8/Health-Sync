# Garmin integration — build plan (v2, after external audit)

## Context
KROK reads Apple Health only. Garmin's phone app already copies workouts (without route), steps, heart rate, sleep and calories into Apple Health. Garmin does **not** copy HRV, Body Battery, stress, sleep score, VO2max, SpO2, breathing rate, GPS routes, running power or dynamics, or training effect. Duplicates also appear (a Garmin copy plus an Apple Watch or Strava copy of the same run).

**Owner goals** (all four): recovery metrics, richer workouts, a good Garmin-only experience, duplicate cleanup. It's a public feature.

**Owner decisions:**
- **Release shape B:** a live connection on Garmin's free Starter tier, then an import of past workouts from the user's Garmin export.
- **Cost:** the less the better. No Enterprise fees unless near zero.
- **Legal:** reviews done by AI, no lawyer. Caveat given: this isn't legal advice, so Garmin's written approval stays a hard gate.
- **Testing:** recruit a tester who owns an HRV/Body Battery-capable Garmin.
- **Usage:** KROK has 6 active people (last 28 days), so Starter's reported ~1,000-user cap is irrelevant for now.

### Research summary (Dec 2026; mostly secondary sources, garmin.com blocked from this environment)
- **Starter tier (business, free; Confirmed on Garmin's overview page):** push-only, no history, limited users, "unverified" label until Garmin reviews the app. The other tiers don't fit:
  - Enterprise (history, paid from Apr 2027, price unpublished) is out on cost.
  - Personal (per-user key, "not for commercial multi-user apps") doesn't fit KROK.
  - Aggregators are fragile (Garmin cut off Terra, Sep 2026).
  - Login scraping breaks the terms and is blocked.
- **AI terms (2026 agreement, exact clauses unverified):**
  - A transparency statement and explicit, revocable per-user consent.
  - No training.
  - Garmin's approval for third-party sharing. Claude or ChatGPT receiving tool results plausibly counts.
  - Precedent: Intervals Pro shut down in Oct 2026 over onward sharing.
- **Technical:** OAuth 2.0 PKCE; JSON push to a webhook with retries for up to 7 days and a fast HTTP 200 expected (~30 s reported); deregistration and permission-change notices; activity FIT files as callback URLs. Training Readiness and Status are not in the API. Brand rule: show "Garmin [device]" (or "Garmin" if the model is unknown) wherever the data is shown.
- **Alternatives:**
  - Strava's API policy restricts AI apps, so it is dropped.
  - EU Data Act Art. 5 is worth a cheap parallel request. Garmin's proprietary scores (e.g. Body Battery) may be outside it.

### Codebase facts that shape the design
- **Pipeline and its traps:**
  - Phone → `incoming/{uid}/*.ndjson.gz` → `ingestObject` (`functions/src/ingest/ingest.ts`) → Parquet + Firestore manifest.
  - **The phone can write any batch into its own `incoming/{uid}/`** (`firebase/storage.rules`), so a header flag can't mark a batch as trusted Garmin data.
  - `finishReconcile` (`functions/src/jobs/maintenance.ts:20`) is per type, so a separate Garmin workout type is safe from the phone's reconcile sweep.
  - Ingest writes `lastVisibleAt`/`tz` (`ingest.ts:134`), which drive the "open KROK" freshness note and `purgeInactive`. Analytics upload checks (`analytics/rollup.ts:60`) assume the phone made every batch.
- **MCP:** `buildServer(q, deps, provider, identity?)` (`functions/src/mcp/server.ts:228`). OAuth calls carry `identity` with a provider; legacy secret-link calls don't. A link can be pasted anywhere, so it can't show which assistant is reading.
- **Duplicates:** only `assess_race_readiness` merges them, via `findDuplicateGroups` (`functions/src/readiness/features.ts:109`), with overlap > 50% as the only test.
- **Missing infrastructure:** no outbound OAuth, webhook receiver or `defineSecret`. The runtime service account lacks `secretAccessor`. The client-closed collection `oauthCredentials` is the existing pattern for credentials.
- **iPhone app:** SFSafariViewController only, no URL scheme. Connections UI = assistant pills (`ios/HealthSync/Views/ConnectView.swift`, `SetupSheet.swift`).

## Plan

### Step 0 — Owner actions (now)
1. **Garmin Starter application.** I draft the text. It asks a **precise** question, not a generic "is AI allowed":
   - Garmin data is served only to the user's own Claude or ChatGPT account, through an OAuth-authenticated MCP connection the user set up. Not through private links, and not to any other client.
   - Raw and derived values (zones, splits, totals) both count.
   - Nothing is used to train models. Test and evaluation use invented data only.
   - Data is held in the EU and deleted on disconnect. Existing AI chats may keep what was already answered, and the consent screen says so.
   - Show sample chat output with "Garmin Forerunner 265" attribution, and ask whether that meets the brand rules.
   - Ask for the user cap and how it is counted, any limits before verification, the steps from evaluation key to production, and Enterprise history pricing (for reference only).
2. **Recruit one tester** with a Forerunner 265/965, Venu 3 or Fenix 7/8 who consents to test use of their data.
3. Optional and cheap: as an EU user, file a Data Act request to Garmin asking for a direct transfer to KROK, to learn what format and cadence they'd offer.

**Build decision (written, before any Phase 2 code):** go only if Garmin's written answer approves the named AI flow and the attribution approach. Otherwise stop at Phases 1 and 1b. This is the "minimum acceptable" bar the owner set: free tier, forward-only plus import, Claude/ChatGPT sign-in connections only.

### Phase 1 — Duplicate cleanup of existing data (server only, ships alone)
- **Shared resolver** `resolveSessions()` in `functions/src/query/common.ts`, replacing `findDuplicateGroups`. Used by `get_workouts`, `get_workout` (id lookup still works for every original), `get_training_load`, workout counts in `get_daily_context`, and `assess_race_readiness`. It runs **before pagination**, with the same date-boundary rule everywhere.
- **Conservative matching.** Two workouts are one session only if all of these hold:
  - same sport family;
  - starts within 3 min and ends within 5 min;
  - duration within 15%;
  - distance within 10% when both have one.

  A known mirror (e.g. Garmin Connect's Apple Health copy, matched by `bid` + start) counts as stronger evidence. Matching is pairwise, never chained. Multisport parents and their legs never merge.
- **Ambiguous pairs stay visible** with `possible_duplicate_of` and a note that qualifies totals. Merged sessions list `also_recorded_by`. Totals never sum copies.
- **Which numbers win (field-level policy, written into DATA_CONTRACT):**
  - The summary comes from the copy with the most complete raw data.
  - For a confirmed mirror, the native source wins for the fields it supplies.
  - Streams are never stitched across devices.
  - HealthKit statistics stay authoritative for daily metrics.
- **Garmin label:** workouts written by Garmin Connect (`bid` prefix `com.garmin`) show source "Garmin", plus the device when the metadata has one.
- **Tests:** warm-up inside a run, a triathlon (parent + legs), a brick with overlapping timers, Watch + Garmin worn together with different starts and pauses, Strava + Watch, three back-to-back workouts (no chaining). Snapshot updates.

### Phase 1b — Single workout-file (FIT) pilot (server + small app change; needs no Garmin approval)
Proves the Garmin workout adapter that Phase 2 (Garmin pushes FIT files) and Phase 3 (export import) both reuse.
- **App:** "Import a workout file" via the share sheet/Files (`.fit`). It uploads to a new server-only path. This needs a callable that returns a signed upload URL, because the phone can't write outside `incoming/{uid}`.
- **Server `functions/src/garmin/fit.ts`:** parse with Garmin's official FIT SDK (`@garmin/fitsdk`) into a `w` record plus `ws` streams and a `wd` marker.
- **Field-level mapping table** (written into DATA_CONTRACT). For each field it gives: unit, invalid/sentinel values, clock (FIT epoch 1989, `local_timestamp` for the local date), pause handling, and whether the value is instantaneous or cumulative.
  - Speed → `RunningSpeed`/`CyclingSpeed`.
  - Distance → cumulative `DistanceWalkingRunning`/`DistanceCycling` deltas.
  - Heart rate.
  - Power: `RunningPower`/`CyclingPower` in watts, never energy.
  - Cadence: cycling rpm → `CyclingCadence`. Running cadence becomes a **new** stream `RunningCadence` (steps/min, full steps). It is not mapped to an Apple stream with different meaning.
  - Route: lat/lon from semicircles, elevation from enhanced altitude.
  - Device laps are kept separate from computed splits. Multisport sessions become separate workouts linked by a parent id.
  - Running dynamics (ground contact, vertical oscillation, stride length) and Training Effect become **typed, documented fields** in the workout summary, not buried in `extra`.
- **Completeness per stream:** point count, time span, gaps. `rawComplete` is set only after every expected stream is published. A file with no HR, or a partial route, says so.
- **Numeric parity tests:** fixture FIT files (Garmin SDK samples plus the tester's consented files). Check distance, duration, average HR, splits, zones, elevation and best efforts against the values Garmin Connect shows.
- **Exposure:** imported workouts sit in the new `garmin` category (below), are deduplicated by the Phase 1 resolver against Apple Health copies, and follow the same AI rules as Phase 2. Until the Garmin approval arrives, the pilot runs only for the tester and the owner (server allowlist).

### Phase 2 — Live Garmin connection (only after the build decision)
**Trusted boundary and data contract**
- Garmin batches are written by the server to a **server-only prefix** (e.g. `server/garmin/{uid}/…` in the incoming bucket; storage rules deny clients). Ingest takes origin from the **path**, not the header.
- Schema 3 header, server-only.
- New category `garmin`, default off. It turns on at connect.
- New types:
  - `_garmin_workouts` (records `w`/`d`, ids `g_<activityId>`).
  - `_garmin_daily` (Garmin-defined metrics under their own names: `gBodyBattery*`, `gStress*`, `gHrvOvernight`, `gHrvStatus`, `gSleepScore`, `gVo2max`, `gSpo2Avg`, `gRespirationAvg`, `gSkinTempDev`; Garmin steps/HR under `g*` names).
  - Raw samples via `_wstream`, with wid `g_…`.
- **Revisions and dates:** stable Garmin entity ids (`summaryId`/`activityId`) are kept separate from deterministic replay keys. `seq` uses Garmin's documented revision or upload field, **checked against the spec first**. Out-of-order snapshots never let an older or sparser record win; missing fields don't erase present ones. Garmin's own calendar date and offset are stored as sent. Tests cover DST, travel and midnight.
- **Origin-aware ingest:** Garmin origin skips `lastVisibleAt`/`tz` and the phone upload-integrity checks. Garmin freshness is tracked per source.
- **Coverage, simplified:** each Garmin answer says "Garmin data since <connect date>, last received <time>", which permission is off, or which metric this device doesn't record. Nothing before the connect date (or before the imported history) is ever presented as complete.
- **Inactivity rule:** account activity (app open, assistant use) is kept separate from ingestion freshness. Garmin pushes neither keep a dead account alive nor get an active account deleted.

**Connection generation (fencing)**
- Every connect issues `garminGen`. It travels through staging → FIT fetch → batch → stream index → manifest publish, and is checked transactionally at publish (alongside the account `generation`).
- **Disconnect, permission narrowing or deregistration:**
  1. bump `garminGen` (blocks reads and writes for the old generation);
  2. purge staged payloads, server batches, rows, streams, indexes and the category data;
  3. run remote deregistration as a retryable job holding only the token it needs.
- A late retry never revokes or writes into a newer connection.
- **Tests:** disconnect mid-conversion, fast reconnect, deregistration racing a push, orphan cleanup.

**OAuth**
- `garminStartAuth` callable (App Check) stores single-use, expiring state plus the PKCE verifier, bound to the Firebase uid and the attempt.
- `GET /garmin/callback` exchanges the code and fetches the Garmin user id, then **reserves `garminUsers/{garminUserId}` transactionally**:
  - same Garmin account on another KROK account → rejected, with a "disconnect it there first" message;
  - same uid after reinstall or Sign in with Apple restore → reuses the existing link.
- Tokens go in client-closed `garminCredentials/{uid}`. Refresh is serialized per connection and fenced by `garminGen`. No token logging.
- The client secret is a per-secret IAM `defineSecret`; provisioning grants only the functions that need it. No extra encryption unless Garmin's contract asks for it.
- The `krok://garmin/done` return carries no data. The app re-reads status from the server. Connecting requires Sign in with Apple first, to avoid anonymous-account loss.

**Webhook**
- `POST /garmin/push/<secret>` via Hosting rewrite. Use Garmin's supported auth if any; otherwise the path secret is treated as a credential (rotatable, redacted from logs, `/garmin/` excluded from request logs like `/mcp/`). Requests are size-capped and rate-limited before any work.
- The handler **returns 200 only after a durable write** to staging, with minimum instances = 1 on this function to meet the ~30 s deadline under cold start. Latency is measured under bursts.
- **Staging processor:**
  - persists state per payload;
  - bounded retries, then a dead-letter folder plus an alert, with replay before staging expires (14-day lifecycle);
  - holds payloads for not-yet-mapped users during linking for 1 h;
  - fetches FIT callback URLs first, with HTTPS + Garmin host allowlist, within their lifetime;
  - records expired files as missing, never as complete.
- Permission-change notices narrow what is stored.
- Women's Health is not requested, and unexpected payloads of that kind are dropped.
- Evaluation and synthetic hooks use separate secrets and data paths.

**Tools (no new tool names)**
- **Serving Garmin data:** Garmin data is served **only on OAuth connections whose provider Garmin approved**, enforced in `buildServer`, with `garmin` a separate AI-consent flag from "connected". Legacy secret links get no Garmin data, plus a note on how to switch.
- **Workouts:** `get_workouts`/`get_workout`/`get_training_load`/`assess_race_readiness` read both workout types through the Phase 1 resolver. Training load counts each resolved session once.
- **Daily data:**
  - `get_daily_context`/`get_recovery` add a separate `garmin` block, never merged into Apple's numbers.
  - For Garmin-only users, a Garmin value may stand in for a **missing, identically defined** Apple metric (e.g. resting HR), labelled with its source.
  - Differently defined metrics (Garmin HRV, an overnight RMSSD, vs Apple SDNN) stay separately named.
  - Garmin steps are never added to Apple steps.
- **Attribution:** every Garmin value and derived figure carries `source: "Garmin <device>"`.

**iPhone app (one batched ios-ci run, after the server and consent contract are validated)**
- One Garmin row under the assistant pills: Connect / "Garmin Forerunner 265 · updated 2h ago".
- **Connect sheet:**
  1. Consent screen with **two separate choices**: (a) KROK stores my Garmin data; (b) my connected AI assistants may read it. It says that existing chats keep past answers.
  2. `ASWebAuthenticationSession` (scheme `krok`).
  3. Connected state.
- The row's sheet offers "stop AI access" and "disconnect" separately. Consent is versioned and recorded server-side.
- Flag `getStatus.garminAvailable`. `project.yml` URL scheme. No HealthKit read change, so no version bumps.
- **App Review:** Sign in with Apple stays the account login. Garmin is a data connection. Review notes show the consent screen and a reviewer test path.

**Legal and docs (AI-drafted, per owner):**
- Privacy policy: Garmin as a source, AI transparency statement, GDPR Art. 6 + Art. 9(2)(a) explicit consent per purpose, separate withdrawal, token storage, what deletion covers and what stays in AI chats.
- DPIA: KROK and Garmin as separate controllers; roles of Google, Anthropic and OpenAI; transfer legs (identifiers to Garmin in the US, tool results to the AI providers) with their transfer mechanism.
- Also: terms of service, `APP_STORE.md`, `COVERAGE_MATRIX.md`, `DATA_CONTRACT.md`.

**Monitoring and ops**
- The synthetic user gets a fake Garmin registration on an isolated secret. The smoke test pushes a canned payload and checks the values end to end, including attribution.
- Alerts on staging queue age and the dead-letter count.
- `docs/COSTS.md` gets a Garmin line: webhook invocations, the min-instance cost (~a few €/month), staging, small-file compaction.

### Phase 3 — Past data from the Garmin export
- First inspect one real, consented export (from the tester), listing activities and any wellness files.
- **Import:**
  - the user shares the zip; the app uploads it in chunks via signed URL to the server-only prefix;
  - the server **selectively extracts** only the activity FIT files (+ wellness JSON if present and mappable);
  - bounded size and file count; reports imported, skipped and failed counts;
  - deletes the zip after processing; reuses the Phase 1b adapter.
- **Rights check (AI review) before public exposure:** does Garmin's consumer or developer agreement restrict Connect-export data once KROK is a licensee? Imported data uses the same consent and AI gate as live data.
- Enterprise backfill stays off unless Garmin's price is near zero. It would reuse the Phase 2 processor.

## Out of scope
Training Readiness and Status (not in the API), writing to Garmin, Strava/aggregator/Personal-key/scraping routes, Women's Health.

## Verification (what each step must show)
- **Server, every phase:** `cd firebase/functions && npm ci && npm run lint && npm run typecheck && npm test`, plus `npm run test:emulator` (client can't read `garminCredentials`/`garminUsers`/server prefix; fencing races).
- **Phase 1:** resolver fixtures above. `npx tsx scripts/local-probe.ts` asks "how far did I run last week?" over Watch + Garmin copies, with no double count and ambiguous pairs flagged.
- **Phase 1b:** numeric parity of FIT fixtures with Garmin Connect values (distance, duration, HR, splits, zones, elevation, best efforts); completeness flags on broken files.
- **Phase 2, server:** spec-sample payloads through webhook → staging → batch → tools. Covers retries, out-of-order revisions, permission narrowing, deregistration, deletion, generation races, and logs free of health values and secrets. Burst and cold-start acknowledgement latency is measured.
- **Phase 2, real:** the tester's iPhone, as both a Garmin-only user and a dual-recording user. Garmin values in KROK must match Garmin Connect. HealthKit statistics are checked before and after a Garmin Connect sync (the reported overwrite bug). One TestFlight pass.
- **Phase 3:** import totals vs Garmin Connect.
- **Not provable here:** the simulator never proves phone behaviour; Garmin terms compliance rests on Garmin's written answer, not on tests.

## Order and shipping
1. Draft the Garmin application and the Data Act request. Give the owner the exact steps.
2. **Phase 1:** branch → PR → ship when the owner says "ship it".
3. **Phase 1b:** server + app, allowlisted to the owner and tester.
4. **Build decision** on Garmin's written reply. Then Phase 2 behind the flag, merged dark; live test with the tester; flag on.
5. **Phase 3** after inspecting a real export and the rights check.
