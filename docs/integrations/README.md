# Integrations: scope and tracker

Every service KROK plans to connect to: data coming **in** (other wearables and apps), data going **out** (training platforms, the Apple Watch) and **AI/MCP** clients. One file per integration says what to build, what the provider allows, what the owner must do, and when it is done.

**Sessions building an integration:** follow the order in §2 unless the owner says otherwise. Read this README, then the integration's file, then any existing doc it links. Before writing code, check the provider's official developer docs: the API facts here were observed in December 2026 and are second-hand. Keep the file's Status line and Log current, and update the tracker below in the same PR.

**This repo is public.** Write only KROK's own plans here. Competitor material (their copy, screenshots, user numbers, client IDs, forum posts) stays in the private research repo named in each file's Evidence line. Never put tokens, keys, client secrets or health values in these files.

## 1. Status key
Not started · Owner to apply · Applied · Approved · Building · Live (pilot) · Live · Blocked (reason in the file).

## 2. Build order and tracker
Four steps. Each integration file repeats its place in this order. When a status changes, update both the file and its row here.

### Step 1: apply for everything that needs approval (now, all at once)
Approvals take weeks to months, so every application goes out first, in parallel, most-wanted first. A Claude session drafts each application; the owner sends it.

| # | Integration | Action | Status |
|---|---|---|---|
| 1 | [Garmin Connect](garmin.md) | apply to the Garmin Connect Developer Program (reported paused: apply anyway and ask to be queued) | Owner to apply |
| 2 | [WHOOP](whoop.md) | apply to the WHOOP developer platform; ask about the connection cap | Owner to apply |
| 3 | [Oura](oura.md) | read the API terms on AI use first; apply only if they allow it | Blocked: read the API terms first |
| 4 | [Suunto](suunto.md) | apply to the Suunto partner program | Owner to apply |
| 5 | [Intervals.icu](intervals-icu.md) | chase the pending app approval; ask to add `ACTIVITY:WRITE` and `WELLNESS:READ` now | Read: built, waiting on Intervals.icu approval. Push: not started |
| 6 | [Final Surge](final-surge.md) | send the partner request in `docs/FINAL_SURGE.md` | Read: live (web login). Partner request drafted, not sent |
| 7 | [TrainingPeaks](trainingpeaks.md) | send the partner application (text in `docs/plans/PLAN_SERVICES_BUILD_PLAN.md`), including workout upload and wellness | Partner application not sent |
| 8 | [Strava](strava.md) | chase the review that lifts the 10-athlete cap | Live (pilot, 10-athlete cap) |
| 9 | [ChatGPT (incl. OpenAI dots)](ai-chatgpt.md) | submit the directory package (only when the owner names it) | Works as a custom connector. Directory package prepared, not submitted |
| 10 | [Claude (incl. Claude Duet)](ai-claude.md) | submit the directory listing (only when the owner names it) | Works as a custom connector. Submission draft prepared |
| 11 | [Amazfit (Zepp)](amazfit.md) | apply to Zepp/Amazfit | Owner to apply |
| 12 | [Wahoo](wahoo.md) | apply to Wahoo | Owner to apply |
| 13 | [Ultrahuman](ultrahuman.md) | apply to the Ultrahuman partner programme | Owner to apply |
| 14 | [COROS](coros.md) | ask COROS for Open Platform access (workout upload) | Owner to apply |
| 15 | [Komoot](komoot.md) | ask Komoot for partner access (workout upload) | Owner to apply |

Also in step 1 (a Claude session, no owner time): check the developer pages of Concept2, ROUVY and every step-4 destination for whether they need approval, and add any that do to this list.

### Step 2: build what needs no approval (while step 1 is pending)
Most useful first.

| # | Integration | Direction | Note |
|---|---|---|---|
| 1 | [Intervals.icu](intervals-icu.md) | In + out | add the extra scopes and the push code behind the flag now, so it goes live the day approval lands |
| 2 | [Hevy](hevy.md) | In |  |
| 3 | [Planned workouts to the Apple Watch](apple-watch-workouts.md) | Out (to the Watch) |  |
| 4 | [Polar](polar.md) | In |  |
| 5 | [Lyfta](lyfta.md) | In |  |
| 6 | [Strava](strava.md) | Out | possible additions only (off choice, body weight) |
| 7 | [Perplexity](ai-perplexity.md) | AI/MCP | redirect allowlist, provider entry, legal text |
| 8 | [Grok (incl. Grok Bot)](ai-grok.md) | AI/MCP | same work as Perplexity; do them together |

### Step 3: build each approved integration as its approval arrives
If several arrive together, follow this order (most-wanted first). Anything refused moves to Blocked with the reason.

| # | Integration | Direction | Note |
|---|---|---|---|
| 1 | [Final Surge](final-surge.md) | In + out | move to the partner sign-in, then push |
| 2 | [Garmin Connect](garmin.md) | In (+ out: workouts to the watch) |  |
| 3 | [WHOOP](whoop.md) | In |  |
| 4 | [Oura](oura.md) | In |  |
| 5 | [Suunto](suunto.md) | In + out |  |
| 6 | [TrainingPeaks](trainingpeaks.md) | In + out |  |
| 7 | [Daily wellness to coach platforms](wellness-to-coach-platforms.md) | Out | build with the first coach-platform approval |
| 8 | [ChatGPT (incl. OpenAI dots)](ai-chatgpt.md) | AI/MCP | update the setup sheet once the listing is live |
| 9 | [Claude (incl. Claude Duet)](ai-claude.md) | AI/MCP | update the setup sheet once the listing is live |
| 10 | [Amazfit (Zepp)](amazfit.md) | In |  |
| 11 | [Wahoo](wahoo.md) | In |  |
| 12 | [Ultrahuman](ultrahuman.md) | In |  |
| 13 | [COROS](coros.md) | Out |  |
| 14 | [Komoot](komoot.md) | Out |  |

### Step 4: later (low demand, high cost or blocked)

| # | Integration | Direction | Status |
|---|---|---|---|
| 1 | [Google Health (incl. Fitbit, Pixel Watch)](google-health.md) | In | Not started |
| 2 | [Withings](withings.md) | In | Not started |
| 3 | [Runalyze](runalyze.md) | In + out | Not started |
| 4 | [Concept2 Logbook](concept2.md) | In | Not started |
| 5 | [ROUVY](rouvy.md) | In | Not started |
| 6 | [Airthings](airthings.md) | In | Not started |
| 7 | [Nightscout](nightscout.md) | In | Not started |
| 8 | [MCP registries (Official MCP Registry, Glama, PulseMCP, Smithery)](ai-mcp-registries.md) | AI/MCP | Not listed (not checked) |
| 9 | [File export, cloud drives and iOS Calendar](export-files-cloud-calendar.md) | Out | Not started |
| 10 | [Smashrun](smashrun.md) | Out | Not started |
| 11 | [TrainAsONE](trainasone.md) | Out | Not started |
| 12 | [AI Endurance](ai-endurance.md) | Out | Not started |
| 13 | [Xert](xert.md) | Out | Not started |
| 14 | [Ride with GPS](ride-with-gps.md) | Out | Not started |
| 15 | [Cycling Analytics](cycling-analytics.md) | Out | Not started |
| 16 | [Selfloops](selfloops.md) | Out | Not started |
| 17 | [2PEAK](2peak.md) | Out | Not started |
| 18 | [Nolio](nolio.md) | Out | Not started |
| 19 | [Tredict](tredict.md) | Out | Not started |
| 20 | [Map My Tracks](map-my-tracks.md) | Out | Not started |
| 21 | [MapMyFitness](mapmyfitness.md) | Out | Not started |
| 22 | [SportTracks](sporttracks.md) | Out | Not started |
| 23 | [DC Rainmaker Analyzer](dcr-analyzer.md) | Out | Not started |
| 24 | [Xhale](xhale.md) | Out | Not started |
| 25 | [Manus](ai-manus.md) | AI/MCP | Blocked |
| 26 | [Muse](ai-muse.md) | AI/MCP | Blocked |
| 27 | [Notion Custom Agents](ai-notion-agents.md) | AI/MCP | Blocked |
| 28 | [Developer agents (Codex, Claude Code, Cursor, Gemini CLI, OpenClaw, Hermes Agent)](ai-developer-agents.md) | AI/MCP | Blocked |
| 29 | [Instinct and Hark](ai-instinct-hark.md) | AI/MCP | Blocked |
| 30 | [Gemini](ai-gemini.md) | AI/MCP | Works via link; owner on Google's Connected Apps waitlist |

## 3. Shared checklist (every integration)
Copy the items that apply into the PR description and tick them.

**Server**
- [ ] Credentials (OAuth tokens, pasted keys) encrypted with Cloud KMS and bound to the uid, never logged (pattern: `firebase/functions/src/finalsurge/crypto.ts`, `src/intervals/`).
- [ ] OAuth: PKCE S256, single-use `state` stored hashed, in-app sign-in sheet with the `krok-connect` callback (pattern: `docs/INTERVALS.md`). Ask for every scope the roadmap needs on the first connect, so users never have to reconnect.
- [ ] Sync: provider push where offered, otherwise a scheduled poll with backoff; history import paced under the provider's rate limits; handle edits, deletions and revoked access (show "Reconnect").
- [ ] Feature flag in `scripts/tasks/deploy.sh` (off by default) that hides the connect button and stops syncing.
- [ ] Alert in `docs/ALERTS.md` for repeated sync failures.
- [ ] Disconnect deletes the stored credentials and stops syncing; account deletion removes the provider data.

**Data correctness (KROK's first priority)**
- [ ] New data described in `docs/DATA_CONTRACT.md` (§4 storage, §5 rules) and, where it is a metric, `shared/coverage.json`.
- [ ] Every row keeps its source. Never add readings from different sources together; the Apple Watch keeps winning for steps, distance and energy. Workouts recorded twice follow `firebase/functions/src/query/dedupe.ts` (extend it, with tests, for the new source).
- [ ] Provider values passed through with their own names and units; no invented scores.
- [ ] If the iPhone reads new data, bump `dailyVersion` / `hourlyVersion` in `ios/HealthSync/Sync/SyncEngine.swift`.

**AI tools**
- [ ] MCP tool descriptions stay service-neutral and say where each value came from.
- [ ] A tool that changes anything outside KROK (sending a workout) is a write tool: annotations, consent text and directory reviews must be updated first (owner decision).
- [ ] Weekly evals (`scripts/evals/`) get a question that needs the new data.

**Review and test accounts**
- [ ] The reviewer account (`krok-reviewer-directory`) gets sample data for the new source (`firebase/functions/scripts/prepare-reviewer.mjs`, checked by `verify-reviewer-dataset.mjs`). Never delete or purge it.
- [ ] The synthetic monitor is never offered the integration.
- [ ] Unit tests with recorded (fake) provider responses; no real credentials in tests.

**iPhone**
- [ ] Mockup on the KROK mockups canvas first (`design/mockups/README.md`), then the build.
- [ ] Screenshot added to `ios/HealthSyncUITests/ScreenshotUITests.swift`; owner OKs the screenshots before merge.
- [ ] Sign-in opens the provider's own page; KROK never asks for another service's password.

**Legal and listings**
- [ ] Privacy policy, DPIA and HealthKit-sharing text in `docs/legal/` name the service and the data; owner approves the wording.
- [ ] App Review notes and AI-directory listing text updated if the data category is new (glucose and lab wording are sensitive).
- [ ] Provider terms read and compatible with sending data to AI assistants; written approval on file where the terms ask for it.

**Done**
- [ ] Checked in production with a real account of the service (say which checks were not done).
- [ ] Integration file: Status and Log updated; tracker row updated.

## 4. New integration file
Copy `TEMPLATE.md`, fill every section (write "None" rather than leaving one out), add a tracker row.

## 5. Evidence
The private repo `vasylyk8/freddy-research` holds the research behind these files: how other apps connect to each service, the sign-in pages and consent screens seen, the limits they state, and the wording they show users. Start at `analysis/INTEGRATIONS_BUILD_REFERENCE.md`; each file here gives the section. Facts that matter for the build are already copied into the files here.
