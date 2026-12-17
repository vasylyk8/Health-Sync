# Integrations: scope and tracker

Every service KROK plans to connect to: data coming **in** (other wearables and apps), data going **out** (training platforms, the Apple Watch) and **AI/MCP** clients. One file per integration says what to build, what the provider allows, what the owner must do, and when it is done.

**Starting an integration:** the owner pastes "Read AGENTS.md, then docs/integrations/BUILD_PROMPT.md and build <part>" into a new chat (Claude, or Gemini in Antigravity) (`KICKOFF.md` was the one-time setup, done 14 Dec 2026). Any chat that reaches the point where a new plan is needed tells the owner and gives that exact line (owner's rule; see "Handing over to a new chat" in `BUILD_PROMPT.md`).

**Sessions building an integration:** follow the order in §2 unless the owner says otherwise. Read this README, then the integration's file, then any existing doc it links. Before writing code, read the provider's official developer docs and terms (linked in each file where known): the facts here were gathered in December 2026, partly second-hand, and two external audits already corrected several. Keep the file's Status line and Log current, and update its row in §2 in the same PR.

**This repo is public.** Write only KROK's own plans here. Competitor material (their wording, screenshots, user numbers, client IDs, forum posts) stays in the owner's private research, which each file cites by section. Never put tokens, keys, client secrets or health values in these files.

## 1. Status key
Not started · Owner to apply · Applied · Approved · Building · Live (pilot) · Live · Blocked (reason in the file). An integration with separate read and push parts may give a status for each.

## 2. Build order and tracker
**Needs first** and **Touches** (owner, 15 Dec 2026) let parts be built in parallel without clashing. *Needs first*: parts that must be merged before this one starts. *Touches*: the shared core areas the part changes, from this fixed list only (its own connector, storage area, Connections row and source label don't count):
- **sync engine**: the iPhone's Apple Health reading and upload
- **Connections screen**: the screen itself, beyond adding the part's own row
- **server ingest**: the shared code that stores other services' data (the foundation's store, schedules, disconnect)
- **shared data model**: new kinds of stored data (hourly series, raw streams, recovery inputs) or the duplicate rule
- **AI tools**: what the AI tools return, beyond a new source showing up through the existing rules
- **send queue**: sending workouts or data out of KROK (shared by every destination)
- **AI sign-in**: how AI assistants connect (sign-in, setup sheet, listings)

Filled in from the scope files on 15 Dec 2026; each part's plan corrects its own row. `scripts/plan-status.sh` reads this section (keep the table layout and start each Status with a word from §1).
Four steps; the owner approved the order on 14 Dec 2026. Each build follows [`BUILD_PROMPT.md`](BUILD_PROMPT.md). Applications go first because approvals take weeks to months. Each integration file repeats its place in this order. When a status changes, update both the file and its row here.

### Step 1: apply for everything that needs approval (now, all at once)
Approvals take weeks to months, so every application goes out first, in parallel, most-wanted first. A session drafts each application; the owner sends it. The drafts and the owner's checklist are in [`APPLICATIONS.md`](APPLICATIONS.md).

| # | Integration | Action | Status |
|---|---|---|---|
| 1 | [Garmin Connect](garmin.md) | apply for Starter (form on the program overview); ask the Enterprise price; state the AI use | Applied |
| 2 | [WHOOP](whoop.md) | ask in writing (Dashboard Support page only) whether sending a user's data to their own AI assistant is allowed (terms §4.2), then apply; developers need a WHOOP membership | Applied: support pointed to App Approval (needs a WHOOP device) |
| 3 | [Oura](oura.md) | ask in writing whether KROK may relay API data to the user's assistant (terms allow AI only through Oura's MCP server) | Applied: written agreement requested; member support points to the developer portal's Contact Us (blocked until Oura agrees) |
| 4 | [Suunto](suunto.md) | apply to the partner program; ask about AI use | Applied |
| 5 | [Intervals.icu](intervals-icu.md) | chase the pending app approval (scopes are asked at sign-in, so `ACTIVITY:WRITE` and `WELLNESS:READ` need no registration change) | Approved: OAuth app (13 Dec 2026); built behind the flag (PR #240), not launched |
| 6 | [Hevy](hevy.md) | ask for written approval of continuous sync and AI use, then create the OAuth app (needs Hevy Pro) | Applied |
| 7 | [Final Surge](final-surge.md) | wait for Final Surge's answer to the partner request | Read: live (web login). Partner request sent |
| 8 | [TrainingPeaks](trainingpeaks.md) | wait for TrainingPeaks' answer (it says it isn't taking new partners right now) | Applied |
| 9 | [Strava](strava.md) | chase the review that lifts the 10-athlete cap and the AI question in `docs/STRAVA.md` | Live (pilot, 10-athlete cap) |
| 10 | [ChatGPT (incl. OpenAI dots)](ai-chatgpt.md) | submit the directory package (only when the owner names it) | Works as a custom connector. Directory package prepared, not submitted |
| 11 | [Claude (incl. Claude Duet)](ai-claude.md) | submit the directory listing (only when the owner names it) | Works as a custom connector. Submission draft prepared |
| 12 | [Amazfit (Zepp)](amazfit.md) | apply to Zepp/Amazfit; ask about AI use | Applied |
| 13 | [Wahoo](wahoo.md) | apply to Wahoo; ask about AI use | Approved: Production app (14 Dec 2026) |
| 14 | [Ultrahuman](ultrahuman.md) | OAuth app created; wait for Ultrahuman's written OK for AI use | OAuth app created; AI approval requested |
| 15 | [Runalyze](runalyze.md) | ask for partner (multi-user) access, read and write | Applied |
| 16 | [Concept2 Logbook](concept2.md) | none: read-only apps need no approval; register a client at build time | Not started (no approval needed) |
| 17 | [ROUVY](rouvy.md) | email the proposal to api@rouvy.com (`APPLICATIONS.md` §15) | Applied: support redirected to api@rouvy.com (blocked: private partner API, no public docs) |
| 18 | [COROS](coros.md) | ask for Open Platform access (workout upload) | Applied |
| 19 | [Komoot](komoot.md) | none (Komoot declined) | Declined by Komoot |
| 20 | Step-4 workout destinations | ask each for upload API access (a session finds the contact and drafts one email per service) | Not started |

Every application states KROK's AI use plainly: several providers' terms restrict it, and a yes in writing is worth more than a fast approval.

### Step 2: build what needs no approval (while step 1 is pending)
Order approved by the owner on 14 Dec 2026. Items 0 and 1 come before any other build: item 0 before any data-in integration, item 1 before any new connection screen.

| # | Integration | Direction | Status | Needs first | Touches | Note |
|---|---|---|---|---|---|---|
| 0 | Foundation: storage and duplicates for other sources | In | Done (PR #239, 15 Dec 2026); [plan](plans/foundation.md) | — | shared data model, server ingest, AI tools | See §2a. Required before Polar, Concept2, Lyfta and every step-3 data-in build |
| 1 | [Connections screen and new home](connections-hub.md) | App | Live: `CONNECTIONS_ENABLED` on for everyone (15 Dec 2026) | — | Connections screen | one place for every service; every later integration plugs into it |
| 2 | [Intervals.icu](intervals-icu.md) | In + out | Built behind the flag (PR #240, 15 Dec 2026): read and push, not launched; turning it on is the owner's | Connections screen | send queue | build push behind the flag; launch read and push together |
| 3 | [Planned workouts to the Apple Watch](apple-watch-workouts.md) | Out (to the Watch) | Built behind `WATCH_WORKOUTS_ENABLED` (off by default, PR #264, 16 Dec 2026); [plan](plans/apple-watch-workouts.md) | — | AI tools, sync engine | started by asking the AI (approved design); KROK's first write tool |
| 4 | [Polar](polar.md) | In | Built behind `POLAR_ENABLED=false` (PR #244, 15 Dec 2026); [plan](plans/polar.md) | Foundation, Connections screen | shared data model, AI tools | v4 Full history + v3 Live sync; awaiting owner Polar client credentials & real-account check |
| 5 | [Concept2 Logbook](concept2.md) | In | Built behind `CONCEPT2_ENABLED` (off by default); [plan](plans/concept2.md) | Foundation, Connections screen | — | moved up from step 3 (owner, 14 Dec 2026); awaiting Concept2 client credentials & real-account check |
| 6 | [Lyfta](lyfta.md) | In | Built behind `LYFTA_ENABLED` (off by default, PR #253, 15 Dec 2026); [plan](plans/lyfta.md) | Foundation, Connections screen | — | official OAuth (`training:read`); awaiting Lyfta OAuth client registration & real-account check |
| 7 | [Strava](strava.md) | Out | Live (pilot, 10-athlete cap) | — | send queue | small additions only, when needed |

### Step 3: build each approved integration as its approval arrives
Order approved by the owner on 14 Dec 2026. If several approvals arrive together, follow this order (most-wanted first). Anything refused moves to Blocked with the reason. Don't start one before its approval (and any written OK on AI use the row names) is in.

| # | Integration | Direction | Status | Needs first | Touches | Note |
|---|---|---|---|---|---|---|
| 1 | [Garmin Connect](garmin.md) | In (+ out: workouts to the watch) | Built (export ZIP) behind `GARMIN_EXPORT_ENABLED=false` (PR #279); live API still Applied; [plan](plans/garmin-export-zip.md) | Foundation, Connections screen | shared data model, AI tools | biggest user value; export-ZIP importer ready ahead of partner API approval |
| 2 | [Final Surge](final-surge.md) | In + out | Read: live (web login). Partner request sent | Connections screen | send queue | move to the partner sign-in, then push |
| 3 | [Hevy](hevy.md) | In | Applied | Foundation, Connections screen | — | only once Hevy accepts KROK's AI use in writing (`APPLICATIONS.md` §6) |
| 4 | [Suunto](suunto.md) | In (+ out later) | Built (speculative read) behind `SUUNTO_ENABLED=false` (PR #283); [plan](plans/suunto.md) | Foundation, Connections screen | — | launch still waits for 2ndOp Inc partner approval, secrets, and live-response schema/unit check; `suunto_out` send queue deferred |
| 5 | [WHOOP](whoop.md) | In | Applied: support pointed to App Approval (needs a WHOOP device) | Foundation, Connections screen | AI tools | only with WHOOP's written OK on AI use |
| 6 | [Oura](oura.md) | In | Applied: written agreement requested via developer portal (blocked until Oura agrees) | Foundation, Connections screen | AI tools | only with Oura's written OK |
| 7 | [TrainingPeaks](trainingpeaks.md) | In + out | Applied | Connections screen | send queue |  |
| 8 | [Daily wellness to coach platforms](wellness-to-coach-platforms.md) | Out | Built for Intervals.icu behind `WELLNESS_EXPORT_ENABLED` (off by default); [plan](plans/wellness-to-coach-platforms.md) | Intervals.icu | send queue | RHR, HRV (SDNN), SpO2, all off by default; awaiting legal review & real-account check |
| 9 | [Ultrahuman](ultrahuman.md) | In | OAuth app created; AI approval requested | Foundation, Connections screen | AI tools |  |
| 10 | [Amazfit (Zepp)](amazfit.md) | In | Applied | Foundation, Connections screen | shared data model |  |
| 11 | [Wahoo](wahoo.md) | In | Built behind `WAHOO_ENABLED` (off by default); [plan](plans/wahoo.md) | Foundation, Connections screen | — | Production app approved; awaiting Wahoo secrets, webhook config & real-account check |
| 12 | [Runalyze](runalyze.md) | In + out | Applied | Foundation, Connections screen | send queue |  |
| 13 | [ROUVY](rouvy.md) | In | Applied: proposal to api@rouvy.com (blocked: private partner API, no public docs) | Foundation, Connections screen | shared data model |  |
| 14 | [COROS](coros.md) | Out | Applied | Connections screen | send queue |  |
| 15 | [ChatGPT (incl. OpenAI dots)](ai-chatgpt.md) | AI/MCP | Works as a custom connector. Directory package prepared, not submitted | — | AI sign-in | not a build: update the setup sheet once the listing is live |
| 16 | [Claude (incl. Claude Duet)](ai-claude.md) | AI/MCP | Works as a custom connector. Submission draft prepared | — | AI sign-in | not a build: update the setup sheet once the listing is live |

### Step 4: later (low demand, high cost or blocked)

| # | Integration | Direction | Status | Needs first | Touches | Note |
|---|---|---|---|---|---|---|
| 1 | [Google Health (incl. Fitbit, Pixel Watch)](google-health.md) | In | Building: built behind `GOOGLE_HEALTH_ENABLED` (off by default, 16 Dec 2026); [plan](plans/google-health.md) | Foundation, Connections screen | — | needs Google verification (Limited Use review, CASA) before real use |
| 2 | [Withings](withings.md) | In | Built behind `WITHINGS_ENABLED` (off by default); [plan](plans/withings.md) | Foundation, Connections screen | — | Oct 2026 API Terms §11.2 require written AI OK & >10-user review before launch |
| 3 | [Airthings](airthings.md) | In | Built behind a flag (off), PR #272; Airthings' written OK needed before launch ([plan](plans/airthings.md)) | Foundation, Connections screen | AI tools | owner to ask Airthings first |
| 4 | [Nightscout](nightscout.md) | In | Blocked: KROK doesn't read glucose | — | — | blocked: KROK doesn't read glucose |
| 5 | [Perplexity](ai-perplexity.md) | AI/MCP | Built behind `PERPLEXITY_ENABLED=false` (PR #288, 17 Dec 2026); [plan](plans/ai-perplexity.md) | — | AI sign-in | Consumer + Enterprise callbacks + public/confidential PKCE + omitted `resource` + connected-only iOS disconnect; real-account test & legal review next |
| 6 | [Grok (incl. Grok Bot)](ai-grok.md) | AI/MCP | Built behind `GROK_ENABLED=false` (17 Dec 2026); [plan](plans/ai-grok.md) | — | AI sign-in | `grok.com` + `www.cursor.com/bot` callbacks + public/confidential PKCE + omitted `resource` + connected-only iOS disconnect; real-account test & SpaceXSI §2 legal review next |
| 7 | [MCP registries (Official MCP Registry, Glama, PulseMCP, Smithery)](ai-mcp-registries.md) | AI/MCP | Built: `server.json` and draft listing copy prepared (PR #278, not submitted); [plan](plans/ai-mcp-registries.md) | — | — | Smithery proxy/API shut down 31 Oct 2026 (skipped); PulseMCP form paused Sep 2026 (auto-ingests Official Registry); publish only when owner names it |
| 8 | [File export, cloud drives and iOS Calendar](export-files-cloud-calendar.md) | Out | Built behind `EXPORT_ENABLED=false` (PR #267, 16 Dec 2026); [plan](plans/export-files-cloud-calendar.md) | — | — | Share-sheet FIT/GPX/CSV (with home-location trim) + write-only iOS Calendar; automatic cloud sync skipped for now |
| 9 | [Smashrun](smashrun.md) | Out | Applied | Connections screen | send queue |  |
| 10 | [TrainAsONE](trainasone.md) | Out | Interested: API pack received; owner registers KROK by email | Connections screen | send queue |  |
| 11 | [AI Endurance](ai-endurance.md) | Out | Declined for now | Connections screen | send queue | building its own Apple Health integration |
| 12 | [Xert](xert.md) | Out | Built behind `XERT_ENABLED=false` (PR #270, 16 Dec 2026); [plan](plans/xert.md) | Connections screen | — | Official OAuth (`activities:write`) + v2 FIT upload (`external_id`); awaiting Partner App registration & real-account check |
| 13 | [Ride with GPS](ride-with-gps.md) | Out | Built behind `RWGPS_ENABLED=false` (PR #271, 16 Dec 2026); [plan](plans/ride-with-gps.md) | Connections screen | — | Official OAuth 2.0 + API v1 FIT upload (`POST /api/v1/trips.json` + task poll); awaiting OAuth credentials & real-account check |
| 14 | [Cycling Analytics](cycling-analytics.md) | Out | Applied | Connections screen | send queue |  |
| 15 | [Selfloops](selfloops.md) | Out | Applied | Connections screen | send queue |  |
| 16 | [2PEAK](2peak.md) | Out | Applied | Connections screen | send queue |  |
| 17 | [Nolio](nolio.md) | Out | Built behind `NOLIO_ENABLED=false` (PR #275, 16 Dec 2026); [plan](plans/nolio.md) | Connections screen | — | Official API v2 OAuth+PKCE (`real:read real:write`), serialized refresh, overlap dedupe & JSON FIT import; awaiting Partner App keys, legal review & real-account check |
| 18 | [Tredict](tredict.md) | Out | Applied | Connections screen | send queue |  |
| 19 | [Map My Tracks](map-my-tracks.md) | Out | Built behind `MMT_ENABLED=false` (PR #282, 16 Dec 2026); [plan](plans/map-my-tracks.md) | Connections screen | — | Official API v3 OAuth 2.0 (single-use refresh lease) + `POST /api3/uploadActivity` (`status=private` FIT upload); waits for owner API keys (`§18.11`) + branding check |
| 20 | [MapMyFitness](mapmyfitness.md) | Out | Built behind `MMF_ENABLED=false` (PR #286, 16 Dec 2026); [plan](plans/mapmyfitness.md) | Connections screen | — | Official v7.1 OAuth (`Api-Key` + trailing `/`), fail-closed `GET /v7.1/workout/` dedupe & FIT → v7.1 JSON `POST /v7.1/workout/`; waits for owner API keys (`§18.12`), US transfer approval & brand check |
| 21 | [SportTracks](sporttracks.md) | Out | Applied | Connections screen | send queue |  |
| 22 | [DC Rainmaker Analyzer](dcr-analyzer.md) | Out | Applied | Connections screen | send queue |  |
| 23 | [Train xHale](xhale.md) | Out | Built behind `XHALE_ENABLED=false` (PR #276, 16 Dec 2026); [plan](plans/xhale.md) | Connections screen | — | Official OAuth 2.0 (`write upload`) + `POST /api/uploads/` FIT upload (server-side 200 duplicate detection); OAuth keys issued 16 Dec (owner adds GitHub secrets); real-account check next |
| 24 | [Manus](ai-manus.md) | AI/MCP | Built behind `MANUS_ENABLED=false` (17 Dec 2026); [plan](plans/ai-manus.md) | — | AI sign-in | `manus.im` MCP callback + public/confidential PKCE + omitted `resource` + connected-only iOS disconnect; real-account test & legal review next |
| 25 | [Muse](ai-muse.md) | AI/MCP | Built behind `MUSE_ENABLED=false` (PR #287, 17 Dec 2026); [plan](plans/ai-muse.md) | — | AI sign-in | Verified callbacks + omitted `resource` + connected-only iOS disconnect; tap "Sign in again" on `platform.muse.ai` + legal review next |
| 26 | [Notion Custom Agents](ai-notion-agents.md) | AI/MCP | Built behind `NOTION_ENABLED=false` (17 Dec 2026); [plan](plans/ai-notion-agents.md) | — | AI sign-in | `app.notion.com/workflows` callback + public PKCE only + omitted `resource` + connected-only iOS disconnect + private-agent caution; live workspace test & legal review next |
| 27 | [Developer agents (Codex, Claude Code, Cursor, Gemini CLI, OpenClaw, Hermes Agent)](ai-developer-agents.md) | AI/MCP | Built behind `DEV_AGENTS_ENABLED=false` (PR #292, 17 Dec 2026); [plan](plans/ai-developer-agents.md) | — | AI sign-in | Named loopback PKCE, Cursor Cloud Agents HTTPS callback, RFC 8628 device-code flow, consent local-spoofing warning & connected-only iOS rows; legal review & live CLI checks next |
| 28 | [Instinct and Hark](ai-instinct-hark.md) | AI/MCP | Blocked: no way to add a custom MCP server yet | — | AI sign-in |  |
| 29 | [Gemini](ai-gemini.md) | AI/MCP | Works via link; owner on Google's Connected Apps waitlist | — | AI sign-in | nothing to build; wait for Google's listing |
| 30 | [Komoot](komoot.md) | Out | Declined by Komoot | Connections screen | send queue | dropped (owner, 14 Dec 2026); revisit only if Komoot opens access |
| 31 | [Google Antigravity](ai-antigravity.md) | AI/MCP | Built behind `ANTIGRAVITY_ENABLED=false` (PR #284, 16 Dec 2026); [plan](plans/ai-antigravity.md) | — | AI sign-in | OAuth callbacks + plugin bundle (`plugins/antigravity/krok/`) + connected-only iOS disconnect; awaiting legal approval, `agy plugin validate --strict`, real-account check & owner Marketplace submission |

## 2a. Foundation before any data-in integration (step 2, item 0)
**Done** (PR #239, 15 Dec 2026): storage area and duplicate rule in `docs/DATA_CONTRACT.md` ("Other services read directly", "One workout recorded by several sources"); every data-in build writes through `firebase/functions/src/sources/store.ts`. The original brief:

KROK's storage was built for one writer: the iPhone's Apple Health. Data from another source must not go into those tables:
- The phone's history check (`finishReconcile` in `firebase/functions/src/jobs/maintenance.ts`) deletes workouts the phone didn't re-send, so a cloud source's workouts there would be deleted.
- Daily rows are keyed by date with no source, and compaction keeps one row per date, so a cloud source's day would overwrite or erase the Apple Health day.
- Hourly values are summed per period, so a second source's steps would be added on top.

Before the first data-in build, one PR must:
1. Define in `docs/DATA_CONTRACT.md` a separate storage area per provider (its own types or collections, never touched by the phone's reconcile, compaction or daily merge), deleted on disconnect and account deletion.
2. Keep every AI tool's answer source-labelled: Apple Health stays the default, provider values come back as that provider's own metrics, never merged into Apple Health totals.
3. Fix the duplicate-workout rules (`firebase/functions/src/query/dedupe.ts` and the separate grouping in `src/readiness/features.ts`): today any source name containing "watch" counts as an Apple Watch (Pixel Watch, ScanWatch...), activities must match by exact name ("Strength" vs "Traditional Strength Training" fails), and the detail score ignores sets and splits. Define per field which copy wins (Apple Watch first, then the direct provider, then a provider's Apple Health copy), attach strength sets to the Apple Health workout instead of choosing between them, and decide what happens when one recording overlaps two.
4. Tests for all of the above with two and three overlapping sources.

## 3. Shared checklist (every integration)
Copy the items that apply into the PR description and tick them.

**Permission and terms**
- [ ] The provider's terms read in full. Sending the user's data to the user's own AI assistant is allowed, or the provider said yes in writing (file it). Several providers restrict exactly this (WHOOP, Oura, Hevy, Strava, Garmin, Google).
- [ ] Upstream rules respected: records a provider got from another service (Strava stubs on Intervals.icu, Garmin data on a coach platform) follow that service's rules, and are dropped if their use with AI isn't allowed.

**Server**
- [ ] Credentials (OAuth tokens, pasted keys, user URLs) encrypted with a dedicated Cloud KMS key and a unique `KmsCrypter` purpose string (the default in `firebase/functions/src/finalsurge/crypto.ts` is Final Surge's), bound to the uid, never logged. Key, decrypt-only service account, client secret and Firestore TTLs created in `scripts/tasks/provision.sh`.
- [ ] OAuth: single-use `state` stored hashed; PKCE S256 where the provider supports it; in-app sign-in sheet with the `krok-connect` callback and a Hosting rewrite in `firebase/firebase.json` (pattern: `docs/INTERVALS.md`). Ask only for scopes used by features that ship at the same time as the connection; never `email`, `profile` or `personal` scopes (KROK's App Store privacy answers say no contact info is collected).
- [ ] Sync: provider push where offered, otherwise a scheduled poll with backoff; history import paced under the provider's limits; handle edits, deletions and revoked access (show "Reconnect").
- [ ] Feature flag in `scripts/tasks/deploy.sh`, off by default. Today a flag only hides the connect option and existing connections keep syncing; say in the PR whether this flag also stops syncing.
- [ ] Problems logged as `<provider> problem` lines with an alert in `scripts/tasks/monitoring.sh` and `docs/ALERTS.md`.
- [ ] Disconnect revokes the token at the provider, deletes the credentials and deletes every record imported from that provider. Account deletion does the same (`purgeDeps.beforeDelete` in `firebase/functions/src/index.ts`), never for the reviewer account.

**Data correctness (KROK's first priority)**
- [ ] Data-in: the §2a foundation exists. New data described in `docs/DATA_CONTRACT.md` with a field-by-field mapping (units, HRV type: KROK's `hrv` is SDNN, many providers give RMSSD; which date a night's sleep belongs to) and, where it is a metric, `shared/coverage.json`.
- [ ] Every row keeps its source. Never add readings from different sources together; the Apple Watch keeps winning for steps, distance and energy.
- [ ] Provider values passed through with their own names and units; no invented scores.
- [ ] Never read or store what the privacy policy rules out: ECG, reproductive health, glucose, insulin, blood pressure, medications.
- [ ] In + out services: tag KROK uploads (for example external id `krok-<workoutId>`) and ignore them when reading back, so nothing loops.
- [ ] Data-out: never send a workout the destination already has (from the user's watch syncing directly, or from Strava); check by start time before sending. Reuse the Strava delivery states, not its overlap rule (that only knows Strava).
- [ ] If the iPhone reads new data, bump `dailyVersion` / `hourlyVersion` in `ios/HealthSync/Sync/SyncEngine.swift`.

**AI tools**
- [ ] MCP tool descriptions stay service-neutral and say where each value came from.
- [ ] New or changed tools: ChatGPT's app review fixes the tool list, so changing it needs a re-review (see `docs/submission/`).
- [ ] A tool that changes anything outside KROK (sending a workout) is a write tool: annotations, consent text, the terms of service ("read-only") and directory reviews must be updated first (owner decision).

**Review account, synthetic monitor and evals**
- [ ] The reviewer account (`krok-reviewer-directory`) gets sample data for the new source (`firebase/functions/scripts/prepare-reviewer.mjs`, checked by `verify-reviewer-dataset.mjs`). Its reseed must only replace that provider's sample (today it wipes all planned workouts). Never delete or purge the account.
- [ ] The synthetic monitor is never offered a live connection. If a weekly eval question needs the new data, seed fixed sample records for it on the synthetic user (`scripts/synthetic/`), since evals run against that user.
- [ ] Unit tests with recorded (fake) provider responses; no real credentials in tests.

**iPhone**
- [ ] Mockup on the KROK mockups canvas first (`design/mockups/README.md`), then the build.
- [ ] Screenshot added to `ios/HealthSyncUITests/ScreenshotUITests.swift`; screenshots sent to the owner (information if they match an approved mockup; otherwise the owner OKs them before merge).
- [ ] Sign-in opens the provider's own page; KROK never asks for another service's password.
- [ ] Data-out from the phone: one upload queue shared by all destinations (iOS gives background work only seconds).

**Legal and listings**
- [ ] Privacy policy, DPIA and HealthKit-sharing text in `docs/legal/` name the service, the data and, for providers outside the EU, the transfer; owner approves the wording. Push integrations also update the Health permission text in `ios/project.yml`.
- [ ] App Review notes and AI-directory listing text updated if the data category is new.

**Done**
- [ ] Checked in production with a real account of the service (say which checks were not done).
- [ ] Integration file: Status and Log updated; its §2 row (Status, and Needs first / Touches if the plan changed them) updated **in this PR, before merge**. Whoever merges checks it: `scripts/plan-status.sh` reads §2, so a stale row shows the owner a wrong snapshot.

## 4. Out of scope for now
Seen in the research, deliberately without a file. Add one if the owner asks.

| Item | Why not now |
|---|---|
| Dexcom and other glucose sources | KROK doesn't read glucose (privacy policy) |
| Lab results | Not in KROK's data contract; sensitive |
| Importing FIT/ZIP activity files | Possible later; most users' workouts already reach Apple Health |
| Hammerhead bike computers | Small audience; check after Wahoo |
| Guides for apps that only write to Apple Health | Their data already reaches KROK; a help page, not an integration |
| Developer API, webhooks or CLI for users | Not a user request yet |

## 5. New integration file
Copy `TEMPLATE.md`, fill every section (write "None" rather than leaving one out), add a row in §2. AI-client files use a short form: Goal, Scope and steps, Open decisions, Definition of done, Log.

## 6. Evidence
The owner keeps private research behind these files: how other apps connect to each service, the sign-in and consent screens seen, the limits they state, and the wording they show users. Each file cites the section. Facts that matter for the build are already copied here; ask the owner for access if a session needs the source.
