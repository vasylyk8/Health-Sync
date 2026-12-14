# Integrations: scope and tracker

Every service KROK plans to connect to: data coming **in** (other wearables and apps), data going **out** (training platforms, the Apple Watch) and **AI/MCP** clients. One file per integration says what to build, what the provider allows, what the owner must do, and when it is done.

**Sessions building an integration:** read this README, then the integration's file, then any existing doc it links. Before writing code, check the provider's official developer docs: the API facts here were observed in December 2026 and are second-hand. Keep the file's Status line and Log current, and update the tracker below in the same PR.

**This repo is public.** Write only KROK's own plans here. Competitor material (their copy, screenshots, user numbers, client IDs, forum posts) stays in the private research repo named in each file's Evidence line. Never put tokens, keys, client secrets or health values in these files.

## 1. Status key
Not started · Owner to apply · Applied · Approved · Building · Live (pilot) · Live · Blocked (reason in the file).

## 2. Tracker and build order
Phase 1: build now (no partner approval needed, or nearly done). Phase 2: the owner applies for access now; build once approved. Phase 3: later or on demand.

| Integration | Direction | Phase | Status |
|---|---|---|---|
| [Polar](polar.md) | In | 1 | Not started |
| [Intervals.icu](intervals-icu.md) | In + out | 1 | Read: built, waiting on Intervals.icu approval. Push: not started |
| [Hevy](hevy.md) | In | 1 | Not started |
| [Lyfta](lyfta.md) | In | 1 | Not started |
| [Strava](strava.md) | Out | 1 | Live (pilot, 10-athlete cap) |
| [Final Surge](final-surge.md) | In + out | 1 | Read: live (web login). Partner request drafted, not sent |
| [Planned workouts to the Apple Watch](apple-watch-workouts.md) | Out (to the Watch) | 1 | Not started |
| [ChatGPT (incl. OpenAI dots)](ai-chatgpt.md) | AI/MCP | 1 | Works as a custom connector. Directory package prepared, not submitted |
| [Claude (incl. Claude Duet)](ai-claude.md) | AI/MCP | 1 | Works as a custom connector. Submission draft prepared |
| [Gemini](ai-gemini.md) | AI/MCP | 1 | Works via link; owner on Google's Connected Apps waitlist |
| [Garmin Connect](garmin.md) | In (+ out: workouts to the watch) | 2 | Not started |
| [Oura](oura.md) | In | 2 | Blocked: read the API terms first |
| [WHOOP](whoop.md) | In | 2 | Not started (apply) |
| [Suunto](suunto.md) | In + out | 2 | Not started (apply) |
| [Amazfit (Zepp)](amazfit.md) | In | 2 | Not started (apply) |
| [Wahoo](wahoo.md) | In | 2 | Not started (apply) |
| [Ultrahuman](ultrahuman.md) | In | 2 | Not started (apply) |
| [TrainingPeaks](trainingpeaks.md) | In + out | 2 | Partner application not sent |
| [Daily wellness to coach platforms](wellness-to-coach-platforms.md) | Out | 2 | Not started |
| [MCP registries (Official MCP Registry, Glama, PulseMCP, Smithery)](ai-mcp-registries.md) | AI/MCP | 2 | Not listed (not checked) |
| [Perplexity](ai-perplexity.md) | AI/MCP | 2 | Blocked (redirect not allowed) |
| [Grok (incl. Grok Bot)](ai-grok.md) | AI/MCP | 2 | Blocked |
| [Google Health (incl. Fitbit, Pixel Watch)](google-health.md) | In | 3 | Not started |
| [Withings](withings.md) | In | 3 | Not started |
| [Concept2 Logbook](concept2.md) | In | 3 | Not started |
| [ROUVY](rouvy.md) | In | 3 | Not started |
| [Runalyze](runalyze.md) | In + out | 3 | Not started |
| [Airthings](airthings.md) | In | 3 | Not started |
| [Nightscout](nightscout.md) | In | 3 | Not started |
| [File export, cloud drives and iOS Calendar](export-files-cloud-calendar.md) | Out | 3 | Not started |
| [Komoot](komoot.md) | Out | 3 | Not started |
| [COROS](coros.md) | Out | 3 | Not started |
| [Smashrun](smashrun.md) | Out | 3 | Not started |
| [TrainAsONE](trainasone.md) | Out | 3 | Not started |
| [AI Endurance](ai-endurance.md) | Out | 3 | Not started |
| [Xert](xert.md) | Out | 3 | Not started |
| [Ride with GPS](ride-with-gps.md) | Out | 3 | Not started |
| [Cycling Analytics](cycling-analytics.md) | Out | 3 | Not started |
| [Selfloops](selfloops.md) | Out | 3 | Not started |
| [2PEAK](2peak.md) | Out | 3 | Not started |
| [Nolio](nolio.md) | Out | 3 | Not started |
| [Tredict](tredict.md) | Out | 3 | Not started |
| [Map My Tracks](map-my-tracks.md) | Out | 3 | Not started |
| [MapMyFitness](mapmyfitness.md) | Out | 3 | Not started |
| [SportTracks](sporttracks.md) | Out | 3 | Not started |
| [DC Rainmaker Analyzer](dcr-analyzer.md) | Out | 3 | Not started |
| [Xhale](xhale.md) | Out | 3 | Not started |
| [Manus](ai-manus.md) | AI/MCP | 3 | Blocked |
| [Muse](ai-muse.md) | AI/MCP | 3 | Blocked |
| [Notion Custom Agents](ai-notion-agents.md) | AI/MCP | 3 | Blocked |
| [Developer agents (Codex, Claude Code, Cursor, Gemini CLI, OpenClaw, Hermes Agent)](ai-developer-agents.md) | AI/MCP | 3 | Blocked |
| [Instinct and Hark](ai-instinct-hark.md) | AI/MCP | 3 | Blocked |

### Owner to-dos that unblock phase 1 and 2
1. Final Surge: send the partner request in `docs/FINAL_SURGE.md`.
2. Intervals.icu: chase the app approval; ask whether more scopes can be added before approval (see `intervals-icu.md`).
3. Strava: chase the review that lifts the 10-athlete cap.
4. Apply as 2ndOp Inc to: Garmin, WHOOP, Suunto, Wahoo, Amazfit (Zepp), Ultrahuman, TrainingPeaks (application text in `docs/plans/PLAN_SERVICES_BUILD_PLAN.md`).
5. Oura: read the current API terms on AI use before anything else.
6. ChatGPT and Claude directory submissions: only when the owner names them.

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
